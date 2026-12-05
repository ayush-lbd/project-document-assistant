"use client";
import { useEffect, useState } from "react";
import { Document, Page, pdfjs } from "react-pdf";
import type { ResolvedCitation } from "@assistant/core/src/citations";
import "react-pdf/dist/Page/AnnotationLayer.css";
import "react-pdf/dist/Page/TextLayer.css";

pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();

export function PdfPanel({ citation, onClose }: { citation: ResolvedCitation; onClose: () => void }) {
  const [pageCount, setPageCount] = useState(0);
  const [currentPage, setCurrentPage] = useState(citation.page);
  const [pageSize, setPageSize] = useState({ width: 1, height: 1 });
  const [error, setError] = useState("");
  const page = Math.max(1, Math.min(pageCount || currentPage, currentPage));
  useEffect(() => { setCurrentPage(citation.page); }, [citation]);
  const boxes = citation.bbox ?? [];
  return <aside className="fixed inset-0 z-30 flex justify-end bg-black/40" aria-label="PDF citation viewer"><div className="flex h-full w-full max-w-3xl flex-col bg-white shadow-xl"><header className="flex items-start justify-between gap-4 border-b p-4"><div><h2 className="font-semibold">{citation.title}</h2><p className="text-sm text-slate-600">Page {citation.page}{citation.clauseNo ? ` · Clause ${citation.clauseNo}` : ""}</p></div><button onClick={onClose} className="rounded border px-3 py-1" aria-label="Close PDF viewer">Close</button></header><div className="flex items-center gap-3 border-b px-4 py-2"><button disabled={page <= 1} onClick={() => setCurrentPage(value => Math.max(1, value - 1))} className="rounded border px-2 py-1 disabled:opacity-40">Previous</button><span className="text-sm">Page {page}{pageCount ? ` of ${pageCount}` : ""}</span><button disabled={pageCount > 0 && page >= pageCount} onClick={() => setCurrentPage(value => Math.min(pageCount, value + 1))} className="rounded border px-2 py-1 disabled:opacity-40">Next</button></div><div className="flex-1 overflow-auto bg-slate-100 p-4"><div className="mx-auto w-fit"><div className="relative"><Document file={`/api/files/${encodeURIComponent(citation.docId)}?page=${page}${citation.version ? `&version=${citation.version}` : ""}`} onLoadSuccess={({ numPages }) => { setPageCount(numPages); setError(""); }} onLoadError={() => setError("The PDF could not be opened.")} loading={<p className="p-8">Loading PDF…</p>} error={<p className="p-8 text-red-700">{error || "Could not load this document."}</p>}><Page pageNumber={page} width={680} onLoadSuccess={info => setPageSize({ width: info.originalWidth, height: info.originalHeight })} renderTextLayer renderAnnotationLayer /></Document>{boxes.filter(box => box.length === 4).map((box, index) => <div key={index} className="pointer-events-none absolute border-2 border-amber-500 bg-amber-200/30" style={{ left: `${box[0]! / pageSize.width * 100}%`, top: `${box[1]! / pageSize.height * 100}%`, width: `${(box[2]! - box[0]!) / pageSize.width * 100}%`, height: `${(box[3]! - box[1]!) / pageSize.height * 100}%` }} />)}</div><blockquote className="mt-4 max-w-[680px] border-l-4 border-amber-500 bg-white p-3 text-sm">{citation.text}</blockquote></div></div></div></aside>;
}
