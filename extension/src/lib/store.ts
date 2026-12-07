/**
 * Everything mnemo remembers lives here, in the browser (browser.storage.local). Article text itself is never stored:
 * only headings, what mnemo derived from them, and what you did.
 */

import { DEFAULT_ACCENT } from "./accent";
import type { RecallSet, SectionAnalysis } from "./schemas";

export interface Settings {
  mode: "trial" | "own";
  /** Provider for a reader-owned API key. Older installs default to Anthropic. */
  apiProvider: "anthropic" | "runware";
  apiKey: string | null;
  /** Random id for this install; the trial service counts usage against it. */
  installId: string;
  autoStart: boolean;
  disabledSites: string[];
  /** Private Stick MCP link (optional). Quizzes you finish are sent there for spaced repetition. */
  stickUrl: string | null;
  /** Accent colour for everything mnemo draws (hex). */
  accent: string;
  /** Blur a section's text while mnemo asks you about it, so you recall instead of rereading. */
  blurWhileAsked: boolean;
}

export interface SectionRecord {
  position: number;
  heading: string;
  level: number;
  chars: number;
  /** hashText of the section's text. Missing on records made by 0.1.4 and earlier. */
  hash?: string;
  analysis: SectionAnalysis | null;
  analysisError: string | null;
  recall: RecallSet["items"] | null;
  /** Indexes into `recall` you chose to keep (mnemo's memory). */
  savedRecall?: number[];
  /** Saved indexes already queued for Stick, so each goes once. */
  sentRecall?: number[];
  recalled: boolean;
  read: boolean;
}

export interface QuizItemRecord {
  id: string;
  question: string;
  options: string[];
  answerIndex: number;
  explanation: string;
  concept: string | null;
  section: number | null;
  choice: number | null;
}

export interface QuizRecord {
  id: string;
  scope: "chapter" | "page";
  positions: number[];
  createdAt: number;
  items: QuizItemRecord[];
  /** hashText of the page text the quiz was written from. */
  textHash?: string;
}

export interface AppliedRecord {
  id: string;
  kind: "apply" | "explain";
  question: string;
  keyPoints: string[];
  concepts: string[];
  positions: number[];
  status: "open" | "answered" | "skipped";
  answer: string | null;
  score: number | null;
  createdAt: number;
  textHash?: string;
}

export interface PageRecord {
  url: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  progress: number;
  sections: SectionRecord[];
  quizzes: QuizRecord[];
  applied: AppliedRecord[];
  /** Concept ids looked up on this page, with the exact selection. */
  lookups: { conceptId: string; selected: string }[];
}

export interface ConceptRecord {
  id: string;
  name: string;
  description: string;
  firstSeen: { url: string; title: string; section: string | null } | null;
  pages: string[];
  lookups: { selected: string; explanation: string; url: string; title: string; at: number }[];
  mastery: number | null;
  attempts: number;
  missingPoints: string[];
  lastChecked: number | null;
  createdAt: number;
}

const DEFAULT_SETTINGS: Omit<Settings, "installId"> = { mode: "trial", apiProvider: "anthropic", apiKey: null, autoStart: true, disabledSites: [], stickUrl: null, accent: DEFAULT_ACCENT, blurWhileAsked: true };

export const pageKey = (url: string) => `page:${normalizeUrl(url)}`;

/** Same article = same URL without the #fragment and common tracking parameters. */
export function normalizeUrl(url: string): string {
  try {
    const u = new URL(url);
    u.hash = "";
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|fbclid|gclid|mc_|ref$|source$)/.test(k)) u.searchParams.delete(k);
    return u.toString();
  } catch {
    return url;
  }
}

export function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 120) || "concept";
}

/** Short fingerprint of some text (djb2): tells whether a page still says what it said when mnemo worked on it. */
export function hashText(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

export const newId = () => crypto.randomUUID().replace(/-/g, "").slice(0, 16);

// Serialise read-modify-write updates so concurrent analyses don't overwrite each other.
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const next = queue.then(fn, fn);
  queue = next.catch(() => undefined);
  return next;
}

async function get<T>(key: string): Promise<T | undefined> {
  return (await browser.storage.local.get(key))[key] as T | undefined;
}

export async function getSettings(): Promise<Settings> {
  const s = await get<Partial<Settings>>("settings");
  if (s?.installId) return { ...DEFAULT_SETTINGS, ...s } as Settings;
  return serial(async () => {
    const again = await get<Partial<Settings>>("settings");
    if (again?.installId) return { ...DEFAULT_SETTINGS, ...again } as Settings;
    const fresh: Settings = { ...DEFAULT_SETTINGS, ...again, installId: `mi_${crypto.randomUUID()}` };
    await browser.storage.local.set({ settings: fresh });
    return fresh;
  });
}

export function updateSettings(patch: Partial<Settings>): Promise<Settings> {
  return serial(async () => {
    // Read directly: getSettings() may itself queue a write, which would wait on this one forever.
    const current = await get<Partial<Settings>>("settings");
    const next = { ...DEFAULT_SETTINGS, ...current, installId: current?.installId ?? `mi_${crypto.randomUUID()}`, ...patch } as Settings;
    await browser.storage.local.set({ settings: next });
    return next;
  });
}

export async function getPage(url: string): Promise<PageRecord | undefined> {
  return get<PageRecord>(pageKey(url));
}

export function updatePage(url: string, fn: (p: PageRecord) => void): Promise<PageRecord | undefined> {
  return serial(async () => {
    const page = await getPage(url);
    if (!page) return undefined;
    fn(page);
    page.updatedAt = Date.now();
    await browser.storage.local.set({ [pageKey(url)]: page });
    return page;
  });
}

export function putPage(page: PageRecord): Promise<void> {
  return serial(() => browser.storage.local.set({ [pageKey(page.url)]: page }));
}

export async function getConcepts(): Promise<Record<string, ConceptRecord>> {
  return (await get<Record<string, ConceptRecord>>("concepts")) ?? {};
}

export function updateConcepts<T>(fn: (all: Record<string, ConceptRecord>) => T): Promise<T> {
  return serial(async () => {
    const all = await getConcepts();
    const out = fn(all);
    await browser.storage.local.set({ concepts: all });
    return out;
  });
}

/** Find a concept by name: exact slug first, then a containing match ("virtual nodes" ~ "virtual-node"). */
export function findConcept(all: Record<string, ConceptRecord>, name: string): ConceptRecord | undefined {
  const slug = slugify(name);
  if (all[slug]) return all[slug];
  return Object.values(all).find((c) => c.id.includes(slug) || slug.includes(c.id));
}

export function ensureConcept(
  all: Record<string, ConceptRecord>,
  name: string,
  description: string,
  firstSeen: ConceptRecord["firstSeen"],
): ConceptRecord {
  const existing = findConcept(all, name);
  if (existing) {
    if (!existing.description && description) existing.description = description;
    if (firstSeen && !existing.pages.includes(firstSeen.url)) existing.pages.push(firstSeen.url);
    return existing;
  }
  const c: ConceptRecord = {
    id: slugify(name), name: name.trim(), description, firstSeen, pages: firstSeen ? [firstSeen.url] : [],
    lookups: [], mastery: null, attempts: 0, missingPoints: [], lastChecked: null, createdAt: Date.now(),
  };
  all[c.id] = c;
  return c;
}

/** Transparent mastery update: move toward the observation, by less as evidence accumulates. */
export function observe(c: ConceptRecord, observation: number, missing: string[] = []) {
  const alpha = c.attempts === 0 ? 1 : Math.max(0.25, 0.6 / Math.sqrt(c.attempts + 1));
  const before = c.mastery ?? observation;
  c.mastery = Math.round(Math.min(1, Math.max(0, before + alpha * (observation - before))) * 1000) / 1000;
  c.attempts += 1;
  c.lastChecked = Date.now();
  if (missing.length) c.missingPoints = missing.slice(0, 6);
}

export function conceptStatus(c: ConceptRecord): "new" | "learning" | "solid" | "gap" {
  if (c.mastery === null || !c.attempts) return "new";
  return c.mastery < 0.45 ? "gap" : c.mastery < 0.75 ? "learning" : "solid";
}
