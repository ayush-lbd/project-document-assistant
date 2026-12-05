import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "../../../lib/auth";
import { DocumentAdmin } from "./ui";

export const dynamic = "force-dynamic";
export default async function AdminDocumentsPage() {
  const session = await getServerSession(authOptions);
  if (!session) redirect("/signin");
  if (session.user.role !== "admin") redirect("/");
  return <DocumentAdmin />;
}
