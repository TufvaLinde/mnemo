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

export interface LookupResult {
  term: string;
  short_definition: string;
  explanation: string;
}
export const LOOKUP_RESULT = obj({ term: str, short_definition: str, explanation: str });
