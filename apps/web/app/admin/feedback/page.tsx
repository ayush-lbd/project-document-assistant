import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "../../../lib/auth";
import { FeedbackAdmin } from "./ui";

export const dynamic = "force-dynamic";
export default async function AdminFeedbackPage() {
  const session = await getServerSession(authOptions);
  if (!session) redirect("/signin");
  if (session.user.role !== "admin") redirect("/");
  return <FeedbackAdmin />;
}
