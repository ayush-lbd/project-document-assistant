import { Worker } from "bullmq";
import IORedis from "ioredis";
import { ObjectId } from "mongodb";
import { getDb, getMongoClient } from "@assistant/core/src/db";
import { createStorageProvider } from "@assistant/core/src/storage";
import { configuredProviders, type DocumentType } from "@assistant/core";
import { activateReplacement } from "@assistant/core/src/replacement";

type IngestionJob = { docId: string; version: number };
type Extracted = {
  pages: { page: number; text: string; kind: string }[];
  chunks: { page: number; pageEnd: number; clauseNo?: string | null; kind: string; text: string; bbox: number[][]; tableHeader?: string[]; tableRows?: string[][] }[];
  tables: unknown[];
};

function failureReason(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  if (/encrypted pdf/i.test(message)) return "Encrypted PDF is not supported. Upload an unlocked PDF.";
  if (/OCR engine missing/i.test(message)) return "OCR engine missing. Contact an administrator to repair the extraction service.";
  if (/no extractable text/i.test(message)) return "No extractable text was found in this PDF.";
  if (/100 MB/i.test(message)) return "PDF exceeds the 100 MB extraction limit.";
  if (/could not extract|invalid or unreadable pdf/i.test(message)) return "The PDF could not be read. Check that it is not damaged.";
  if (/embedding|api key|ollama|gemini/i.test(message)) return "Embedding failed. Check the configured embedding provider and model.";
  return "Indexing failed. Check the extraction and model services, then retry.";
}

async function ingest({ docId, version }: IngestionJob) {
  const db = await getDb();
  const docs = db.collection("documents");
  const objectId = new ObjectId(docId);
  const doc = await docs.findOne({ _id: objectId });
  if (!doc) return;
  const replacing = doc.pendingVersion === version && typeof doc.pendingFileKey === "string";
  if (!replacing && (doc.version !== version || doc.status === "ready")) return;
  await docs.updateOne({ _id: objectId }, { $set: { status: "processing", failReason: null } });
  try {
    const pdf = await createStorageProvider().read(String(replacing ? doc.pendingFileKey : doc.fileKey));
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(pdf)], { type: "application/pdf" }), `${docId}.pdf`);
    const extractUrl = process.env.EXTRACT_URL ?? "http://localhost:8000";
    const response = await fetch(`${extractUrl.replace(/\/$/, "")}/extract`, { method: "POST", body: form, signal: AbortSignal.timeout(5 * 60_000) });
    if (!response.ok) {
      const data = await response.json().catch(() => ({})) as { detail?: string };
      throw new Error(data.detail ?? `Extraction failed (${response.status})`);
    }
    const extracted = await response.json() as Extracted;
    if (!extracted.chunks.length) throw new Error("No extractable text found in PDF");
    const { embeddings } = configuredProviders();
    const chunks: Record<string, unknown>[] = [];
    for (let start = 0; start < extracted.chunks.length; start += 32) {
      const batch = extracted.chunks.slice(start, start + 32);
      const vectors = await embeddings.embed(batch.map(chunk => chunk.text), "RETRIEVAL_DOCUMENT");
      if (vectors.length !== batch.length) throw new Error("Embedding provider returned a partial batch");
      for (let i = 0; i < batch.length; i++) {
        const chunk = batch[i]!;
        const vector = vectors[i]!;
        if (vector.length !== Number(process.env.EMBED_DIM ?? 768)) throw new Error("Embedding dimension differs from EMBED_DIM");
        chunks.push({ ...chunk, docId, version, active: !replacing, package: String(doc.package), docType: doc.docType as DocumentType, effectiveDate: doc.effectiveDate, embedding: vector, createdAt: new Date() });
      }
    }
    await db.collection("chunks").deleteMany({ docId, version });
    if (chunks.length) await db.collection("chunks").insertMany(chunks, { ordered: true });
    if (replacing) {
      await activateReplacement(db, await getMongoClient(), { documentId: objectId, chunkDocId: docId, oldVersion: Number(doc.version), newVersion: version, oldFileKey: String(doc.fileKey), oldChecksum: String(doc.checksum), newFileKey: String(doc.pendingFileKey), newChecksum: String(doc.pendingChecksum), pageCount: extracted.pages.length });
    } else {
      await docs.updateOne({ _id: objectId, version }, { $set: { status: "ready", failReason: null, pageCount: extracted.pages.length, indexedAt: new Date() } });
    }
  } catch (error) {
    await db.collection("chunks").deleteMany({ docId, version });
    await docs.updateOne({ _id: objectId }, { $set: { status: "failed", failReason: failureReason(error), failedAt: new Date() } });
    throw error;
  }
}

const redisUrl = new URL(process.env.REDIS_URL ?? "redis://localhost:6379");
const connection = new IORedis({ host: redisUrl.hostname, port: Number(redisUrl.port || 6379), username: redisUrl.username || undefined, password: redisUrl.password || undefined, maxRetriesPerRequest: null });
const worker = new Worker<IngestionJob>("ingestion", job => ingest(job.data), { connection, concurrency: 1, limiter: { max: 4, duration: 1000 } });
worker.on("failed", job => { console.error(`Ingestion job failed: ${job?.id ?? "unknown"}; details suppressed.`); });
worker.on("ready", () => console.log("Ingestion worker is online."));
const shutdown = async () => { await worker.close(); await connection.quit(); process.exit(0); };
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
