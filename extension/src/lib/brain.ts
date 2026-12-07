/** mnemo's reading logic: analysis, recall prompts, quizzes, the applied question and lookups. Runs in the background. */

import { LlmError, structured } from "./llm";
import { captureApplied, captureLookup, captureQuiz, captureRecall } from "./stick";
import {
  ANALYSIS_SYSTEM, APPLIED_SYSTEM, EVALUATOR_SYSTEM, LOOKUP_SYSTEM, QUIZ_SYSTEM, RECALL_SYSTEM,
} from "./prompts";
import {
  APPLIED_DRAFT, EVALUATION, LOOKUP_RESULT, QUIZ_DRAFT, RECALL_SET, SECTION_ANALYSIS,
  type AppliedDraft, type Evaluation, type LookupResult, type QuizDraft, type RecallSet, type SectionAnalysis,
} from "./schemas";
import {
  ensureConcept, findConcept, getConcepts, getPage, hashText, newId, observe, putPage, updateConcepts, updatePage,
  type AppliedRecord, type PageRecord, type QuizItemRecord,
} from "./store";
import type { AppliedQuestion, Article, EvaluationOut, QuizOut, QuizResultOut, RecallOut } from "./contract";

const MIN_ANALYSIS_CHARS = 200;
const CONTEXT_CHARS = 30_000;
const QUIZ_OBSERVATION = { right: 0.8, wrong: 0.25 };

function sectionsText(article: Article, positions: number[]): string {
  const chosen = article.sections.filter((s) => positions.includes(s.position));
  const per = Math.max(800, Math.floor(CONTEXT_CHARS / Math.max(1, chosen.length)));
  return chosen
    .map((s) => `### ${s.position + 1}. ${s.heading}\n${s.content.length > per ? s.content.slice(0, per) + " …" : s.content}`)
    .join("\n\n");
}

const pageHash = (article: Article) => hashText(article.sections.map((s) => `${s.heading}\n${s.content}`).join("\n\n"));

/**
 * Create the stored record for a page, or reuse it when you come back to it. Work on a section is kept only while its
 * text is the same: after an edit, that section is analysed again.
 */
export async function ensurePage(article: Article): Promise<PageRecord> {
  const existing = await getPage(article.url);
  const sections = article.sections.map((s) => {
    const hash = hashText(s.content);
    // Older records have no hash: the heading and length are the best evidence that the text is unchanged.
    const old = existing?.sections.find((o) => o.heading === s.heading && (o.hash ? o.hash === hash : o.chars === s.content.length));
    return {
      ...(old ?? { analysis: null, analysisError: null, recall: null, recalled: false, read: false }),
      position: s.position, heading: s.heading, level: s.level, chars: s.content.length, hash,
    };
  });
  const page: PageRecord = {
    url: article.url,
    title: article.title,
    createdAt: existing?.createdAt ?? Date.now(),
    updatedAt: Date.now(),
    progress: existing?.progress ?? 0,
    sections,
    quizzes: existing?.quizzes ?? [],
    applied: existing?.applied ?? [],
    lookups: existing?.lookups ?? [],
  };
  await putPage(page);
  return page;
}

async function analyzeSection(article: Article, position: number): Promise<void> {
  const s = article.sections[position];
  let analysis: SectionAnalysis;
  if (s.content.length < MIN_ANALYSIS_CHARS) {
    analysis = { summary: "", testworthy: false, concepts: [], recall: [] };
  } else {
    // Only names this section itself uses, so a concept from other reading can't be pinned onto this page.
    const text = s.content.toLowerCase();
    const known = Object.values(await getConcepts()).map((c) => c.name).filter((n) => text.includes(n.toLowerCase())).slice(0, 80);
    const prompt =
      `Article: ${article.title}\nSection ${position + 1}: ${s.heading}\n\n<section>\n${s.content}\n</section>\n\n` +
      `Learner's known concepts: ${known.length ? known.join(", ") : "(none yet)"}`;
    analysis = await structured<SectionAnalysis>("analysis", ANALYSIS_SYSTEM, prompt, SECTION_ANALYSIS);
    analysis.concepts = analysis.concepts.slice(0, 4);
    analysis.recall = analysis.recall.filter((r) => r.question.trim()).slice(0, 4);
  }
  await updateConcepts((all) => {
    for (const c of analysis.concepts) ensureConcept(all, c.name, c.definition, { url: article.url, title: article.title, section: s.heading });
  });
  await updatePage(article.url, (p) => {
    p.sections[position].analysis = analysis;
    p.sections[position].analysisError = null;
    if (analysis.recall.length) p.sections[position].recall = analysis.recall;
  });
}

const inflight = new Map<string, Promise<void>>();

/** Analyse one section once (concurrent callers share the same call). */
export function analyzeOnce(article: Article, position: number): Promise<void> {
  const key = `${article.url}#${position}:${hashText(article.sections[position]?.content ?? "")}`;
  let p = inflight.get(key);
  if (!p) {
    p = (async () => {
      const page = await getPage(article.url);
      if (page?.sections[position]?.analysis) return;
      try {
        await analyzeSection(article, position);
      } catch (e) {
        const err = e instanceof LlmError ? e : new LlmError("other", String(e));
        await updatePage(article.url, (pg) => (pg.sections[position].analysisError = err.message));
        throw err;
      }
    })().finally(() => inflight.delete(key));
    inflight.set(key, p);
  }
  return p;
}

export async function recall(article: Article, position: number): Promise<RecallOut> {
  const s = article.sections[position];
  await analyzeOnce(article, position);
  const record = (await getPage(article.url))?.sections[position];
  const cached = record?.recall;
  if (cached?.length) return { position, heading: s.heading, questions: cached.map((i) => i.question), saved: record?.savedRecall ?? [] };
  const prompt = `Article: ${article.title}\nSection: ${s.heading}\n\n<section>\n${s.content}\n</section>`;
  const set = await structured<RecallSet>("recall", RECALL_SYSTEM, prompt, RECALL_SET);
  const items = set.items.filter((i) => i.question.trim()).slice(0, 4);
  if (!items.length) throw new LlmError("other", "No recall questions came back. Try again.");
  await updatePage(article.url, (p) => (p.sections[position].recall = items));
  return { position, heading: s.heading, questions: items.map((i) => i.question), saved: [] };
}

/** Keep the recall questions you picked, and send the new ones to Stick. */
export async function saveRecall(url: string, position: number, saved: number[]): Promise<void> {
  await updatePage(url, (p) => {
    const s = p.sections[position];
    if (!s?.recall) return;
    s.savedRecall = [...new Set(saved)].filter((i) => i >= 0 && i < s.recall!.length).sort((a, b) => a - b);
  });
  void captureRecall(url, position).catch(() => undefined);
}

export async function markRecalled(url: string, position: number): Promise<void> {
  await updatePage(url, (p) => {
    p.sections[position].recalled = true;
    p.sections[position].read = true;
  });
}

export async function quiz(article: Article, scope: "chapter" | "page", positions: number[], count: number): Promise<QuizOut> {
  const page = await getPage(article.url);
  const all = await getConcepts();
  const conceptLines = (page?.sections ?? [])
    .filter((s) => positions.includes(s.position))
    .flatMap((s) => (s.analysis?.concepts ?? []).map((c) => `- ${c.name} (section ${s.position + 1}): ${c.definition}`));
  // Only what belongs to the text on the page now: not terms or questions from an earlier version of it.
  const textHash = pageHash(article);
  const text = article.sections.map((s) => s.content).join("\n").toLowerCase();
  const lookedUp = (page?.lookups ?? []).filter((l) => text.includes(l.selected.toLowerCase())).map((l) => all[l.conceptId]).filter(Boolean);
  const asked = (page?.quizzes ?? []).filter((q) => q.textHash === textHash).flatMap((q) => q.items.map((i) => i.question));
  const prompt =
    `Article: ${article.title}\nScope: ${scope === "page" ? "the whole page" : "one chapter"}\nNumber of questions: ${count}\n\n` +
    `## Sections\n${sectionsText(article, positions)}\n\n## Concepts\n${conceptLines.join("\n") || "(none extracted)"}\n\n` +
    `## Terms the reader looked up while reading\n${lookedUp.map((c) => `- ${c.name}: ${c.lookups.at(-1)?.explanation.slice(0, 200) ?? c.description}`).join("\n") || "(none)"}\n\n` +
    `## Questions already asked (never repeat these)\n${asked.map((q) => `- ${q}`).join("\n") || "(none)"}`;
  const draft = await structured<QuizDraft>("quiz", QUIZ_SYSTEM, prompt, QUIZ_DRAFT);
  const seen = new Set(asked.map((q) => q.toLowerCase()));
  const items: QuizItemRecord[] = [];
  for (const d of draft.items) {
    const options = d.options.map((o) => o.trim()).filter(Boolean);
    if (!d.question.trim() || options.length < 2 || d.answer_index < 0 || d.answer_index >= options.length) continue;
    if (seen.has(d.question.trim().toLowerCase())) continue;
    seen.add(d.question.trim().toLowerCase());
    const section = d.section - 1;
    items.push({
      id: newId(), question: d.question.trim(), options, answerIndex: d.answer_index, explanation: d.explanation,
      concept: d.concept || null, section: positions.includes(section) ? section : null, choice: null,
    });
    if (items.length >= count) break;
  }
  if (!items.length) throw new LlmError("other", "The quiz came back empty. Try again.");
  const id = newId();
  await updatePage(article.url, (p) => p.quizzes.push({ id, scope, positions, createdAt: Date.now(), items, textHash }));
  return {
    id, scope,
    items: items.map((i) => ({
      id: i.id, question: i.question, options: i.options, concept: i.concept,
      section: i.section !== null ? article.sections[i.section]?.heading ?? null : null,
    })),
  };
}

export async function answerQuiz(url: string, quizId: string, itemId: string, choice: number): Promise<QuizResultOut> {
  let item: QuizItemRecord | undefined;
  await updatePage(url, (p) => {
    item = p.quizzes.find((q) => q.id === quizId)?.items.find((i) => i.id === itemId);
    if (item && item.choice === null) item.choice = choice;
  });
  if (!item) throw new LlmError("other", "That quiz question was not found.");
  const correct = item.choice === item.answerIndex;
  if (item.concept) {
    const it = item;
    await updateConcepts((all) => {
      const c = findConcept(all, it.concept!);
      if (c) observe(c, correct ? QUIZ_OBSERVATION.right : QUIZ_OBSERVATION.wrong, correct ? [] : [it.explanation]);
    });
  }
  void captureQuiz(url, quizId).catch(() => undefined); // only sends once every question is answered
  return { correct, answer_index: item.answerIndex, explanation: item.explanation };
}

export async function applied(article: Article, positions: number[]): Promise<AppliedQuestion> {
  const page = await getPage(article.url);
  const textHash = pageHash(article);
  const here = new Set((page?.sections ?? []).flatMap((s) => (s.analysis?.concepts ?? []).map((c) => c.name)));
  const asked = (page?.applied ?? []).filter((a) => a.textHash === textHash).map((a) => a.question);
  // Deliberately nothing from other pages: an old draft read earlier would otherwise come back as a question here.
  const prompt =
    `Article: ${article.title}\n\n## Sections\n${sectionsText(article, positions)}\n\n` +
    `## Concepts in these sections\n${[...here].join(", ") || "(none extracted)"}\n\n` +
    `## Questions already asked (never repeat these)\n${asked.map((q) => `- ${q}`).join("\n") || "(none)"}`;
  const d = await structured<AppliedDraft>("applied", APPLIED_SYSTEM, prompt, APPLIED_DRAFT);
  const rec: AppliedRecord = {
    id: newId(), kind: d.kind, question: d.question.trim(), keyPoints: d.key_points, concepts: d.concepts,
    positions, status: "open", answer: null, score: null, createdAt: Date.now(), textHash,
  };
  await updatePage(article.url, (p) => p.applied.push(rec));
  return { id: rec.id, kind: rec.kind, question: rec.question };
}

export async function evaluateApplied(article: Article, id: string, answer: string): Promise<EvaluationOut> {
  const rec = (await getPage(article.url))?.applied.find((a) => a.id === id);
  if (!rec) throw new LlmError("other", "That question was not found.");
  const prompt =
    `## Question (${rec.kind})\n${rec.question}\n\n## Key points\n${rec.keyPoints.map((k) => `- ${k}`).join("\n")}\n\n` +
    `## Source\n${sectionsText(article, rec.positions)}\n\n## Learner's answer\n<answer>\n${answer}\n</answer>`;
  const ev = await structured<Evaluation>("evaluate", EVALUATOR_SYSTEM, prompt, EVALUATION);
  const score = Math.min(1, Math.max(0, ev.score));
  await updatePage(article.url, (p) => {
    const r = p.applied.find((a) => a.id === id);
    if (r) Object.assign(r, { status: "answered", answer, score });
  });
  await updateConcepts((all) => {
    for (const name of rec.concepts) {
      const c = findConcept(all, name);
      if (c) observe(c, score, ev.missing_points);
    }
    for (const name of ev.missing_concepts) {
      const c = findConcept(all, name);
      if (c && !rec.concepts.includes(c.name)) observe(c, 0.2, ev.missing_points.slice(0, 3));
    }
  });
  void captureApplied(article.url, id).catch(() => undefined);
  return { ...ev, score };
}

export async function skipApplied(url: string, id: string): Promise<void> {
  await updatePage(url, (p) => {
    const r = p.applied.find((a) => a.id === id);
    if (r && r.status === "open") r.status = "skipped";
  });
}

export async function lookup(article: Article, selected: string, context: string): Promise<LookupResult> {
  const known = Object.values(await getConcepts()).map((c) => c.name).slice(0, 80);
  const prompt =
    `Article: ${article.title}\n\nSelected text: ${selected}\n\n<context>\n${context}\n</context>\n\n` +
    `Learner's known concepts (reuse a name if it is the same idea): ${known.length ? known.join(", ") : "(none yet)"}`;
  const r = await structured<LookupResult>("lookup", LOOKUP_SYSTEM, prompt, LOOKUP_RESULT);
  const term = r.term.trim() || selected.trim();
  const conceptId = await updateConcepts((all) => {
    const c = ensureConcept(all, term, r.short_definition, { url: article.url, title: article.title, section: null });
    c.lookups = [...c.lookups, { selected: selected.trim(), explanation: r.explanation, url: article.url, title: article.title, at: Date.now() }].slice(-5);
    return c.id;
  });
  await updatePage(article.url, (p) => {
    if (!p.lookups.some((l) => l.selected.toLowerCase() === selected.trim().toLowerCase())) p.lookups.push({ conceptId, selected: selected.trim() });
  });
  void captureLookup(article.url, conceptId).catch(() => undefined);
  return { ...r, term };
}
