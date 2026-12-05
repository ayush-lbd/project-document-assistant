export type CitationPassage = { _id: unknown; docId: string; version?: number; title?: string; page: number; pageEnd?: number; clauseNo?: string | null; bbox?: number[][]; text: string; docType?: string; package?: string };
export type ResolvedCitation = { placeholder: string; chunkId: string; docId: string; version?: number; title: string; page: number; pageEnd: number; clauseNo: string | null; bbox: number[][]; text: string; docType?: string; package?: string };

export function validateCitations(text: string, retrieved: Map<string, CitationPassage>) {
  const uncitedSentences: string[] = [];
  const citedIds = new Set<string>();
  const filtered = text.replace(/\b(?:pages?|p\.)\s*\d+(?:\s*[-–]\s*\d+)?\b/gi, "").replace(/\[P(\d+)\]/g, (marker, number: string) => {
    const id = `P${number}`;
    if (!retrieved.has(id)) return "";
    citedIds.add(id);
    return marker;
  });
  const sentences = filtered.split(/(?<=[.!?])\s+/u).map(sentence => sentence.trim()).filter(Boolean);
  const supported: string[] = [];
  for (const sentence of sentences) {
    const ids = [...sentence.matchAll(/\[P(\d+)\]/g)].map(match => `P${match[1]}`);
    if (!ids.length) { uncitedSentences.push(sentence); continue; }
    supported.push(sentence);
  }
  const citations = [...citedIds].map(placeholder => {
    const passage = retrieved.get(placeholder)!;
    return { placeholder, chunkId: String(passage._id), docId: passage.docId, ...(passage.version ? { version: passage.version } : {}), title: passage.title ?? "Project document", page: passage.page, pageEnd: passage.pageEnd ?? passage.page, clauseNo: passage.clauseNo ?? null, bbox: passage.bbox ?? [], text: passage.text, ...(passage.docType ? { docType: passage.docType } : {}), ...(passage.package ? { package: passage.package } : {}) } satisfies ResolvedCitation;
  });
  return { answer: supported.join(" ").trim(), citations, uncitedSentences };
}
