import { describe, expect, it } from "vitest";
import { buildVerbatimClauseAnswer } from "@assistant/core/src/variant";

describe("Variant A: verbatim clause lookup", () => {
  it("preserves clause wording and appends only a citation marker", () => {
    const clause = "Compaction shall achieve 95 percent of modified maximum dry density.";
    expect(buildVerbatimClauseAnswer([{ text: clause, placeholder: "P1" }])).toBe(`${clause} [P1]`);
  });

  it("shows verbatim amendment passages with their own citations", () => {
    expect(buildVerbatimClauseAnswer([
      { text: "Original clause wording.", placeholder: "P1" },
      { text: "Amended clause wording.", placeholder: "P2" },
    ])).toBe("Original clause wording. [P1]\n\nAmended clause wording. [P2]");
  });
});
