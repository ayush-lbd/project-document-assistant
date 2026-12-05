import { getDb } from "@assistant/core/src/db";
import { requireAdmin } from "../../../../lib/admin";

export const dynamic = "force-dynamic";
export async function GET() {
  if (!(await requireAdmin())) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const db = await getDb();
  const [overall] = await db.collection("queryLogs").aggregate([{ $group: { _id: null, answers: { $sum: 1 }, avgLatencyMs: { $avg: "$latencyMs" }, avgTokensIn: { $avg: "$tokensIn" }, avgTokensOut: { $avg: "$tokensOut" }, totalEstimatedCost: { $sum: "$estCost" }, avgEstimatedCost: { $avg: "$estCost" } } }]).toArray();
  const recent = await db.collection("queryLogs").find({}, { projection: { latencyMs: 1, tokensIn: 1, tokensOut: 1, estCost: 1, mode: 1, ts: 1 } }).sort({ ts: -1 }).limit(50).toArray();
  return Response.json({ overall: overall ?? { answers: 0, avgLatencyMs: 0, avgTokensIn: 0, avgTokensOut: 0, totalEstimatedCost: 0, avgEstimatedCost: 0 }, recent });
}
