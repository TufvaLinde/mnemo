/** Messages between the in-page script (content.ts), the background script and the panel. */

import type { Evaluation } from "./schemas";
import type { LlmErrorKind } from "./llm";

export interface SectionIn {
  heading: string;
  level: number;
  content: string;
  position: number;
}

export interface Article {
  url: string;
  title: string;
  sections: SectionIn[];
}

export interface RecallOut {
  position: number;
  heading: string;
  questions: string[];
}

/** A recall or quiz block on the page, as the panel lists it. `key` is "r:<section>" or "q:<quiz block>". */
export interface PanelItem {
  key: string;
  kind: "recall" | "quiz";
  scope?: "chapter" | "page";
  heading: string;
  positions: number[];
}

export interface QuizItemOut {
  id: string;
  question: string;
  options: string[];
  concept: string | null;
  section: string | null;
}

export interface QuizOut {
  id: string;
  scope: "chapter" | "page";
  items: QuizItemOut[];
}

export interface QuizResultOut {
  correct: boolean;
  answer_index: number;
  explanation: string;
}

export interface AppliedQuestion {
  id: string;
  kind: "apply" | "explain";
  question: string;
  buildsOn: { name: string; firstSeenIn: string | null }[];
}

export type EvaluationOut = Evaluation;

export interface LookupOut {
  term: string;
  short_definition: string;
  explanation: string;
}

export interface LookupRef {
  selected: string;
  term: string;
  explanation: string;
}

/** Fire-and-forget events from the page. */
export type ContentEvent =
  | { type: "mnemo:article"; article: Article; auto: boolean }
  | { type: "mnemo:progress"; progress: number; completed: number[] }
  | { type: "mnemo:items"; items: PanelItem[] }
  | { type: "mnemo:section_complete"; position: number }
  | { type: "mnemo:stopped" };

/** Requests from the page; each resolves to a Reply. */
export type ContentRequest =
  | { type: "mnemo:hello"; url: string }
  | { type: "mnemo:recall"; position: number }
  | { type: "mnemo:recalled"; position: number }
  | { type: "mnemo:quiz"; scope: "chapter" | "page"; positions: number[]; count: number }
  | { type: "mnemo:quiz_answer"; quizId: string; itemId: string; choice: number }
  | { type: "mnemo:applied"; positions: number[] }
  | { type: "mnemo:applied_answer"; id: string; answer: string }
  | { type: "mnemo:applied_skip"; id: string }
  | { type: "mnemo:lookup"; term: string; context: string }
  | { type: "mnemo:open_settings" };

export type Reply<T> = { ok: true; data: T } | { ok: false; error: string; kind?: LlmErrorKind };

export interface Hello {
  /** Start automatically on this page if it looks like an article. */
  auto: boolean;
}

/** Background → page: what mnemo knows about this page so far. */
export interface PageMeta {
  type: "mnemo:meta";
  sections: { position: number; testworthy: boolean | null; recalled: boolean }[];
  lookups: LookupRef[];
  error: { message: string; kind?: LlmErrorKind } | null;
}

/** Background → page commands. */
export type PageCommand =
  | PageMeta
  | { type: "mnemo:start" }
  | { type: "mnemo:stop" }
  | { type: "mnemo:scroll_to"; key: string }
  | { type: "mnemo:ping" };
