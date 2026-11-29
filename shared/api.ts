export type Frequency = "off" | "light" | "balanced" | "eager";
export type Difficulty = "gentle" | "adaptive" | "challenging";

export interface User {
  id: string;
  display_name: string | null;
  learning_goals: string[];
  preferences: {
    intervention_frequency?: Frequency;
    difficulty?: Difficulty;
    question_formats?: string[];
    telegram_nudges?: boolean;
  };
  telegram_linked: boolean;
  created_at: string;
}

export interface SectionIn {
  heading: string;
  level: number;
  content: string;
  position: number;
}

export interface Section {
  id: string;
  heading: string;
  level: number;
  position: number;
  status: "unread" | "read";
  analysis_status: "pending" | "done" | "failed";
  summary: string | null;
  difficulty: string | null;
  testworthy: boolean | null;
  concepts: string[];
  char_count: number;
  recalled: boolean;
}

export interface ConceptRef {
  id: string;
  name: string;
}

export interface ExternalProvenance {
  ref: string;
  title: string;
  excerpt: string;
  provider: "nexla" | "mock";
  live: boolean;
  source_ref: string;
  source_name: string;
  nexset_id: number | null;
  data_source_name: string | null;
  url: string | null;
  retrieved_at: string;
}

export interface Provenance {
  article: { url: string; title: string; section: string; section_id: string } | null;
  external: ExternalProvenance[];
  prior_concepts: { name: string; first_seen_in: string | null }[];
  knowledge_provider: { provider: string; live: boolean };
}

export interface Attempt {
  id: string;
  answer: string;
  score: number;
  verdict: string | null;
  created_at: string;
}

export interface Question {
  id: string;
  kind: "recall" | "explain" | "apply" | "revisit" | "follow_up" | "quiz";
  text: string;
  status: "open" | "answered" | "dismissed";
  rationale: string;
  parent_question_id: string | null;
  section_id: string | null;
  concepts: ConceptRef[];
  provenance: Provenance;
  attempts: Attempt[];
  created_at: string;
}

export interface TraceStep {
  kind: string;
  label: string;
  detail: Record<string, unknown>;
}

export interface Intervention {
  action: "continue" | "recall" | "explain" | "apply" | "revisit";
  rationale: string;
  question: Question | null;
  trace: TraceStep[];
}

export interface Criterion {
  criterion: "correctness" | "completeness" | "relationships" | "application";
  score: number;
  evidence: string;
}

export interface MasteryUpdate {
  concept_id: string;
  concept: string;
  before: number;
  after: number;
  confidence: number;
  next_review_at: string;
}

export interface EvaluationResult {
  attempt_id: string;
  score: number;
  verdict: "correct" | "partially_correct" | "incorrect";
  criteria: Criterion[];
  covered_points: string[];
  missing_points: string[];
  missing_concepts: string[];
  misconceptions: string[];
  feedback: string;
  follow_up: Question | null;
  mastery_updates: MasteryUpdate[];
}

export interface AgentEvent {
  kind: string;
  summary: string;
  data: Record<string, unknown>;
  created_at: string;
}

export interface Session {
  id: string;
  user_id: string;
  source_url: string;
  source_title: string;
  status: string;
  current_position: number;
  progress: number;
  created_at: string;
  resumed: boolean;
  sections: Section[];
  questions: Question[];
  events: AgentEvent[];
  lookups: LookupRef[];
}

export interface LookupRef {
  concept_id: string;
  term: string;
  selected: string;
  explanation: string;
}

export interface ConceptKnowledge {
  id: string;
  name: string;
  description: string;
  first_seen_in: string | null;
  source_url: string | null;
  mastery: number | null;
  confidence: number | null;
  attempts: number;
  misconceptions: string[];
  missing_points: string[];
  last_reviewed: string | null;
  next_review_at: string | null;
  status: "new" | "learning" | "solid" | "gap";
  looked_up: boolean;
  explanation: string | null;
}

export interface Knowledge {
  user_id: string;
  summary: { concepts: number; assessed: number; solid: number; gaps: number; average_mastery: number | null };
  concepts: ConceptKnowledge[];
  relations: { from_concept: string; to_concept: string; relation: string; evidence: string }[];
  due_reviews: ConceptRef[];
}

export interface KnowledgeStatus {
  provider: "nexla" | "mock" | "disabled";
  live: boolean;
  configured: boolean;
  ok: boolean;
  message: string;
  sources: { ref: string; name: string; description: string; provider: string; live: boolean }[];
}

export interface Health {
  ok: boolean;
  llm: { provider: string; model: string };
  knowledge: { provider: string; live: boolean };
}

export interface ExtractedArticle {
  url: string;
  title: string;
  sections: SectionIn[];
}

export interface RecallSet {
  section_id: string;
  position: number;
  heading: string;
  questions: string[];
  recalled: boolean;
}

export interface QuizItem {
  id: string;
  question: string;
  options: string[];
  concept: string | null;
  section: string | null;
}

export interface Quiz {
  scope: "chapter" | "page";
  items: QuizItem[];
}

export interface QuizResult {
  correct: boolean;
  answer_index: number;
  explanation: string;
  mastery_updates: MasteryUpdate[];
}

export interface LookupResult {
  concept_id: string;
  term: string;
  short_definition: string;
  explanation: string;
  review_at: string | null;
}

/** Messages the content script sends to the background script. Requests resolve to Reply<T>. */
export type ContentEvent =
  | { type: "mnemo:progress"; position: number; progress: number; completed: number[] }
  | { type: "mnemo:section_complete"; position: number; skimmed: boolean }
  | { type: "mnemo:unload" };

export type ContentRequest =
  | { type: "mnemo:recall"; position: number }
  | { type: "mnemo:recalled"; position: number }
  | { type: "mnemo:quiz"; scope: "chapter" | "page"; positions: number[]; count: number }
  | { type: "mnemo:quiz_answer"; questionId: string; choice: number }
  | { type: "mnemo:applied"; positions: number[] }
  | { type: "mnemo:applied_answer"; questionId: string; answer: string }
  | { type: "mnemo:applied_skip"; questionId: string }
  | { type: "mnemo:lookup"; term: string; context: string };

export type Reply<T> = { ok: true; data: T } | { ok: false; error: string };

/** What the background script tells the content script once the backend has analysed the page. */
export interface PageMeta {
  type: "mnemo:meta";
  sections: { position: number; testworthy: boolean | null; recalled: boolean }[];
  lookups: LookupRef[];
}
