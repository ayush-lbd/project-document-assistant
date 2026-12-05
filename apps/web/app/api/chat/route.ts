import { randomUUID } from "node:crypto";
import { z } from "zod";
import { getDb } from "@assistant/core/src/db";
import { resolveAmendments } from "@assistant/core/src/amendments";
import { validateCitations, type CitationPassage } from "@assistant/core/src/citations";
import { configuredProviders } from "@assistant/core";
import { hybridSearch } from "@assistant/core/src/retrieval";
import { buildVerbatimClauseAnswer } from "@assistant/core/src/variant";
import { consumeRateLimit } from "@assistant/core/src/queue";
import { getServerSession } from "next-auth";
import { authOptions } from "../../../lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const requestSchema = z.object({ question: z.string().trim().min(1).max(4000), conversationId: z.string().uuid().optional(), mode: z.enum(["vector", "hybrid"]).default("hybrid") });
const systemPrompt = `You answer questions about a road project using only the supplied passages. Never use outside knowledge. Every factual sentence must end with one or more supplied citation placeholders such as [P1]. Do not write page numbers or document titles in the answer; the server adds those. If evidence is insufficient, output exactly NOT_FOUND. When a passage is marked SUPERSEDED, do not use its rule as current. Use the newest in-force amendment passage and cite both the original clause and the applicable circular. Explain what changed when a change summary is provided.`;
const notFound = "I could not find this in the documents.";
type StoredMessage = { id: string; role: "user" | "assistant"; text: string; citations: unknown[]; ts: Date };
type ConversationRecord = { _id: string; userId: string; messages: StoredMessage[]; createdAt?: Date; updatedAt?: Date };

function sse(controller: ReadableStreamDefaultController<Uint8Array>, event: string, data: unknown) {
  controller.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
}

export async function POST(request: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id || !session.user.role) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = requestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Invalid chat request" }, { status: 400 });
  const limit = await consumeRateLimit(`chat:${session.user.id}`, Number(process.env.CHAT_RATE_LIMIT ?? 30), Number(process.env.CHAT_RATE_WINDOW_SECONDS ?? 60));
  if (!limit.allowed) return Response.json({ error: "Too many questions. Please wait before trying again." }, { status: 429, headers: { "Retry-After": String(limit.retryAfter) } });
  const conversationId = parsed.data.conversationId ?? randomUUID();
  const user = { id: session.user.id, role: session.user.role, packages: session.user.packages };
  const db = await getDb();
  const conversations = db.collection<ConversationRecord>("conversations");
  const existing = parsed.data.conversationId ? await conversations.findOne({ _id: conversationId, userId: user.id }, { projection: { messages: 1 } }) : null;
  if (parsed.data.conversationId && !existing) return Response.json({ error: "Conversation not found" }, { status: 404 });
  const history = ((existing?.messages ?? []) as { role: "user" | "assistant"; text: string }[]).slice(-8);
  const responseStream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const startedAt = Date.now();
      let retrievedIds: string[] = [];
      let inputTokens = 0;
      let outputTokens = 0;
      try {
        sse(controller, "progress", { stage: "retrieving" });
        const providers = configuredProviders();
        let standaloneQuestion = parsed.data.question;
        try { standaloneQuestion = await providers.llm.rewriteQuestion(parsed.data.question, history); } catch { /* Original question remains safe to search. */ }
        const result = await hybridSearch(db, standaloneQuestion, user, providers.embeddings, Number(process.env.RETRIEVAL_TOP_K ?? 8), parsed.data.mode);
        retrievedIds = result.passages.map(passage => String(passage._id));
        const threshold = Number(process.env.MIN_SCORE_THRESHOLD ?? 0.15);
        const asOnDate = new Date();
        const resolved = await resolveAmendments(db, result.passages, user, asOnDate);
        const passageMap = new Map<string, CitationPassage>();
        const evidence: string[] = [];
        let referenceNumber = 0;
        let verbatimClauseAnswer: string | null = null;
        let verbatimClauseIds: string[] = [];
        let verbatimClauseIsCircular = true;
        for (const item of resolved) {
          const originalId = `P${++referenceNumber}`;
          passageMap.set(originalId, item.original);
          const originalLabel = `(${item.original.title ?? "Project document"}, p.${item.original.page}${item.original.pageEnd > item.original.page ? `-${item.original.pageEnd}` : ""}${item.original.clauseNo ? `, cl ${item.original.clauseNo}` : ""})`;
          evidence.push(`[${originalId}] ${originalLabel}${item.superseded ? " SUPERSEDED historical passage; do not apply as current rule." : ""}\n${item.original.text}`);
          item.circulars.forEach((circular, index) => {
            const id = `P${++referenceNumber}`;
            passageMap.set(id, circular);
            const label = `(${circular.title ?? "Amending circular"}, p.${circular.page}${circular.clauseNo ? `, cl ${circular.clauseNo}` : ""})`;
            const latest = index === item.circulars.length - 1 ? "LATEST APPLICABLE AMENDMENT" : "AMENDMENT IN CHAIN";
            evidence.push(`[${id}] ${label} ${latest}${index === item.circulars.length - 1 && item.changeSummary ? `; change: ${item.changeSummary}` : ""}\n${circular.text}`);
          });
          const isCircularSource = /circular/i.test(item.original.title ?? "");
          if (result.clauseNo && item.original.clauseNo === result.clauseNo && (verbatimClauseAnswer === null || (verbatimClauseIsCircular && !isCircularSource))) {
            const firstId = `P${referenceNumber - item.circulars.length}`;
            const sourceIds = [firstId, ...item.circulars.map((_, index) => `P${Number(firstId.slice(1)) + index + 1}`)];
            const sources = [item.original, ...item.circulars].map((source, index) => ({ text: source.text, placeholder: sourceIds[index]! }));
            verbatimClauseAnswer = buildVerbatimClauseAnswer(sources);
            verbatimClauseIds = sourceIds;
            verbatimClauseIsCircular = isCircularSource;
          }
        }
        const belowThreshold = result.bestVectorScore < threshold && !result.clauseNo;
        let answer: string;
        let validated: ReturnType<typeof validateCitations> = { answer: "", citations: [], uncitedSentences: [] };
        if (!result.passages.length || belowThreshold) {
          answer = notFound;
        } else if (verbatimClauseAnswer !== null) {
          answer = verbatimClauseAnswer;
          validated = {
            answer,
            citations: verbatimClauseIds.flatMap(placeholder => {
              const passage = passageMap.get(placeholder);
              if (!passage) return [];
              return [{ placeholder, chunkId: String(passage._id), docId: passage.docId, ...(passage.version ? { version: passage.version } : {}), title: passage.title ?? "Project document", page: passage.page, pageEnd: passage.pageEnd ?? passage.page, clauseNo: passage.clauseNo ?? null, bbox: passage.bbox ?? [], text: passage.text, ...(passage.docType ? { docType: passage.docType } : {}), ...(passage.package ? { package: passage.package } : {}) }];
            }),
            uncitedSentences: [],
          };
        } else {
          sse(controller, "progress", { stage: "generating" });
          const userPrompt = `Question: ${standaloneQuestion}\nRules are evaluated as in force on ${asOnDate.toISOString().slice(0, 10)}.\n\nPassages:\n${evidence.join("\n\n")}`;
          let generated = "";
          for await (const event of providers.llm.streamAnswer(systemPrompt, userPrompt)) {
            if (event.text) generated += event.text;
            if (event.inputTokens !== undefined) inputTokens = event.inputTokens;
            if (event.outputTokens !== undefined) outputTokens = event.outputTokens;
          }
          if (generated.trim() === "NOT_FOUND") answer = notFound;
          else {
            validated = validateCitations(generated, passageMap);
            answer = validated.answer || notFound;
            if (answer === notFound) validated.citations = [];
          }
        }
        const citations = answer === notFound
          ? result.passages.map((passage, index) => ({ placeholder: `P${index + 1}`, chunkId: String(passage._id), docId: passage.docId, ...(passage.version ? { version: passage.version } : {}), title: passage.title ?? "Project document", page: passage.page, pageEnd: passage.pageEnd, clauseNo: passage.clauseNo ?? null, bbox: passage.bbox ?? [], text: passage.text, docType: passage.docType, package: passage.package }))
          : validated.citations;
        if (!inputTokens) inputTokens = Math.max(1, Math.ceil((parsed.data.question.length + evidence.join("\n").length) / 4));
        if (!outputTokens) outputTokens = Math.max(1, Math.ceil(answer.length / 4));
        const messageId = randomUUID();
        const ts = new Date();
        const userMessage: StoredMessage = { id: randomUUID(), role: "user", text: parsed.data.question, citations: [], ts };
        const assistantMessage: StoredMessage = { id: messageId, role: "assistant", text: answer, citations, ts: new Date() };
        await conversations.updateOne({ _id: conversationId, userId: user.id }, { $setOnInsert: { createdAt: ts }, $set: { updatedAt: ts }, $push: { messages: { $each: [userMessage, assistantMessage] } } }, { upsert: true });
        const cost = inputTokens / 1000 * Number(process.env.COST_PER_1K_TOKENS_IN ?? 0) + outputTokens / 1000 * Number(process.env.COST_PER_1K_TOKENS_OUT ?? 0);
        await db.collection("queryLogs").insertOne({ userId: user.id, latencyMs: Date.now() - startedAt, tokensIn: inputTokens, tokensOut: outputTokens, estCost: cost, retrievedChunkIds: retrievedIds, ts, mode: parsed.data.mode });
        sse(controller, "progress", { stage: "validating" });
        for (let i = 0; i < answer.length; i += 160) sse(controller, "token", { text: answer.slice(i, i + 160) });
        sse(controller, "citations", { citations, uncitedSentences: validated.uncitedSentences, conversationId, messageId, bestScore: result.bestVectorScore, rewriteApplied: standaloneQuestion !== parsed.data.question });
        sse(controller, "done", { ok: true });
      } catch {
        sse(controller, "error", { message: "The answer could not be completed. Check the search and model services, then try again." });
      } finally { controller.close(); }
    },
  });
  return new Response(responseStream, { headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" } });
}
