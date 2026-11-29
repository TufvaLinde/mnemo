/** JSON schemas for Claude's structured outputs, and the matching TypeScript types. */

type Schema = Record<string, unknown>;

const str = { type: "string" } as const;
const strs = { type: "array", items: str } as const;
function obj(properties: Record<string, Schema>): Schema {
  return { type: "object", additionalProperties: false, required: Object.keys(properties), properties };
}
const list = (items: Schema): Schema => ({ type: "array", items });

export interface SectionAnalysis {
  summary: string;
  testworthy: boolean;
  concepts: { name: string; definition: string; importance: number }[];
  recall: { question: string; answer: string }[];
}
export const SECTION_ANALYSIS = obj({
  summary: str,
  testworthy: { type: "boolean" },
  concepts: list(obj({ name: str, definition: str, importance: { type: "number" } })),
  recall: list(obj({ question: str, answer: str })),
});

export interface RecallSet {
  items: { question: string; answer: string }[];
}
export const RECALL_SET = obj({ items: list(obj({ question: str, answer: str })) });

export interface QuizDraft {
  items: { question: string; options: string[]; answer_index: number; explanation: string; concept: string; section: number }[];
}
export const QUIZ_DRAFT = obj({
  items: list(obj({ question: str, options: strs, answer_index: { type: "integer" }, explanation: str, concept: str, section: { type: "integer" } })),
});

export interface AppliedDraft {
  kind: "apply" | "explain";
  question: string;
  key_points: string[];
  concepts: string[];
  builds_on: string[];
}
export const APPLIED_DRAFT = obj({
  kind: { type: "string", enum: ["apply", "explain"] },
  question: str,
  key_points: strs,
  concepts: strs,
  builds_on: strs,
});

export interface Evaluation {
  verdict: "correct" | "partially_correct" | "incorrect";
  score: number;
  feedback: string;
  covered_points: string[];
  missing_points: string[];
  missing_concepts: string[];
}
export const EVALUATION = obj({
  verdict: { type: "string", enum: ["correct", "partially_correct", "incorrect"] },
  score: { type: "number" },
  feedback: str,
  covered_points: strs,
  missing_points: strs,
  missing_concepts: strs,
});

export interface LookupResult {
  term: string;
  short_definition: string;
  explanation: string;
}
export const LOOKUP_RESULT = obj({ term: str, short_definition: str, explanation: str });
