import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "../../lib/auth";
import { Chat } from "./ui";

export const dynamic = "force-dynamic";
export default async function ChatPage() {
  const session = await getServerSession(authOptions);
  if (!session) redirect("/signin");
  return <Chat isAdmin={session.user.role === "admin"} />;
}
