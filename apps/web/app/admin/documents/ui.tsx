"use client";
import { FormEvent, useCallback, useEffect, useState } from "react";
import { signOut } from "next-auth/react";

type DocumentRow = { _id: string; title: string; docType: string; package: string; status: string; failReason?: string | null; version: number; pageCount?: number | null; createdAt: string };
const types = ["contract", "spec", "quality_manual", "circular", "minutes"] as const;

export function DocumentAdmin() {
  const [documents, setDocuments] = useState<DocumentRow[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [docType, setDocType] = useState<string>("contract");
  const [refresh, setRefresh] = useState(0);
  const load = useCallback(async () => {
    const response = await fetch("/api/admin/documents", { cache: "no-store" });
    if (response.ok) setDocuments((await response.json()).documents);
  }, []);
  useEffect(() => { void load(); const timer = window.setInterval(load, 3500); return () => window.clearInterval(timer); }, [load, refresh]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setMessage("");
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const response = await fetch("/api/admin/documents", { method: "POST", body: form });
    const result = await response.json();
    setBusy(false);
    if (!response.ok) { setMessage(result.error ?? "Upload failed."); return; }
    setMessage("Upload accepted. Indexing has been queued.");
    formElement.reset(); setDocType("contract"); setRefresh(n => n + 1);
  }
  async function retry(id: string) {
    const response = await fetch(`/api/admin/documents/${encodeURIComponent(id)}/retry`, { method: "POST" });
    const result = await response.json(); setMessage(response.ok ? "Retry queued." : result.error ?? "Retry failed."); setRefresh(n => n + 1);
  }
  async function replaceDocument(id: string, file?: File) {
    if (!file) return;
    const data = new FormData(); data.append("file", file);
    const response = await fetch(`/api/admin/documents/${encodeURIComponent(id)}/replace`, { method: "POST", body: data });
    const result = await response.json(); setMessage(response.ok ? `Replacement v${result.version} queued for indexing.` : result.error ?? "Replacement failed."); setRefresh(n => n + 1);
  }
  return <main className="mx-auto max-w-6xl space-y-8 p-6 md:p-10"><header className="flex flex-wrap items-center justify-between gap-3"><div><h1 className="text-3xl font-semibold">Document indexing</h1><p className="mt-1 text-slate-600">Upload project PDFs and monitor ingestion status.</p></div><button onClick={() => signOut({ callbackUrl: "/signin" })} className="rounded border bg-white px-4 py-2">Sign out</button></header>
    <nav className="flex gap-4 text-sm"><a href="/chat" className="underline">Chat</a><a href="/admin/feedback" className="underline">Feedback</a><a href="/admin/stats" className="underline">Stats</a></nav>
    <form onSubmit={submit} className="grid gap-4 rounded-xl border bg-white p-5 md:grid-cols-2">
      <h2 className="text-xl font-semibold md:col-span-2">Add a document</h2>
      <label className="text-sm">Title<input required name="title" maxLength={200} className="mt-1 w-full rounded border px-3 py-2" /></label>
      <label className="text-sm">Document type<select name="docType" value={docType} onChange={event => setDocType(event.target.value)} className="mt-1 w-full rounded border px-3 py-2">{types.map(type => <option key={type}>{type}</option>)}</select></label>
      <label className="text-sm">Issue date<input required name="issueDate" type="date" className="mt-1 w-full rounded border px-3 py-2" /></label>
      <label className="text-sm">Effective date<input required name="effectiveDate" type="date" className="mt-1 w-full rounded border px-3 py-2" /></label>
      <label className="text-sm">Package<select name="package" className="mt-1 w-full rounded border px-3 py-2"><option value="all">All packages</option><option>Package 1</option><option>Package 2</option></select></label>
      <label className="text-sm">PDF file<input required name="file" type="file" accept="application/pdf,.pdf" className="mt-1 w-full rounded border px-3 py-2" /></label>
      {docType === "circular" && <><label className="text-sm">Document being amended<select required name="amendsDocId" className="mt-1 w-full rounded border px-3 py-2"><option value="">Select a ready contract or specification</option>{documents.filter(doc => ["contract", "spec"].includes(doc.docType) && doc.status === "ready").map(doc => <option key={doc._id} value={doc._id}>{doc.title}</option>)}</select></label><label className="text-sm">Clause number<input required name="amendsClauseNo" pattern="\d+(\.\d+)+" placeholder="13.3" className="mt-1 w-full rounded border px-3 py-2" /></label><label className="text-sm md:col-span-2">Change summary<textarea required name="changeSummary" maxLength={1000} className="mt-1 w-full rounded border px-3 py-2" /></label></>}
      <div className="flex items-center gap-3 md:col-span-2"><button disabled={busy} className="rounded bg-slate-900 px-4 py-2 text-white disabled:opacity-60">{busy ? "Uploading…" : "Upload and index"}</button>{message && <span role="status" className="text-sm text-slate-700">{message}</span>}</div>
    </form>
    <section className="overflow-hidden rounded-xl border bg-white"><div className="border-b p-5"><h2 className="text-xl font-semibold">Documents</h2></div><div className="overflow-x-auto"><table className="w-full min-w-[800px] text-left text-sm"><thead className="bg-slate-50"><tr>{["Title", "Type", "Package", "Version", "Pages", "Status", "Action"].map(label => <th key={label} className="px-4 py-3 font-medium">{label}</th>)}</tr></thead><tbody>{documents.length === 0 ? <tr><td colSpan={7} className="px-4 py-8 text-center text-slate-500">No documents have been uploaded.</td></tr> : documents.map(doc => <tr key={doc._id} className="border-t"><td className="px-4 py-3">{doc.title}{doc.failReason && <p className="mt-1 text-xs text-red-700">{doc.failReason}</p>}</td><td className="px-4 py-3">{doc.docType}</td><td className="px-4 py-3">{doc.package}</td><td className="px-4 py-3">{doc.version}</td><td className="px-4 py-3">{doc.pageCount ?? "—"}</td><td className="px-4 py-3"><span className="rounded bg-slate-100 px-2 py-1">{doc.status}</span></td><td className="px-4 py-3"><div className="flex items-center gap-2">{doc.status === "failed" && <button onClick={() => retry(doc._id)} className="rounded border px-3 py-1">Retry</button>}{doc.status === "ready" && <label className="cursor-pointer rounded border px-3 py-1">Replace<input className="sr-only" type="file" accept="application/pdf,.pdf" onChange={event => { void replaceDocument(doc._id, event.target.files?.[0]); event.currentTarget.value = ""; }} /></label>}</div></td></tr>)}</tbody></table></div></section>
  </main>;
}
