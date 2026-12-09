/**
 * mnemo's reading logic: section analysis, recall questions and lookups. Runs in the background, and keeps everything
 * in memory for the open tab only. Nothing here is written to storage.
 */

import { LlmError, structured } from "./llm";
import { ANALYSIS_SYSTEM, LOOKUP_SYSTEM, RECALL_SYSTEM } from "./prompts";
import { LOOKUP_RESULT, RECALL_SET, SECTION_ANALYSIS, type LookupResult, type RecallSet, type SectionAnalysis } from "./schemas";
import type { Article, RecallOut } from "./contract";

const MIN_ANALYSIS_CHARS = 200;
/** How many of a page's concepts the panel shows as its central terms. */
export const CENTRAL_TERMS = 10;

export interface SectionState {
  analysis: SectionAnalysis | null;
  /** Recall questions, once written. */
  recall: string[] | null;
  /** You opened this section's recall questions. */
  recalled: boolean;
}

export interface LookedUp {
  selected: string;
  term: string;
  definition: string;
  explanation: string;
}

/** What mnemo knows about one open article. Dropped when the tab closes or mnemo stops. */
export interface Session {
  article: Article;
  sections: SectionState[];
  lookups: LookedUp[];
  inflight: Map<number, Promise<void>>;
}

export function newSession(article: Article): Session {
  return {
    article,
    sections: article.sections.map(() => ({ analysis: null, recall: null, recalled: false })),
    lookups: [],
    inflight: new Map(),
  };
}

/** The page's concepts found so far, once each, so the model reuses their names instead of inventing near-repeats. */
function conceptNames(session: Session): string[] {
  return [...new Set(session.sections.flatMap((s) => (s.analysis?.concepts ?? []).map((c) => c.name)))].slice(0, 60);
}

async function analyzeSection(session: Session, position: number): Promise<void> {
  const { article } = session;
  const s = article.sections[position];
  let analysis: SectionAnalysis;
  if (s.content.length < MIN_ANALYSIS_CHARS) {
    analysis = { summary: "", testworthy: false, concepts: [], recall: [] };
  } else {
    // Only names this section itself uses, so a concept from elsewhere on the page can't be pinned onto it.
    const text = s.content.toLowerCase();
    const known = conceptNames(session).filter((n) => text.includes(n.toLowerCase()));
    const prompt =
      `Article: ${article.title}\nSection ${position + 1}: ${s.heading}\n\n<section>\n${s.content}\n</section>\n\n` +
      `Concepts already found on this page: ${known.length ? known.join(", ") : "(none yet)"}`;
    analysis = await structured<SectionAnalysis>("analysis", ANALYSIS_SYSTEM, prompt, SECTION_ANALYSIS);
    analysis.concepts = analysis.concepts.slice(0, 4);
    analysis.recall = analysis.recall.filter((r) => r.question.trim()).slice(0, 4);
  }
  const state = session.sections[position];
  state.analysis = analysis;
  if (analysis.recall.length && !state.recall) state.recall = analysis.recall.map((r) => r.question);
}

/** Analyse one section once (concurrent callers share the same call). */
export function analyzeOnce(session: Session, position: number): Promise<void> {
  if (session.sections[position]?.analysis) return Promise.resolve();
  let p = session.inflight.get(position);
  if (!p) {
    p = analyzeSection(session, position).finally(() => session.inflight.delete(position));
    session.inflight.set(position, p);
  }
  return p;
}

export async function recall(session: Session, position: number): Promise<RecallOut> {
  const s = session.article.sections[position];
  await analyzeOnce(session, position);
  const state = session.sections[position];
  if (state.recall?.length) return { position, heading: s.heading, questions: state.recall };
  const prompt = `Article: ${session.article.title}\nSection: ${s.heading}\n\n<section>\n${s.content}\n</section>`;
  const set = await structured<RecallSet>("recall", RECALL_SYSTEM, prompt, RECALL_SET);
  const questions = set.items.map((i) => i.question.trim()).filter(Boolean).slice(0, 4);
  if (!questions.length) throw new LlmError("other", "No recall questions came back. Try again.");
  state.recall = questions;
  return { position, heading: s.heading, questions };
}

export function markRecalled(session: Session, position: number) {
  const state = session.sections[position];
  if (state) state.recalled = true;
}

export async function lookup(session: Session, selected: string, context: string): Promise<LookupResult> {
  const known = conceptNames(session);
  const prompt =
    `Article: ${session.article.title}\n\nSelected text: ${selected}\n\n<context>\n${context}\n</context>\n\n` +
    `Concepts on this page (reuse a name if it is the same idea): ${known.length ? known.join(", ") : "(none yet)"}`;
  const r = await structured<LookupResult>("lookup", LOOKUP_SYSTEM, prompt, LOOKUP_RESULT);
  const term = r.term.trim() || selected.trim();
  const entry: LookedUp = { selected: selected.trim(), term, definition: r.short_definition, explanation: r.explanation };
  const same = session.lookups.findIndex((l) => sameWord(l.term, term) || l.selected.toLowerCase() === entry.selected.toLowerCase());
  if (same >= 0) session.lookups[same] = entry;
  else session.lookups.push(entry);
  return { ...r, term };
}

/** Same word in another casing, punctuation or plural. */
export function sameWord(a: string, b: string): boolean {
  const k = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, "").replace(/s$/, "");
  return k(a) === k(b);
}

/** The page's most central concepts by the importance the analysis gave them, each once, in order of importance. */
export function centralTerms(session: Session): { name: string; definition: string }[] {
  const found: { name: string; definition: string; importance: number; order: number }[] = [];
  let order = 0;
  for (const s of session.sections) {
    for (const c of s.analysis?.concepts ?? []) {
      order++;
      const prev = found.find((f) => sameWord(f.name, c.name));
      if (!prev) found.push({ name: c.name, definition: c.definition, importance: c.importance, order });
      else if (c.importance > prev.importance) Object.assign(prev, { importance: c.importance, definition: c.definition || prev.definition });
    }
  }
  return found
    .sort((a, b) => b.importance - a.importance || a.order - b.order)
    .slice(0, CENTRAL_TERMS)
    .map(({ name, definition }) => ({ name, definition }));
}
