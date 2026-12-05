import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

type EvalQuestion = { question: string; user: string; expectedDoc: string | null; expectedPage: number | null; type: string };
const questions = JSON.parse(readFileSync(new URL("../../../eval/questions.json", import.meta.url), "utf8")) as EvalQuestion[];

describe("evaluation corpus", () => {
  it("covers the required evaluation categories with at least 25 questions", () => {
    expect(questions.length).toBeGreaterThanOrEqual(25);
    for (const type of ["amendment", "amendment_chain", "restricted", "no_answer", "ocr", "table", "follow_up", "variant_a"]) {
      expect(questions.some(question => question.type === type), `missing ${type} question`).toBe(true);
    }
  });

  it("has five or more exact-clause cases for Variant A", () => {
    expect(questions.filter(question => question.type === "variant_a").length).toBeGreaterThanOrEqual(5);
  });

  it("uses a document and page expectation only for answerable questions", () => {
    for (const question of questions) {
      expect(question.question.trim().length).toBeGreaterThan(0);
      expect(question.user).toContain("@demo.com");
      expect(Boolean(question.expectedDoc)).toBe(Boolean(question.expectedPage));
    }
  });
});
