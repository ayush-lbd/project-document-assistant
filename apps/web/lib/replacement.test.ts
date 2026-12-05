import { describe, expect, it } from "vitest";
import { ObjectId, type Db, type MongoClient } from "mongodb";
import { packageAccessFilter } from "@assistant/core";
import { activateReplacement } from "@assistant/core/src/replacement";

describe("document replacement activation", () => {
  it("removes old version text from active search results and activates the new version", async () => {
    const rows = [
      { docId: "doc-1", version: 1, active: true, package: "all", text: "old superseded requirement" },
      { docId: "doc-1", version: 2, active: false, package: "all", text: "corrected current requirement" },
    ];
    const operations: string[] = [];
    const matches = (row: Record<string, unknown>, filter: Record<string, unknown>): boolean => Object.entries(filter).every(([key, value]) => key === "$or" ? (value as Record<string, unknown>[]).some(branch => matches(row, branch)) : key === "active" ? row.active === value : key === "package" && typeof value === "object" ? (value as { $in: string[] }).$in.includes(String(row.package)) : row[key] === value);
    const chunkCollection = {
      async updateMany(filter: Record<string, unknown>, update: { $set: Record<string, unknown> }) { operations.push(`update:${filter.version}`); for (const row of rows) if (matches(row, filter)) Object.assign(row, update.$set); return { modifiedCount: 1 }; },
      async deleteMany(filter: Record<string, unknown>) { operations.push(`delete:${filter.version}`); for (let i = rows.length - 1; i >= 0; i--) if (matches(rows[i]!, filter)) rows.splice(i, 1); return { deletedCount: 1 }; },
      find(filter: Record<string, unknown>) { return { async toArray() { return rows.filter(row => matches(row, filter)); } }; },
    };
    const docsCollection = { async updateOne() { operations.push("update-document"); return { matchedCount: 1 }; } };
    const db = { collection(name: string) { return name === "chunks" ? chunkCollection : docsCollection; } } as unknown as Db;
    const mongo = { startSession() { return { async withTransaction(callback: () => Promise<void>) { await callback(); }, async endSession() {} }; } } as unknown as MongoClient;
    await activateReplacement(db, mongo, { documentId: new ObjectId(), chunkDocId: "doc-1", oldVersion: 1, newVersion: 2, oldFileKey: "doc-1/v1.pdf", oldChecksum: "old", newFileKey: "doc-1/v2.pdf", newChecksum: "new", pageCount: 1 });
    const activeOldVersion = await chunkCollection.find({ ...packageAccessFilter({ id: "head", role: "head_office", packages: [] }), docId: "doc-1", version: 1 }).toArray();
    const active = await chunkCollection.find({ ...packageAccessFilter({ id: "head", role: "head_office", packages: [] }), docId: "doc-1" }).toArray();
    expect(activeOldVersion).toEqual([]);
    expect(active.map(row => row.text)).toEqual(["corrected current requirement"]);
    expect(operations).toEqual(["update:1", "delete:1", "update:2", "update-document"]);
  });
});
