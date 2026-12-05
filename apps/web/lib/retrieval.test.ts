import { describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { atlasSearchAccessFilter, packageAccessFilter, reciprocalRankFusion, requestedClause } from "@assistant/core";
import { exactClauseLookup, keywordSearch, vectorSearch } from "@assistant/core/src/retrieval";

const packageOne = { id: "eng1", role: "engineer" as const, packages: ["Package 1"] };

describe("server-side access filters", () => {
  it("limits engineers to all-package and assigned-package documents", () => {
    expect(packageAccessFilter(packageOne)).toEqual({ active: true, $or: [{ package: "all" }, { package: { $in: ["Package 1"] } }] });
  });

  it("gives head office every active package and never includes inactive chunks", () => {
    expect(packageAccessFilter({ id: "head", role: "head_office", packages: [] })).toEqual({ active: true });
  });

  it("places the access filter inside vector and Atlas Search stages", async () => {
    const aggregate = vi.fn((_pipeline: Record<string, unknown>[]) => ({ toArray: async () => [] }));
    const db = { collection: () => ({ aggregate }) } as unknown as Db;
    await vectorSearch(db, [0.1, 0.2], packageOne, 8);
    const vectorStage = aggregate.mock.calls[0]![0]![0] as { $vectorSearch: { filter: unknown } };
    expect(vectorStage.$vectorSearch.filter).toEqual(packageAccessFilter(packageOne));
    await keywordSearch(db, "paving acceptance", packageOne, 8);
    const searchStage = aggregate.mock.calls[1]![0]![0] as { $search: { compound: { filter: unknown[] } } };
    expect(searchStage.$search.compound.filter).toEqual(atlasSearchAccessFilter(packageOne));
    expect(JSON.stringify(searchStage.$search)).not.toContain("Package 2");
  });
});

describe("retrieval ranking helpers", () => {
  it("extracts exact clause numbers and boosts repeated cross-search results", () => {
    expect(requestedClause("What does clause 13.3 require?" )).toBe("13.3");
    const merged = reciprocalRankFusion([[{ _id: "shared", text: "a" }, { _id: "first", text: "b" }], [{ _id: "shared", text: "a" }, { _id: "second", text: "c" }]]);
    expect(merged[0]?._id).toBe("shared");
  });

  it("puts an exact clause from the requested source ahead of semantic ranking", async () => {
    const rows = [
      { _id: "contract-clause", docId: "contract-id", page: 1, pageEnd: 1, clauseNo: "4.12.3", title: "North-South Highway Contract Conditions" },
      { _id: "spec-clause", docId: "spec-id", page: 1, pageEnd: 1, clauseNo: "4.12.3", title: "Technical Specification for Road Works" },
    ];
    const aggregate = vi.fn((_pipeline: Record<string, unknown>[]) => ({ toArray: async () => rows }));
    const db = { collection: () => ({ aggregate }) } as unknown as Db;
    const result = await exactClauseLookup(db, "4.12.3", packageOne, 5, "Quote clause 4.12.3 from the technical specification");
    expect(result[0]?._id).toBe("spec-clause");
    expect((aggregate.mock.calls[0]![0]![0] as { $match: Record<string, unknown> }).$match).toEqual({ ...packageAccessFilter(packageOne), clauseNo: "4.12.3" });
  });
});
