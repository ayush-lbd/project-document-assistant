import { getDb } from "@assistant/core/src/db";
import { ObjectId } from "mongodb";
import { createIngestionQueue } from "@assistant/core/src/queue";
import { requireAdmin } from "../../../../../../lib/admin";

export const runtime = "nodejs";
export async function POST(_request: Request, context: { params: Promise<{ docId: string }> }) {
  if (!(await requireAdmin())) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { docId } = await context.params;
  let objectId: ObjectId;
  try { objectId = new ObjectId(docId); } catch { return Response.json({ error: "Document not found" }, { status: 404 }); }
  const db = await getDb();
  const document = await db.collection("documents").findOne({ _id: objectId, status: "failed" });
  if (!document) return Response.json({ error: "Failed document not found" }, { status: 404 });
  const queue = createIngestionQueue();
  try {
    const retryVersion = document.pendingVersion ?? document.version;
    await queue.add("ingest", { docId: String(document._id), version: retryVersion }, { jobId: `${document._id}-v${retryVersion}-retry-${Date.now()}`, attempts: 1 });
    await db.collection("documents").updateOne({ _id: document._id, status: "failed" }, { $set: { status: "queued", failReason: null } });
    return Response.json({ status: "queued" }, { status: 202 });
  } finally { await queue.close(); }
}
