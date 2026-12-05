import { z } from "zod";
import { getDb } from "@assistant/core/src/db";
import { configuredProviders } from "@assistant/core";
import { hybridSearch } from "@assistant/core/src/retrieval";
import { getServerSession } from "next-auth";
import { authOptions } from "../../../lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const schema = z.object({ question: z.string().trim().min(1).max(4000), history: z.array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().max(4000) })).max(20).default([]), mode: z.enum(["vector", "hybrid"]).default("hybrid") });

export async function POST(request: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id || !session.user.role) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Invalid search request" }, { status: 400 });
  const { embeddings, llm } = configuredProviders();
  let standaloneQuestion = parsed.data.question;
  let rewriteWarning: string | null = null;
  try { standaloneQuestion = await llm.rewriteQuestion(parsed.data.question, parsed.data.history); }
  catch { rewriteWarning = "Query rewrite was unavailable; searched the original question."; }
  try {
    const user = { id: session.user.id, role: session.user.role, packages: session.user.packages };
    const topK = Math.min(20, Math.max(1, Number(process.env.RETRIEVAL_TOP_K ?? 8)));
    const result = await hybridSearch(await getDb(), standaloneQuestion, user, embeddings, topK, parsed.data.mode);
    return Response.json({ question: standaloneQuestion, passages: result.passages, clauseNo: result.clauseNo, vectorCount: result.vectorCount, keywordCount: result.keywordCount, rewriteWarning });
  } catch {
    return Response.json({ error: "Search is temporarily unavailable. Check the model and Atlas search configuration." }, { status: 503 });
  }
}
