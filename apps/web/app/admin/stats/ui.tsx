"use client";
import { useEffect, useState } from "react";
import Link from "next/link";

type Stats = { answers: number; avgLatencyMs: number; avgTokensIn: number; avgTokensOut: number; totalEstimatedCost: number; avgEstimatedCost: number };
export function StatsAdmin() {
  const [stats, setStats] = useState<Stats>({ answers: 0, avgLatencyMs: 0, avgTokensIn: 0, avgTokensOut: 0, totalEstimatedCost: 0, avgEstimatedCost: 0 });
  useEffect(() => { void fetch("/api/admin/stats", { cache: "no-store" }).then(response => response.json()).then(data => setStats(data.overall)); }, []);
  const cards = [["Answers", stats.answers], ["Average latency", `${Math.round(stats.avgLatencyMs)} ms`], ["Average input tokens", Math.round(stats.avgTokensIn)], ["Average output tokens", Math.round(stats.avgTokensOut)], ["Estimated total cost", `$${Number(stats.totalEstimatedCost).toFixed(4)}`], ["Estimated cost / answer", `$${Number(stats.avgEstimatedCost).toFixed(6)}`]];
  return <main className="mx-auto max-w-5xl space-y-6 p-8"><header className="flex items-center justify-between"><h1 className="text-3xl font-semibold">Usage statistics</h1><Link href="/admin/documents" className="underline">Documents</Link></header><section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{cards.map(([label, value]) => <article key={String(label)} className="rounded-xl border bg-white p-5"><p className="text-sm text-slate-600">{label}</p><p className="mt-2 text-2xl font-semibold">{value}</p></article>)}</section><p className="text-sm text-slate-600">Token and cost totals use provider usage when returned, otherwise token counts are estimated from text length.</p></main>;
}
