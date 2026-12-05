"use client";
import { useEffect, useState } from "react";
import Link from "next/link";

type Feedback = { vote: "up" | "down"; comment: string; answer: string; ts: string };
export function FeedbackAdmin() {
  const [vote, setVote] = useState("");
  const [items, setItems] = useState<Feedback[]>([]);
  useEffect(() => { void fetch(`/api/admin/feedback${vote ? `?vote=${vote}` : ""}`, { cache: "no-store" }).then(response => response.json()).then(data => setItems(data.feedback ?? [])); }, [vote]);
  return <main className="mx-auto max-w-5xl space-y-6 p-8"><header className="flex items-center justify-between"><h1 className="text-3xl font-semibold">Answer feedback</h1><Link href="/admin/documents" className="underline">Documents</Link></header><label>Filter by vote <select value={vote} onChange={event => setVote(event.target.value)} className="ml-2 rounded border bg-white p-2"><option value="">All</option><option value="up">Helpful</option><option value="down">Not helpful</option></select></label><section className="space-y-3">{items.length ? items.map((item, index) => <article key={index} className="rounded-xl border bg-white p-5"><p className="text-sm font-medium">{item.vote === "up" ? "👍 Helpful" : "👎 Not helpful"} · {new Date(item.ts).toLocaleString()}</p><p className="mt-3 whitespace-pre-wrap">{item.answer}</p>{item.comment && <p className="mt-3 rounded bg-slate-50 p-3 text-sm">{item.comment}</p>}</article>) : <p className="rounded border bg-white p-8 text-center text-slate-500">No feedback yet.</p>}</section></main>;
}
