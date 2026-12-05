import type { Db } from "mongodb";

export async function createIndexes(db: Db) {
  await db.collection("documents").createIndex({ status: 1 });
  await db.collection("documents").createIndex({ package: 1 });
  await db.collection("chunks").createIndex({ docId: 1, version: 1 });
  await db.collection("chunks").createIndex({ clauseNo: 1 });
  await db.collection("chunks").createIndex({ active: 1, package: 1, effectiveDate: 1 });
  await db.collection("amendments").createIndex({ targetDocId: 1, clauseNo: 1 });
  await db.collection("amendments").createIndex({ circularDocId: 1 }, { unique: true });
  await db.collection("feedback").createIndex({ messageId: 1, userId: 1 }, { unique: true });
  await db.collection("queryLogs").createIndex({ userId: 1, ts: -1 });
  const dim = Number(process.env.EMBED_DIM ?? 768);
  if (!Number.isInteger(dim) || dim < 1) throw new Error("EMBED_DIM must be a positive integer");
  const definitions = [
    { name: "chunks_vector", type: "vectorSearch", definition: { fields: [
      { type: "vector", path: "embedding", numDimensions: dim, similarity: "cosine" },
      ...["active", "package", "docType", "effectiveDate", "docId"].map(path => ({ type: "filter", path })),
    ] } },
    { name: "chunks_search", type: "search", definition: { mappings: { dynamic: false, fields: {
      text: { type: "string" }, clauseNo: { type: "string" }, active: { type: "boolean" }, package: { type: "token" },
      docType: { type: "token" }, effectiveDate: { type: "date" }, docId: { type: "string" },
    } } } },
  ];
  for (const index of definitions) {
    try { await db.command({ createSearchIndexes: "chunks", indexes: [index] }); }
    catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (!/already exists|Index already exists|duplicate/i.test(message)) throw error;
    }
  }
}
