import { createHash } from "node:crypto";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@assistant/core/src/db";
import { createStorageProvider } from "@assistant/core/src/storage";
import { createIngestionQueue } from "@assistant/core/src/queue";
import { requireAdmin } from "../../../../lib/admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const uploadSchema = z.object({
  title: z.string().trim().min(2).max(200),
  docType: z.enum(["contract", "spec", "quality_manual", "circular", "minutes"]),
  issueDate: z.string().date(),
  effectiveDate: z.string().date(),
  package: z.string().trim().min(1).max(100),
  amendsDocId: z.string().optional(),
  amendsClauseNo: z.string().regex(/^\d+(?:\.\d+)+$/).optional(),
  changeSummary: z.string().trim().max(1000).optional(),
});
const MAX_PDF_BYTES = 100 * 1024 * 1024;

export async function GET() {
  if (!(await requireAdmin())) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const documents = await (await getDb()).collection("documents").find({}, { projection: { _id: 1, title: 1, docType: 1, issueDate: 1, effectiveDate: 1, package: 1, status: 1, failReason: 1, version: 1, pageCount: 1, createdAt: 1 } }).sort({ createdAt: -1 }).limit(300).toArray();
  return Response.json({ documents: documents.map(doc => ({ ...doc, _id: String(doc._id) })) });
}

export async function POST(request: Request) {
  const admin = await requireAdmin();
  if (!admin) return Response.json({ error: "Unauthorized" }, { status: 401 });
  let form: FormData;
  try { form = await request.formData(); } catch { return Response.json({ error: "Expected multipart form data" }, { status: 400 }); }
  const file = form.get("file");
  if (!(file instanceof File)) return Response.json({ error: "A PDF file is required" }, { status: 400 });
  if (file.size === 0 || file.size > MAX_PDF_BYTES) return Response.json({ error: "PDF must be between 1 byte and 100 MB" }, { status: 413 });
  const data = Buffer.from(await file.arrayBuffer());
  if (file.type !== "application/pdf" || data.subarray(0, 5).toString("ascii") !== "%PDF-") return Response.json({ error: "Only valid PDF files are accepted" }, { status: 415 });
  const raw = Object.fromEntries(["title", "docType", "issueDate", "effectiveDate", "package", "amendsDocId", "amendsClauseNo", "changeSummary"].map(key => [key, String(form.get(key) ?? "").trim()]));
  const parsed = uploadSchema.safeParse(raw);
  if (!parsed.success) return Response.json({ error: parsed.error.issues[0]?.message ?? "Invalid document details" }, { status: 400 });
  const input = parsed.data;
  if (input.docType === "circular" && (!input.amendsDocId || !input.amendsClauseNo || !input.changeSummary)) return Response.json({ error: "Circulars require the target document, clause and change summary" }, { status: 400 });
  if (input.docType !== "circular" && (input.amendsDocId || input.amendsClauseNo || input.changeSummary)) return Response.json({ error: "Amendment details are valid only for circulars" }, { status: 400 });
  const db = await getDb();
  let amendment: { docId: string; clauseNo: string; changeSummary: string } | null = null;
  if (input.docType === "circular") {
    let targetId: ObjectId;
    try { targetId = new ObjectId(input.amendsDocId); } catch { return Response.json({ error: "Amended document was not found" }, { status: 400 }); }
    const target = await db.collection("documents").findOne({ _id: targetId, docType: { $in: ["contract", "spec"] }, status: "ready" }, { projection: { _id: 1 } });
    if (!target) return Response.json({ error: "Amended document was not found" }, { status: 400 });
    amendment = { docId: String(target._id), clauseNo: input.amendsClauseNo!, changeSummary: input.changeSummary! };
  }
  const documentObjectId = new ObjectId();
  const docId = documentObjectId.toString();
  const version = 1;
  const fileKey = `${docId}/v${version}.pdf`;
  const checksum = createHash("sha256").update(data).digest("hex");
  const document = { _id: documentObjectId, title: input.title, docId, docType: input.docType, issueDate: new Date(`${input.issueDate}T00:00:00.000Z`), effectiveDate: new Date(`${input.effectiveDate}T00:00:00.000Z`), package: input.package, amends: amendment, version, status: "queued", failReason: null, fileKey, checksum, pageCount: null, supersededBy: null, createdAt: new Date(), createdBy: admin.id };
  const storage = createStorageProvider();
  try {
    await storage.save(fileKey, data);
    await db.collection("documents").insertOne(document);
    if (amendment) await db.collection("amendments").updateOne({ circularDocId: docId }, { $setOnInsert: { circularDocId: docId, targetDocId: amendment.docId, clauseNo: amendment.clauseNo, effectiveDate: document.effectiveDate, changeSummary: amendment.changeSummary } }, { upsert: true });
    const queue = createIngestionQueue();
    try { await queue.add("ingest", { docId, version }, { jobId: `${docId}-v${version}`, attempts: 1, removeOnComplete: 50, removeOnFail: 100 }); }
    finally { await queue.close(); }
    return Response.json({ document: { id: docId, title: document.title, status: document.status } }, { status: 202 });
  } catch (error) {
    await storage.delete(fileKey).catch(() => undefined);
    await db.collection("documents").deleteOne({ _id: documentObjectId }).catch(() => undefined);
    await db.collection("amendments").deleteOne({ circularDocId: docId }).catch(() => undefined);
    console.error("Document upload could not be queued:", error instanceof Error ? error.message : "unknown error");
    return Response.json({ error: "Document could not be saved and queued" }, { status: 503 });
  }
}
