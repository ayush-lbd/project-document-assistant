import { createHash } from "node:crypto";
import { ObjectId } from "mongodb";
import { getDb } from "@assistant/core/src/db";
import { createStorageProvider } from "@assistant/core/src/storage";
import { createIngestionQueue } from "@assistant/core/src/queue";
import { requireAdmin } from "../../../../../../lib/admin";

export const runtime = "nodejs";
const maxBytes = 100 * 1024 * 1024;

export async function POST(request: Request, context: { params: Promise<{ docId: string }> }) {
  if (!(await requireAdmin())) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { docId } = await context.params;
  let id: ObjectId;
  try { id = new ObjectId(docId); } catch { return Response.json({ error: "Document not found" }, { status: 404 }); }
  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) return Response.json({ error: "A replacement PDF is required" }, { status: 400 });
  if (file.size < 1 || file.size > maxBytes) return Response.json({ error: "PDF must be between 1 byte and 100 MB" }, { status: 413 });
  const data = Buffer.from(await file.arrayBuffer());
  if (file.type !== "application/pdf" || data.subarray(0, 5).toString("ascii") !== "%PDF-") return Response.json({ error: "Only valid PDF files are accepted" }, { status: 415 });
  const db = await getDb();
  const document = await db.collection("documents").findOne({ _id: id, status: "ready", pendingVersion: { $exists: false } });
  if (!document) return Response.json({ error: "Only a ready document without another pending replacement can be replaced" }, { status: 409 });
  const version = Number(document.version) + 1;
  const docIdString = String(document._id);
  const fileKey = `${docIdString}/v${version}.pdf`;
  const checksum = createHash("sha256").update(data).digest("hex");
  const storage = createStorageProvider();
  try {
    await storage.save(fileKey, data);
    const updated = await db.collection("documents").updateOne({ _id: id, version: document.version, status: "ready", pendingVersion: { $exists: false } }, { $set: { status: "processing", failReason: null, pendingVersion: version, pendingFileKey: fileKey, pendingChecksum: checksum, replacementRequestedAt: new Date() } });
    if (!updated.matchedCount) { await storage.delete(fileKey); return Response.json({ error: "Document changed while the replacement was being uploaded" }, { status: 409 }); }
    const queue = createIngestionQueue();
    try { await queue.add("ingest", { docId: docIdString, version }, { jobId: `${docIdString}-v${version}`, attempts: 1, removeOnComplete: 50, removeOnFail: 100 }); }
    finally { await queue.close(); }
    return Response.json({ status: "processing", version }, { status: 202 });
  } catch {
    await storage.delete(fileKey).catch(() => undefined);
    await db.collection("documents").updateOne({ _id: id, pendingVersion: version }, { $set: { status: "ready", failReason: null }, $unset: { pendingVersion: "", pendingFileKey: "", pendingChecksum: "", replacementRequestedAt: "" } }).catch(() => undefined);
    return Response.json({ error: "Replacement could not be queued" }, { status: 503 });
  }
}
