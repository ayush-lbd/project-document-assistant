export type VerbatimClauseSource = { text: string; placeholder: string };

/** Preserve each retrieved clause/amendment passage verbatim and append its server-owned citation marker. */
export function buildVerbatimClauseAnswer(sources: VerbatimClauseSource[]): string {
  return sources.map(source => `${source.text.trimEnd()} [${source.placeholder}]`).join("\n\n");
}
