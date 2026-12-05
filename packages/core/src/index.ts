export type UserRole = "admin" | "engineer" | "head_office";
export type DocumentType = "contract" | "spec" | "quality_manual" | "circular" | "minutes";

export interface DocumentMetadata {
  docId: string;
  title: string;
  docType: DocumentType;
  issueDate: string;
  effectiveDate: string;
  package: "all" | string;
}

export type SessionUser = { id: string; role: UserRole; packages: string[] };

export function documentAccessFilter(user: SessionUser) {
  if (user.role === "head_office" || user.role === "admin") return {};
  return { $or: [{ package: "all" }, { package: { $in: user.packages } }] };
}

export function packageAccessFilter(user: SessionUser) {
  if (user.role === "head_office" || user.role === "admin") return { active: true };
  return { active: true, $or: [{ package: "all" }, { package: { $in: user.packages } }] };
}

export function atlasSearchAccessFilter(user: SessionUser) {
  const filter: Record<string, unknown>[] = [{ equals: { path: "active", value: true } }];
  if (user.role !== "head_office" && user.role !== "admin") {
    filter.push({ compound: { should: [
      { equals: { path: "package", value: "all" } },
      ...(user.packages.length ? [{ in: { path: "package", value: user.packages } }] : []),
    ], minimumShouldMatch: 1 } });
  }
  return filter;
}

export type Ranked<T> = T & { _id: unknown };

export function reciprocalRankFusion<T extends { _id: unknown }>(lists: T[][], k = 60): T[] {
  const scores = new Map<string, { score: number; item: T }>();
  for (const list of lists) list.forEach((item, index) => {
    const key = String(item._id);
    const current = scores.get(key) ?? { score: 0, item };
    current.score += 1 / (k + index + 1);
    if (current.item === item) current.item = item;
    scores.set(key, current);
  });
  return [...scores.values()].sort((a, b) => b.score - a.score).map(({ item }) => item);
}

export function requestedClause(question: string): string | null {
  const match = question.match(/\b(?:clause\s*)?(\d+(?:\.\d+)+)\b/i);
  return match?.[1] ?? null;
}

export type ChatMessage = { role: "user" | "assistant"; text: string };
export interface EmbeddingProvider { embed(texts: string[], taskType?: "RETRIEVAL_DOCUMENT" | "RETRIEVAL_QUERY"): Promise<number[][]>; }
export type LLMStreamEvent = { text?: string; inputTokens?: number; outputTokens?: number };
export interface LLMProvider {
  rewriteQuestion(question: string, history: ChatMessage[]): Promise<string>;
  streamAnswer(systemPrompt: string, userPrompt: string): AsyncGenerator<LLMStreamEvent>;
}

let embeddingQueue = Promise.resolve();
let embeddingNextSlotAt = 0;

async function reserveEmbeddingCapacity(requestCount: number) {
  const configuredRpm = Number(process.env.EMBED_REQUESTS_PER_MINUTE ?? 30);
  if (!Number.isFinite(configuredRpm) || configuredRpm < 1) throw new Error("EMBED_REQUESTS_PER_MINUTE must be a positive number");
  const waitForSlot = embeddingQueue.then(async () => {
    const now = Date.now();
    const startAt = Math.max(now, embeddingNextSlotAt);
    embeddingNextSlotAt = startAt + requestCount * (60_000 / configuredRpm + 100);
    if (startAt > now) await new Promise(resolve => setTimeout(resolve, startAt - now));
  });
  embeddingQueue = waitForSlot.catch(() => undefined);
  await waitForSlot;
}

export function configuredProviders(): { embeddings: EmbeddingProvider; llm: LLMProvider } {
  const provider = process.env.EMBED_PROVIDER ?? "gemini";
  const llmProvider = process.env.LLM_PROVIDER ?? provider;
  return { embeddings: new ConfiguredEmbeddingProvider(provider), llm: new ConfiguredLLMProvider(llmProvider) };
}

class ConfiguredEmbeddingProvider implements EmbeddingProvider {
  constructor(private readonly provider: string) {}
  async embed(texts: string[], taskType: "RETRIEVAL_DOCUMENT" | "RETRIEVAL_QUERY" = "RETRIEVAL_DOCUMENT"): Promise<number[][]> {
    if (this.provider === "ollama") {
      const base = process.env.OLLAMA_BASE_URL ?? "http://localhost:11434";
      const model = process.env.EMBED_MODEL;
      if (!model) throw new Error("EMBED_MODEL is required");
      const response = await fetch(`${base}/api/embed`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model, input: texts }) });
      if (!response.ok) throw new Error(`Ollama embedding failed (${response.status})`);
      const data = await response.json() as { embeddings?: number[][] };
      if (!data.embeddings || data.embeddings.length !== texts.length) throw new Error("Ollama returned an invalid embedding batch");
      return data.embeddings;
    }
    const key = process.env.LLM_API_KEY;
    const model = process.env.EMBED_MODEL;
    if (!key || !model) throw new Error("LLM_API_KEY and EMBED_MODEL are required for Gemini embeddings");
    const vectors: number[][] = [];
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:embedContent`;
    for (const text of texts) {
      let response: Response | undefined;
      for (let attempt = 0; attempt < 5; attempt++) {
        await reserveEmbeddingCapacity(1);
        response = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json", "x-goog-api-key": key },
          body: JSON.stringify({ model: `models/${model}`, taskType, content: { parts: [{ text }] }, outputDimensionality: Number(process.env.EMBED_DIM ?? 768) }),
        });
        if (response.ok || (response.status !== 429 && response.status < 500)) break;
        if (attempt < 4) {
          const retryAfter = Number(response.headers.get("retry-after"));
          const delayMs = Number.isFinite(retryAfter) && retryAfter > 0
            ? Math.min(retryAfter * 1000, 60_000)
            : Math.min(1000 * 2 ** attempt, 30_000);
          await new Promise(resolve => setTimeout(resolve, delayMs));
        }
      }
      if (!response?.ok) throw new Error(`Gemini embedding failed (${response?.status ?? "no response"})`);
      const data = await response.json() as { embedding?: { values?: number[] } };
      if (!data.embedding?.values) throw new Error("Gemini returned an invalid embedding");
      const values = data.embedding.values;
      if (model === "gemini-embedding-001" && values.length !== 3072) {
        const norm = Math.sqrt(values.reduce((sum, value) => sum + value * value, 0));
        vectors.push(norm ? values.map(value => value / norm) : values);
      } else vectors.push(values);
    }
    return vectors;
  }
}

class ConfiguredLLMProvider implements LLMProvider {
  constructor(private readonly provider: string) {}
  async rewriteQuestion(question: string, history: ChatMessage[]): Promise<string> {
    if (this.provider === "ollama") {
      const base = process.env.OLLAMA_BASE_URL ?? "http://localhost:11434";
      const model = process.env.LLM_MODEL;
      if (!model) throw new Error("LLM_MODEL is required");
      const response = await fetch(`${base}/api/chat`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model, stream: false, messages: [{ role: "system", content: rewritePrompt }, { role: "user", content: rewriteInput(question, history) }] }) });
      if (!response.ok) throw new Error(`Ollama query rewrite failed (${response.status})`);
      const data = await response.json() as { message?: { content?: string } };
      return data.message?.content?.trim() || question;
    }
    const key = process.env.LLM_API_KEY;
    const model = process.env.LLM_MODEL;
    if (!key || !model) throw new Error("LLM_API_KEY and LLM_MODEL are required for Gemini rewriting");
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: "POST", headers: { "content-type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: rewritePrompt }] }, contents: [{ role: "user", parts: [{ text: rewriteInput(question, history) }] }] }),
    });
    if (!response.ok) throw new Error(`Gemini query rewrite failed (${response.status})`);
    const data = await response.json() as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
    return data.candidates?.[0]?.content?.parts?.map(part => part.text ?? "").join("").trim() || question;
  }

  async *streamAnswer(systemPrompt: string, userPrompt: string): AsyncGenerator<LLMStreamEvent> {
    if (this.provider === "ollama") {
      const base = process.env.OLLAMA_BASE_URL ?? "http://localhost:11434";
      const model = process.env.LLM_MODEL;
      if (!model) throw new Error("LLM_MODEL is required");
      const response = await fetch(`${base}/api/chat`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model, stream: true, messages: [{ role: "system", content: systemPrompt }, { role: "user", content: userPrompt }] }) });
      if (!response.ok || !response.body) throw new Error(`Ollama generation failed (${response.status})`);
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let pending = "";
      while (true) {
        const { value, done } = await reader.read();
        pending += decoder.decode(value, { stream: !done });
        const lines = pending.split(/\r?\n/);
        pending = lines.pop() ?? "";
        for (const line of lines) if (line.trim()) {
          const data = JSON.parse(line) as { message?: { content?: string }; done?: boolean; prompt_eval_count?: number; eval_count?: number };
          if (data.message?.content) yield { text: data.message.content };
          if (data.done) yield { inputTokens: data.prompt_eval_count ?? 0, outputTokens: data.eval_count ?? 0 };
        }
        if (done) break;
      }
      return;
    }
    const key = process.env.LLM_API_KEY;
    const model = process.env.LLM_MODEL;
    if (!key || !model) throw new Error("LLM_API_KEY and LLM_MODEL are required for Gemini generation");
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`, {
      method: "POST", headers: { "content-type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: systemPrompt }] }, contents: [{ role: "user", parts: [{ text: userPrompt }] }] }),
    });
    if (!response.ok || !response.body) throw new Error(`Gemini generation failed (${response.status})`);
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = "";
    const emitBlock = async function* (block: string): AsyncGenerator<LLMStreamEvent> {
      const data = block.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).trim()).join("\n");
      if (!data || data === "[DONE]") return;
      const chunk = JSON.parse(data) as { candidates?: { content?: { parts?: { text?: string }[] } }[]; usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number } };
      const text = chunk.candidates?.[0]?.content?.parts?.map(part => part.text ?? "").join("") ?? "";
      if (text) yield { text };
      if (chunk.usageMetadata) yield { inputTokens: chunk.usageMetadata.promptTokenCount ?? 0, outputTokens: chunk.usageMetadata.candidatesTokenCount ?? 0 };
    };
    while (true) {
      const { value, done } = await reader.read();
      pending += decoder.decode(value, { stream: !done });
      const blocks = pending.split(/\r?\n\r?\n/);
      pending = blocks.pop() ?? "";
      for (const block of blocks) yield* emitBlock(block);
      if (done) break;
    }
    if (pending.trim()) yield* emitBlock(pending);
  }
}

const rewritePrompt = "Rewrite the user's latest message as a standalone search question using relevant conversation context. Preserve named clauses, packages, dates and technical terms. Output only the rewritten question; never answer it.";
function rewriteInput(question: string, history: ChatMessage[]) {
  const recent = history.slice(-8).map(message => `${message.role}: ${message.text}`).join("\n");
  return `Conversation:\n${recent || "(none)"}\n\nLatest question:\n${question}`;
}
