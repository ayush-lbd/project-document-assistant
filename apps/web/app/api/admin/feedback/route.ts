import { getDb } from "@assistant/core/src/db";
import { requireAdmin } from "../../../../lib/admin";

export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  if (!(await requireAdmin())) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const vote = new URL(request.url).searchParams.get("vote");
  if (vote && vote !== "up" && vote !== "down") return Response.json({ error: "Invalid vote filter" }, { status: 400 });
  const db = await getDb();
  const feedback = await db.collection("feedback").find(vote ? { vote } : {}).sort({ ts: -1 }).limit(500).toArray();
  const items = await Promise.all(feedback.map(async item => {
    const conversation = await db.collection("conversations").findOne({ _id: item.conversationId as never, userId: item.userId }, { projection: { messages: 1 } });
    const message = (conversation?.messages as { id?: string; text?: string; citations?: unknown[] }[] | undefined)?.find(entry => entry.id === item.messageId);
    return { ...item, _id: String(item._id), answer: message?.text ?? "Message unavailable", citations: message?.citations ?? [] };
  }));
  return Response.json({ feedback: items });
}
