import { ObjectId } from "mongodb";
import { getDb } from "@assistant/core/src/db";
import { documentAccessFilter } from "@assistant/core";
import { getServerSession } from "next-auth";
import { authOptions } from "../../../../lib/auth";

export const runtime = "nodejs";
export async function GET(_request: Request, context: { params: Promise<{ conversationId: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id || !session.user.role) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { conversationId } = await context.params;
  const db = await getDb();
  const conversation = await db.collection("conversations").findOne({ _id: conversationId as never, userId: session.user.id });
  if (!conversation) return Response.json({ error: "Conversation not found" }, { status: 404 });
  const user = { id: session.user.id, role: session.user.role, packages: session.user.packages };
  const messages = (conversation.messages ?? []) as { citations?: { docId: string; [key: string]: unknown }[]; [key: string]: unknown }[];
  const citedIds = [...new Set(messages.flatMap(message => message.citations ?? []).map(citation => citation.docId))];
  const objectIds = citedIds.flatMap(id => { try { return [new ObjectId(id)]; } catch { return []; } });
  const visible = objectIds.length ? await db.collection("documents").find({ _id: { $in: objectIds }, ...documentAccessFilter(user) }, { projection: { _id: 1 } }).toArray() : [];
  const visibleIds = new Set(visible.map(doc => String(doc._id)));
  const safeMessages = messages.map(message => {
    const citations = message.citations ?? [];
    const visibleCitations = citations.filter(citation => visibleIds.has(citation.docId));
    const hiddenCitation = visibleCitations.length !== citations.length;
    return { ...message, ...(hiddenCitation ? { text: "This response references a document that is no longer available to your account." } : {}), citations: visibleCitations };
  });
  return Response.json({ conversationId, messages: safeMessages });
}
