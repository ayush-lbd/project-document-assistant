import type { Db, Document } from "mongodb";
import { atlasSearchAccessFilter, packageAccessFilter, reciprocalRankFusion, requestedClause, type SessionUser } from "./index";
import type { EmbeddingProvider } from "./index";

export type Passage = Document & { _id: unknown; docId: string; version?: number; page: number; pageEnd: number; clauseNo?: string | null; text: string; title?: string; docType?: string; package?: string; bbox?: number[][]; score?: number };

export async function exactClauseLookup(db: Db, clauseNo: string, user: SessionUser, limit = 5, query = ""): Promise<Passage[]> {
  const matches = await db.collection("chunks").aggregate<Passage>([
    { $match: { ...packageAccessFilter(user), clauseNo } }, { $limit: Math.max(limit * 20, 100) },
    { $lookup: { from: "documents", let: { documentId: "$docId" }, pipeline: [{ $match: { $expr: { $eq: [{ $toString: "$_id" }, "$$documentId"] } } }, { $project: { title: 1, docType: 1, package: 1 } }], as: "document" } },
    { $unwind: { path: "$document", preserveNullAndEmptyArrays: true } }, { $addFields: { title: "$document.title", docType: "$document.docType", sourcePackage: "$document.package" } }, { $project: { embedding: 0, document: 0 } },
  ]).toArray();
  const text = query.toLowerCase();
  const preference = text.includes("specification") || /\bspec\b/.test(text)
    ? "specification"
    : text.includes("contract")
      ? "contract"
      : text.includes("circular")
        ? "circular"
        : text.includes("quality manual")
          ? "quality manual"
          : text.includes("meeting minutes") || text.includes("minutes")
            ? "minutes"
            : "";
  if (preference) matches.sort((a, b) => Number(String(b.title ?? "").toLowerCase().includes(preference)) - Number(String(a.title ?? "").toLowerCase().includes(preference)));
  return matches.slice(0, limit);
}

export async function vectorSearch(db: Db, queryVector: number[], user: SessionUser, limit = 8): Promise<Passage[]> {
  const filter = packageAccessFilter(user);
  return db.collection("chunks").aggregate<Passage>([
    { $vectorSearch: { index: "chunks_vector", path: "embedding", queryVector, numCandidates: Math.max(limit * 20, 100), limit, filter } },
    { $addFields: { score: { $meta: "vectorSearchScore" } } },
    { $lookup: { from: "documents", let: { documentId: "$docId" }, pipeline: [{ $match: { $expr: { $eq: [{ $toString: "$_id" }, "$$documentId"] } } }, { $project: { title: 1, docType: 1, package: 1 } }], as: "document" } },
    { $unwind: { path: "$document", preserveNullAndEmptyArrays: true } },
    { $addFields: { title: "$document.title", sourceDocType: "$document.docType", sourcePackage: "$document.package" } },
    { $project: { document: 0, embedding: 0 } },
  ]).toArray();
}

export async function keywordSearch(db: Db, query: string, user: SessionUser, limit = 8): Promise<Passage[]> {
  return db.collection("chunks").aggregate<Passage>([
    { $search: { index: "chunks_search", compound: { must: [{ text: { query, path: ["text", "clauseNo"] } }], filter: atlasSearchAccessFilter(user) } } },
    { $limit: limit },
    { $addFields: { score: { $meta: "searchScore" } } },
    { $lookup: { from: "documents", let: { documentId: "$docId" }, pipeline: [{ $match: { $expr: { $eq: [{ $toString: "$_id" }, "$$documentId"] } } }, { $project: { title: 1, docType: 1, package: 1 } }], as: "document" } },
    { $unwind: { path: "$document", preserveNullAndEmptyArrays: true } },
    { $addFields: { title: "$document.title", sourceDocType: "$document.docType", sourcePackage: "$document.package" } },
    { $project: { document: 0, embedding: 0 } },
  ]).toArray();
}

export async function hybridSearch(db: Db, query: string, user: SessionUser, embeddings: EmbeddingProvider, limit = 8, mode: "vector" | "hybrid" = "hybrid") {
  const [vector] = await embeddings.embed([query], "RETRIEVAL_QUERY");
  if (!vector?.length) throw new Error("Embedding provider returned no vector");
  const [semantic, lexical] = await Promise.all([
    vectorSearch(db, vector, user, limit),
    mode === "hybrid" ? keywordSearch(db, query, user, limit) : Promise.resolve([] as Passage[]),
  ]);
  const base = mode === "hybrid" ? reciprocalRankFusion([semantic, lexical]) : semantic;
  const clause = requestedClause(query);
  const exact = clause ? await exactClauseLookup(db, clause, user, limit, query) : [];
  return { passages: [...exact, ...base].filter((item, index, all) => all.findIndex(other => String(other._id) === String(item._id)) === index).slice(0, limit).map(item => ({ ...item, exactClause: Boolean(clause && item.clauseNo === clause) })), clauseNo: clause, vectorCount: semantic.length, keywordCount: lexical.length, bestVectorScore: semantic[0]?.score ?? 0 };
}
