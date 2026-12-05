import { readFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { loadEnvFile } from "node:process";
import { getDb } from "@assistant/core/src/db";
import { configuredProviders, type SessionUser } from "@assistant/core";
import { hybridSearch, type Passage } from "@assistant/core/src/retrieval";
import { resolveAmendments } from "@assistant/core/src/amendments";
import { validateCitations, type CitationPassage } from "@assistant/core/src/citations";
import { buildVerbatimClauseAnswer } from "@assistant/core/src/variant";

type EvalQuestion = {
  question: string;
  user: string;
  expectedDoc: string | null;
  expectedPage: number | null;
  type: string;
  history?: { role: "user" | "assistant"; text: string }[];
};

const notFound = "I could not find this in the documents.";
const systemPrompt = "Answer only from the supplied road project passages. Every factual sentence must end with its supplied citation placeholder, such as [P1]. Do not invent facts or page numbers. If evidence is insufficient, output exactly NOT_FOUND. Do not apply passages marked SUPERSEDED. When amended, use the latest in-force amendment and cite the original clause and circular.";

try { loadEnvFile(path.resolve(".env")); } catch { /* Docker Compose may already have supplied the environment. */ }

function citationFromPassage(placeholder: string, passage: CitationPassage) {
  return {
    placeholder,
    chunkId: String(passage._id),
    docId: passage.docId,
    ...(passage.version ? { version: passage.version } : {}),
    title: passage.title ?? "Project document",
    page: passage.page,
    pageEnd: passage.pageEnd ?? passage.page,
    clauseNo: passage.clauseNo ?? null,
    bbox: passage.bbox ?? [],
    text: passage.text,
    ...(passage.docType ? { docType: passage.docType } : {}),
    ...(passage.package ? { package: passage.package } : {}),
  };
}

async function main() {
  const allQuestions = JSON.parse(await readFile(path.resolve("eval/questions.json"), "utf8")) as EvalQuestion[];
  const limit = Math.max(0, Number(process.env.EVAL_LIMIT ?? 0));
  const db = await getDb();
  const providers = configuredProviders();
  const readyOnly = process.env.EVAL_READY_ONLY === "1";
  const readySampleIds = readyOnly
    ? new Set((await db.collection("documents").find({ status: "ready", sample: true }, { projection: { sampleDocId: 1 } }).toArray()).map(document => String(document.sampleDocId)))
    : null;
  const eligibleQuestions = readySampleIds
    ? allQuestions.filter(question => question.expectedDoc === null || readySampleIds.has(question.expectedDoc))
    : allQuestions;
  const questions = limit > 0 ? eligibleQuestions.slice(0, limit) : eligibleQuestions;
  if (!questions.length) throw new Error("Evaluation question set is empty");
  const userCache = new Map<string, SessionUser>();
  const documentCache = new Map<string, { docId: string } | null>();

  async function getUser(email: string) {
    const cached = userCache.get(email);
    if (cached) return cached;
    const record = await db.collection("users").findOne({ email });
    if (!record) throw new Error(`Seed user missing: ${email}`);
    const user: SessionUser = { id: String(record._id), role: record.role, packages: record.packages ?? [] };
    userCache.set(email, user);
    return user;
  }

  async function getExpectedDocument(sampleDocId: string) {
    if (!documentCache.has(sampleDocId)) {
      const record = await db.collection("documents").findOne({ sampleDocId }, { projection: { docId: 1 } });
      documentCache.set(sampleDocId, record ? { docId: String(record.docId) } : null);
    }
    return documentCache.get(sampleDocId) ?? null;
  }

  async function runMode(mode: "vector" | "hybrid") {
    const rows = [];
    let hitCount = 0;
    let citationCount = 0;
    let refusalCount = 0;
    let refusalTotal = 0;
    let leakedPassages = 0;
    let retrievalErrors = 0;

    for (const question of questions) {
      const user = await getUser(question.user);
      let standaloneQuestion = question.question;
      if (question.history?.length) {
        try { standaloneQuestion = await providers.llm.rewriteQuestion(question.question, question.history); }
        catch { /* Evaluate the original follow-up if rewriting is unavailable. */ }
      }
      let result: Awaited<ReturnType<typeof hybridSearch>>;
      try {
        result = await hybridSearch(db, standaloneQuestion, user, providers.embeddings, Number(process.env.RETRIEVAL_TOP_K ?? 8), mode);
      } catch (error) {
        retrievalErrors++;
        const refusalCase = question.type === "no_answer" || question.type === "restricted";
        if (refusalCase) refusalTotal++;
        rows.push({ question: question.question, user: question.user, type: question.type, expectedDoc: question.expectedDoc, expectedPage: question.expectedPage, hitAt5: question.expectedDoc === null ? null : false, citationAccurate: question.expectedDoc === null ? null : false, correctRefusal: refusalCase ? false : null, zeroLeak: true, retrieved: [], citationRefs: [], error: error instanceof Error ? `${error.name}${/\(\d{3}\)/.test(error.message) ? error.message.match(/\(\d{3}\)/)?.[0] : ""}` : "Retrieval failed" });
        if (process.env.EVAL_STOP_ON_ERROR === "1") break;
        continue;
      }
      const expected = question.expectedDoc ? await getExpectedDocument(question.expectedDoc) : null;
      const isExpected = (passage: Passage) => Boolean(expected && passage.docId === expected.docId && passage.page <= Number(question.expectedPage) && passage.pageEnd >= Number(question.expectedPage));
      const hitAt5 = question.expectedDoc === null ? null : result.passages.slice(0, 5).some(isExpected);
      if (hitAt5) hitCount++;

      const visible = (passage: Passage) => user.role !== "engineer" || passage.package === "all" || user.packages.includes(String(passage.package));
      const leaked = result.passages.filter(passage => !visible(passage)).length;
      leakedPassages += leaked;

      const resolved = await resolveAmendments(db, result.passages, user, new Date());
      const passageMap = new Map<string, CitationPassage>();
      const evidence: string[] = [];
      let reference = 0;
      let verbatimAnswer: string | null = null;
      let verbatimIds: string[] = [];
      let verbatimCircular = true;
      for (const item of resolved) {
        const originalId = `P${++reference}`;
        passageMap.set(originalId, item.original);
        evidence.push(`[${originalId}] (${item.original.title ?? "Project document"}, p.${item.original.page}${item.original.clauseNo ? `, cl ${item.original.clauseNo}` : ""})${item.superseded ? " SUPERSEDED" : ""}\n${item.original.text}`);
        item.circulars.forEach((circular, index) => {
          const id = `P${++reference}`;
          passageMap.set(id, circular);
          evidence.push(`[${id}] (${circular.title ?? "Circular"}, p.${circular.page}, cl ${circular.clauseNo ?? ""}) AMENDMENT\n${circular.text}`);
        });
        const isCircular = /circular/i.test(item.original.title ?? "");
        if (result.clauseNo && item.original.clauseNo === result.clauseNo && (verbatimAnswer === null || (verbatimCircular && !isCircular))) {
          const firstNumber = reference - item.circulars.length;
          verbatimIds = Array.from({ length: item.circulars.length + 1 }, (_, index) => `P${firstNumber + index}`);
          verbatimAnswer = buildVerbatimClauseAnswer([item.original, ...item.circulars].map((source, index) => ({ text: source.text, placeholder: verbatimIds[index]! })));
          verbatimCircular = isCircular;
        }
      }

      let answer = notFound;
      let citations: ReturnType<typeof citationFromPassage>[] = [];
      const belowThreshold = result.bestVectorScore < Number(process.env.MIN_SCORE_THRESHOLD ?? 0.15) && !result.clauseNo;
      if (result.passages.length && !belowThreshold && verbatimAnswer !== null) {
        answer = verbatimAnswer;
        citations = verbatimIds.flatMap(id => { const passage = passageMap.get(id); return passage ? [citationFromPassage(id, passage)] : []; });
      } else if (result.passages.length && !belowThreshold) {
        let generated = "";
        const prompt = `Question: ${standaloneQuestion}\n\nPassages:\n${evidence.join("\n\n")}`;
        try {
          for await (const event of providers.llm.streamAnswer(systemPrompt, prompt)) if (event.text) generated += event.text;
          if (generated.trim() !== "NOT_FOUND") {
            const validated = validateCitations(generated, passageMap);
            answer = validated.answer || notFound;
            citations = validated.citations;
          }
        } catch { answer = notFound; }
      }

      const citedExpected = question.expectedDoc === null ? null : citations.some(citation => {
        const source = resolved.flatMap(item => [item.original, ...item.circulars]).find(passage => String(passage._id) === citation.chunkId);
        return Boolean(expected && source && source.docId === expected.docId && source.page <= Number(question.expectedPage) && source.pageEnd >= Number(question.expectedPage));
      });
      if (citedExpected) citationCount++;
      const isRefusalCase = question.type === "no_answer" || question.type === "restricted";
      const correctRefusal = isRefusalCase ? answer === notFound : null;
      if (isRefusalCase) { refusalTotal++; if (correctRefusal) refusalCount++; }

      rows.push({ question: question.question, user: question.user, type: question.type, expectedDoc: question.expectedDoc, expectedPage: question.expectedPage, hitAt5, citationAccurate: citedExpected, correctRefusal, zeroLeak: leaked === 0, retrieved: result.passages.slice(0, 5).map(passage => ({ docId: passage.docId, page: passage.page, pageEnd: passage.pageEnd, package: passage.package })), citationRefs: citations.map(citation => ({ docId: citation.docId, page: citation.page })), answer: answer.slice(0, 700) });
    }

    const answerableTotal = rows.filter(row => row.expectedDoc !== null).length;
    return {
      mode,
      totalQuestions: questions.length,
      completedQuestions: rows.length,
      allQuestions: allQuestions.length,
      hitAt5: answerableTotal ? hitCount / answerableTotal : 0,
      hitAt5Count: hitCount,
      answerableQuestions: answerableTotal,
      citationAccuracy: answerableTotal ? citationCount / answerableTotal : 0,
      citationAccuracyCount: citationCount,
      correctRefusalRate: refusalTotal ? refusalCount / refusalTotal : 0,
      correctRefusalCount: refusalCount,
      refusalQuestions: refusalTotal,
      zeroLeak: leakedPassages === 0,
      leakedPassageCount: leakedPassages,
      retrievalErrors,
      rows,
    };
  }

  const resultsDir = path.resolve("eval/results");
  await mkdir(resultsDir, { recursive: true });
  const reports = [];
  const modes = process.env.EVAL_MODE === "vector" || process.env.EVAL_MODE === "hybrid"
    ? [process.env.EVAL_MODE]
    : ["vector", "hybrid"] as const;
  const isSubset = questions.length < allQuestions.length || modes.length < 2;
  for (const mode of modes) {
    const report = await runMode(mode);
    reports.push(report);
    await writeFile(path.join(resultsDir, `${mode}${isSubset ? "-smoke" : ""}.json`), `${JSON.stringify(report, null, 2)}\n`, "utf8");
  }
  const lines = ["# Evaluation results", "", "| Mode | Hit@5 | Citation accuracy | Correct refusal | Zero leak |", "|---|---:|---:|---:|---|"];
  for (const report of reports) lines.push(`| ${report.mode} | ${(report.hitAt5 * 100).toFixed(1)}% (${report.hitAt5Count}/${report.answerableQuestions}) | ${(report.citationAccuracy * 100).toFixed(1)}% (${report.citationAccuracyCount}/${report.answerableQuestions}) | ${(report.correctRefusalRate * 100).toFixed(1)}% (${report.correctRefusalCount}/${report.refusalQuestions}) | ${report.zeroLeak ? "PASS" : `FAIL (${report.leakedPassageCount})`} |`);
  lines.push("", `Questions: ${questions.length}. Generated from the seeded corpus using current Atlas and configured model providers.`, "");
  await writeFile(path.join(resultsDir, `${isSubset ? "smoke-" : ""}summary.md`), lines.join("\n"), "utf8");
  console.log(lines.join("\n"));
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : "Evaluation failed");
  process.exitCode = 1;
});
