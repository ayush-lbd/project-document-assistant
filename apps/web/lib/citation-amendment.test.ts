import { describe, expect, it } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { resolveAmendments } from "@assistant/core/src/amendments";
import { validateCitations } from "@assistant/core/src/citations";

const user = { id: "eng1", role: "engineer" as const, packages: ["Package 1"] };

describe("citation validation", () => {
  it("strips unknown citation ids and flags uncited sentences", () => {
    const validated = validateCitations("Compaction is 98% [P1]. Unsupported extra claim [P99]. Another uncited sentence.", new Map([["P1", { _id: "chunk-1", docId: "doc-1", title: "Specification", page: 13, pageEnd: 13, clauseNo: "4.12.3", text: "98 percent compaction" }]]));
    expect(validated.answer).toBe("Compaction is 98% [P1].");
    expect(validated.citations).toHaveLength(1);
    expect(validated.citations[0]?.page).toBe(13);
    expect(validated.uncitedSentences).toHaveLength(2);
    expect(validated.uncitedSentences.join(" ")).not.toContain("P99");
  });
});

describe("deterministic amendment resolution", () => {
  it("chooses the latest eligible amendment and follows a chain", async () => {
    const originalId = "111111111111111111111111";
    const first = "222222222222222222222222";
    const newest = "333333333333333333333333";
    const chained = "444444444444444444444444";
    const calls: { collection: string; filter: Record<string, unknown> }[] = [];
    const records: Record<string, unknown[]> = {
      [originalId]: [
        { circularDocId: first, targetDocId: originalId, clauseNo: "4.12.3", effectiveDate: new Date("2024-06-01"), changeSummary: "First change" },
        { circularDocId: newest, targetDocId: originalId, clauseNo: "4.12.3", effectiveDate: new Date("2024-08-01"), changeSummary: "Latest change" },
      ],
      [newest]: [{ circularDocId: chained, targetDocId: newest, clauseNo: "4.12.3", effectiveDate: new Date("2024-10-01"), changeSummary: "Chained change" }],
    };
    const db = { collection(name: string) {
      return {
        find(filter: Record<string, unknown>) { calls.push({ collection: name, filter }); return { sort() { return this; }, async toArray() { return records[String(filter.targetDocId)] ?? []; } }; },
        async findOne(filter: Record<string, unknown>) {
          calls.push({ collection: name, filter });
          if (name === "documents") return { _id: new ObjectId(String(filter._id)), title: "Circular", docType: "circular", package: "all" };
          return { _id: new ObjectId(), docId: String(filter.docId), title: "Circular", clauseNo: "4.12.3", page: 2, pageEnd: 2, text: "98 percent compaction", bbox: [] };
        },
      };
    } } as unknown as Db;
    const resolved = await resolveAmendments(db, [{ _id: "original-chunk", docId: originalId, title: "Spec", clauseNo: "4.12.3", page: 13, pageEnd: 13, text: "95 percent compaction" }], user, new Date("2024-12-01"));
    expect(resolved[0]?.superseded).toBe(true);
    expect(resolved[0]?.changeSummary).toBe("Chained change");
    expect(resolved[0]?.circulars.map(item => item.docId)).toEqual([newest, chained]);
    const documentFilter = calls.find(call => call.collection === "documents")?.filter;
    expect(documentFilter?.$or).toEqual([{ package: "all" }, { package: { $in: ["Package 1"] } }]);
  });

  it("does not return restricted circular text", async () => {
    const circular = "222222222222222222222222";
    let chunkLookup = false;
    const db = { collection(name: string) { return {
      find() { return { sort() { return this; }, async toArray() { return [{ circularDocId: circular, targetDocId: "target", clauseNo: "4.12.3", effectiveDate: new Date("2024-06-01"), changeSummary: "Secret change" }]; } }; },
      async findOne(filter: Record<string, unknown>) {
        if (name === "documents") return null;
        chunkLookup = true; return { text: "restricted text" };
      },
    }; } } as unknown as Db;
    const resolved = await resolveAmendments(db, [{ _id: "orig", docId: "target", title: "Spec", clauseNo: "4.12.3", page: 1, pageEnd: 1, text: "public text" }], user, new Date("2024-12-01"));
    expect(resolved[0]?.superseded).toBe(false);
    expect(resolved[0]?.circulars).toEqual([]);
    expect(chunkLookup).toBe(false);
  });
});
