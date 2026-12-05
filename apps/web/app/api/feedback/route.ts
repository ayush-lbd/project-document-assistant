import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDb } from "@assistant/core/src/db";
import { documentAccessFilter } from "@assistant/core";
import { getServerSession } from "next-auth";
import { authOptions } from "../../../lib/auth";

export const runtime = "nodejs";
const schema = z.object({ conversationId: z.string().uuid(), messageId: z.string().uuid(), vote: z.enum(["up", "down"]), comment: z.string().trim().max(2000).optional().default("") });

export async function POST(request: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id || !session.user.role) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Invalid feedback" }, { status: 400 });
  const db = await getDb();
  const conversation = await db.collection("conversations").findOne({ _id: parsed.data.conversationId as never, userId: session.user.id }, { projection: { messages: 1 } });
  const message = (conversation?.messages as { id?: string; citations?: { docId: string }[] }[] | undefined)?.find(item => item.id === parsed.data.messageId);
  if (!message) return Response.json({ error: "Message not found" }, { status: 404 });
  const user = { id: session.user.id, role: session.user.role, packages: session.user.packages };
  const ids = (message.citations ?? []).flatMap(citation => { try { return [new ObjectId(citation.docId)]; } catch { return []; } });
  if (ids.length) {
    const visible = await db.collection("documents").countDocuments({ _id: { $in: ids }, ...documentAccessFilter(user) });
    if (visible !== new Set(ids.map(String)).size) return Response.json({ error: "Message citations are no longer available" }, { status: 404 });
  }
  await db.collection("feedback").updateOne({ messageId: parsed.data.messageId, userId: session.user.id }, { $set: { conversationId: parsed.data.conversationId, vote: parsed.data.vote, comment: parsed.data.comment, ts: new Date() } }, { upsert: true });
  return Response.json({ saved: true });
}
