"use client";
import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { signOut } from "next-auth/react";
import Link from "next/link";
import type { ResolvedCitation } from "@assistant/core/src/citations";
import { PdfPanel } from "./pdf-panel";

type Message = { id: string; role: "user" | "assistant"; text: string; citations: ResolvedCitation[]; messageId?: string; citationWarning?: boolean };

export function Chat({ isAdmin }: { isAdmin: boolean }) {
  const [conversationId, setConversationId] = useState("");
  const [messages, setMessages] = useState<Message[]>([]);
  const [question, setQuestion] = useState("");
  const [mode, setMode] = useState<"hybrid" | "vector">("hybrid");
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState("");
  const [activeCitation, setActiveCitation] = useState<ResolvedCitation | null>(null);
  const [error, setError] = useState("");
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const stored = localStorage.getItem("project-assistant-conversation");
    if (!stored) return;
    setConversationId(stored);
    void fetch(`/api/conversations/${encodeURIComponent(stored)}`, { cache: "no-store" }).then(async response => {
      if (!response.ok) { localStorage.removeItem("project-assistant-conversation"); setConversationId(""); return; }
      const data = await response.json();
      setMessages((data.messages ?? []).map((message: Message) => ({ ...message, messageId: message.id })));
    }).catch(() => undefined);
  }, []);
  useEffect(() => bottomRef.current?.scrollIntoView({ behavior: "smooth" }), [messages, stage]);

  const updateMessage = useCallback((id: string, update: (message: Message) => Message) => setMessages(current => current.map(message => message.id === id ? update(message) : message)), []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = question.trim();
    if (!text || busy) return;
    setQuestion(""); setBusy(true); setError(""); setStage("Searching documents…");
    const currentConversation = conversationId || crypto.randomUUID();
    if (!conversationId) { setConversationId(currentConversation); localStorage.setItem("project-assistant-conversation", currentConversation); }
    const userMessage: Message = { id: crypto.randomUUID(), role: "user", text, citations: [] };
    const responseId = crypto.randomUUID();
    setMessages(current => [...current, userMessage, { id: responseId, role: "assistant", text: "", citations: [] }]);
    try {
      const response = await fetch("/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ question: text, conversationId: currentConversation, mode }) });
      if (!response.ok || !response.body) throw new Error((await response.json().catch(() => ({}))).error ?? "Chat request failed.");
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let pending = "";
      while (true) {
        const { value, done } = await reader.read();
        pending += decoder.decode(value, { stream: !done });
        const blocks = pending.split(/\r?\n\r?\n/); pending = blocks.pop() ?? "";
        for (const block of blocks) {
          const event = block.match(/^event:\s*(.+)$/m)?.[1]?.trim();
          const dataLine = block.split(/\r?\n/).find(line => line.startsWith("data:"));
          if (!event || !dataLine) continue;
          const data = JSON.parse(dataLine.slice(5).trim());
          if (event === "progress") setStage(data.stage === "retrieving" ? "Searching documents…" : data.stage === "generating" ? "Preparing an answer…" : "Checking citations…");
          if (event === "token") { setStage(""); updateMessage(responseId, message => ({ ...message, text: message.text + data.text })); }
          if (event === "citations") updateMessage(responseId, message => ({ ...message, citations: data.citations ?? [], messageId: data.messageId, citationWarning: Boolean(data.uncitedSentences?.length) }));
          if (event === "error") setError(data.message ?? "Chat request failed.");
        }
        if (done) break;
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Chat request failed.");
      updateMessage(responseId, message => ({ ...message, text: "The answer could not be completed. Please try again." }));
    } finally { setBusy(false); setStage(""); }
  }

  async function sendFeedback(message: Message, vote: "up" | "down", comment: string) {
    if (!message.messageId || !conversationId) return;
    const response = await fetch("/api/feedback", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ conversationId, messageId: message.messageId, vote, comment }) });
    if (!response.ok) setError("Feedback could not be saved.");
  }

  function answerParts(message: Message) {
    const byId = new Map(message.citations.map(citation => [citation.placeholder, citation]));
    return message.text.split(/(\[P\d+\])/g).map((part, index) => {
      const citation = byId.get(part);
      return citation ? <button key={index} onClick={() => setActiveCitation(citation)} className="mx-1 inline rounded-full border border-blue-300 bg-blue-50 px-2 py-0.5 text-xs text-blue-900 hover:bg-blue-100">{citation.title}, p.{citation.page}</button> : <span key={index} className="whitespace-pre-wrap">{part}</span>;
    });
  }

  return <main className="mx-auto flex h-screen max-w-6xl flex-col p-4 md:p-8"><header className="flex flex-wrap items-center justify-between gap-3 border-b pb-4"><div><h1 className="text-2xl font-semibold">Project document assistant</h1><p className="text-sm text-slate-600">Answers are grounded in accessible project documents.</p></div><div className="flex items-center gap-3"><label className="text-sm">Search<select value={mode} onChange={event => setMode(event.target.value as "hybrid" | "vector")} className="ml-2 rounded border bg-white px-2 py-1"><option value="hybrid">Hybrid</option><option value="vector">Vector only</option></select></label>{isAdmin && <Link href="/admin/documents" className="text-sm underline">Documents</Link>}<button onClick={() => signOut({ callbackUrl: "/signin" })} className="rounded border bg-white px-3 py-1.5 text-sm">Sign out</button></div></header><section className="flex-1 space-y-5 overflow-y-auto py-5" aria-live="polite">{messages.length === 0 && <div className="mx-auto mt-16 max-w-xl text-center text-slate-600"><p className="text-lg">Ask a question about your project documents.</p><p className="mt-2 text-sm">Each answer will include source chips you can open in the PDF viewer.</p></div>}{messages.map(message => <article key={message.id} className={`max-w-4xl rounded-xl p-4 ${message.role === "user" ? "ml-auto bg-slate-900 text-white" : "border bg-white shadow-sm"}`}><p className="whitespace-pre-wrap leading-7">{message.role === "assistant" ? answerParts(message) : message.text}{message.role === "assistant" && !message.text && busy && <span className="animate-pulse">{stage || "Working…"}</span>}</p>{message.citationWarning && <p className="mt-2 text-xs text-amber-800">Uncited sentences were removed before display.</p>}{message.role === "assistant" && message.text === "I could not find this in the documents." && message.citations.length > 0 && <div className="mt-3 border-t pt-3"><p className="mb-2 text-xs font-semibold uppercase text-slate-600">Closest passages</p>{message.citations.map(citation => <button key={citation.placeholder + citation.chunkId} onClick={() => setActiveCitation(citation)} className="mr-2 mb-2 rounded-full border px-3 py-1 text-xs hover:bg-slate-50">{citation.title}, p.{citation.page}{citation.clauseNo ? ` · cl ${citation.clauseNo}` : ""}</button>)}</div>}{message.role === "assistant" && message.messageId && <FeedbackControl onSend={vote => sendFeedback(message, vote, "")} onComment={comment => sendFeedback(message, "down", comment)} />}</article>)}{error && <p role="alert" className="mx-auto max-w-4xl text-sm text-red-700">{error}</p>}<div ref={bottomRef} /></section><form onSubmit={submit} className="flex items-end gap-3 border-t pt-4"><label className="sr-only" htmlFor="question">Question</label><textarea id="question" value={question} onChange={event => setQuestion(event.target.value)} disabled={busy} rows={2} maxLength={4000} placeholder="Ask about a clause, quality requirement, or meeting decision…" className="min-h-14 flex-1 resize-y rounded-xl border bg-white p-3" /><button disabled={busy || !question.trim()} className="rounded-xl bg-slate-900 px-5 py-3 text-white disabled:opacity-50">{busy ? "Working…" : "Ask"}</button></form>{activeCitation && <PdfPanel citation={activeCitation} onClose={() => setActiveCitation(null)} />}</main>;
}

function FeedbackControl({ onSend, onComment }: { onSend: (vote: "up" | "down") => void; onComment: (comment: string) => void }) {
  const [comment, setComment] = useState("");
  const [show, setShow] = useState(false);
  const [saved, setSaved] = useState(false);
  return <div className="mt-3 flex flex-wrap items-center gap-2 border-t pt-3"><button onClick={() => { onSend("up"); setSaved(true); }} aria-label="Helpful answer" className="rounded border px-2 py-1 text-sm">👍</button><button onClick={() => setShow(!show)} aria-label="Not helpful" className="rounded border px-2 py-1 text-sm">👎</button>{saved && <span className="text-xs text-slate-500">Thanks for the feedback.</span>}{show && <form onSubmit={event => { event.preventDefault(); onComment(comment); setShow(false); setSaved(true); }} className="flex w-full gap-2"><input value={comment} onChange={event => setComment(event.target.value)} maxLength={2000} placeholder="Optional feedback" className="min-w-0 flex-1 rounded border px-2 py-1 text-sm" /><button className="rounded bg-slate-800 px-3 py-1 text-sm text-white">Send</button></form>}</div>;
}
