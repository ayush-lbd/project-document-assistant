import { ObjectId } from "mongodb";
import { getDb } from "@assistant/core/src/db";
import { createStorageProvider } from "@assistant/core/src/storage";
import { documentAccessFilter } from "@assistant/core";
import { getServerSession } from "next-auth";
import { authOptions } from "../../../../lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request, context: { params: Promise<{ docId: string }> }) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id || !session.user.role) return new Response("Not found", { status: 404 });
  const pageRaw = new URL(request.url).searchParams.get("page");
  if (pageRaw !== null && (!/^\d+$/.test(pageRaw) || Number(pageRaw) < 1)) return new Response("Invalid page", { status: 400 });
  const { docId } = await context.params;
  let id: ObjectId;
  try { id = new ObjectId(docId); } catch { return new Response("Not found", { status: 404 }); }
  const user = { id: session.user.id, role: session.user.role, packages: session.user.packages };
  const document = await (await getDb()).collection("documents").findOne({ _id: id, ...documentAccessFilter(user) }, { projection: { fileKey: 1, title: 1, version: 1, versions: 1 } });
  if (!document) return new Response("Not found", { status: 404 });
  try {
    const requestedVersion = new URL(request.url).searchParams.get("version");
    let fileKey = String(document.fileKey);
    if (requestedVersion !== null) {
      const version = Number(requestedVersion);
      if (!Number.isInteger(version) || version < 1) return new Response("Not found", { status: 404 });
      if (version === document.version) fileKey = String(document.fileKey);
      else {
        const retained = (document.versions as { version: number; fileKey: string }[] | undefined)?.find(item => item.version === version);
        if (!retained) return new Response("Not found", { status: 404 });
        fileKey = retained.fileKey;
      }
    }
    const data = await createStorageProvider().read(fileKey);
    const common = { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${String(document.title).replace(/[\r\n"/\\]/g, "_")}.pdf"`, "Accept-Ranges": "bytes", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
    const range = request.headers.get("range");
    if (range) {
      const match = range.match(/^bytes=(\d*)-(\d*)$/);
      if (!match || (!match[1] && !match[2])) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${data.length}` } });
      let start = match[1] ? Number(match[1]) : Math.max(0, data.length - Number(match[2]));
      let end = match[2] && match[1] ? Number(match[2]) : data.length - 1;
      if (start >= data.length || end < start) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${data.length}` } });
      end = Math.min(end, data.length - 1);
      return new Response(new Uint8Array(data.subarray(start, end + 1)), { status: 206, headers: { ...common, "Content-Length": String(end - start + 1), "Content-Range": `bytes ${start}-${end}/${data.length}` } });
    }
    return new Response(new Uint8Array(data), { headers: { ...common, "Content-Length": String(data.length) } });
  } catch {
    return new Response("File unavailable", { status: 404 });
  }
}
