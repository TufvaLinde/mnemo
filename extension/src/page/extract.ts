import type { SectionIn } from "../lib/contract";

export interface TrackedSection {
  data: SectionIn;
  start: Element;
  end: Element;
  /** The section's text blocks (not its heading): what gets blurred while you're asked about it. */
  blocks: Element[];
  words: number;
  dwellMs: number;
  completed: boolean;
  /** From the backend analysis; null until it has been analysed. */
  testworthy: boolean | null;
  recalled: boolean;
}

export interface QuizRange {
  scope: "chapter" | "page";
  heading: string;
  positions: number[];
  count: number;
  /** The last block of the range; the quiz bar goes right after it. */
  end: Element;
}

export const BLOCKS = "p, li, pre, blockquote, figcaption, dd, td";
const HEADINGS = "h1, h2, h3, h4";
const EXCLUDE = "nav, header, footer, aside, form, script, style, noscript, [aria-hidden='true'], [role='navigation'], [role='complementary'], .comments, #comments";
const MIN_SECTION_CHARS = 40;

// Readers and apps that show an article inside a pane (Feedly first), then the usual article containers.
const ROOTS = [
  "[class*='entryBody']", "[class*='EntryBody']", "[class*='entry__content']", "[class*='ReaderView']",
  "article", "main", "[role='main']", ".post-content", ".article-body", ".entry-content", ".markdown-body", "#content",
].join(", ");

/**
 * Is this element actually shown to the reader? Rules out display:none, visibility:hidden, closed <details> and
 * screen-reader-only text. Opacity is ignored: many sites fade text in as you scroll.
 */
export function isShown(el: Element): boolean {
  if (!el.checkVisibility({ visibilityProperty: true })) return false;
  const box = el.getBoundingClientRect();
  return box.width > 1 && box.height > 1;
}

export function pickRoot(): Element {
  const candidates = [...document.querySelectorAll(ROOTS)].filter(
    (el) => !el.closest("mnemo-overlay, mnemo-quiz, mnemo-recall") && el.checkVisibility({ visibilityProperty: true }),
  );
  const scored = candidates
    .map((el) => ({ el, len: (el.textContent ?? "").length }))
    .filter((c) => c.len > 500)
    .sort((a, b) => b.len - a.len);
  return scored[0]?.el ?? document.body;
}

export function textOf(el: Element): string {
  return ((el as HTMLElement).innerText ?? el.textContent ?? "").replace(/\s+\n/g, "\n").replace(/[ \t]+/g, " ").trim();
}

export function pickTitle(root: Element): string {
  const h1 = [...root.querySelectorAll("h1"), ...document.querySelectorAll("h1")].find(isShown);
  return ((h1 && textOf(h1)) || document.title || location.href).trim();
}

function tracked(data: SectionIn, start: Element, blocks: Element[]): TrackedSection {
  return { data, start, end: blocks[blocks.length - 1], blocks, words: data.content.split(/\s+/).length, dwellMs: 0, completed: false, testworthy: null, recalled: false };
}

export function extractSections(root: Element): TrackedSection[] {
  const nodes = [...root.querySelectorAll(`${HEADINGS}, ${BLOCKS}`)].filter(
    (el) => !el.closest(EXCLUDE) && (el.matches(HEADINGS) || !el.parentElement?.closest(BLOCKS)) && isShown(el),
  );
  const sections: TrackedSection[] = [];
  let current: { heading: Element | null; level: number; blocks: Element[] } = { heading: null, level: 2, blocks: [] };
  const flush = () => {
    const content = current.blocks.map(textOf).filter(Boolean).join("\n\n");
    if (content.length < MIN_SECTION_CHARS) return;
    const heading = current.heading ? textOf(current.heading) : sections.length ? `Part ${sections.length + 1}` : "Opening";
    sections.push(
      tracked({ heading, level: current.level, content, position: sections.length }, current.heading ?? current.blocks[0], current.blocks),
    );
  };
  for (const el of nodes) {
    if (el.matches(HEADINGS)) {
      if (el.tagName === "H1" && !sections.length && !current.blocks.length) continue;
      flush();
      current = { heading: el, level: Number(el.tagName[1]), blocks: [] };
    } else {
      current.blocks.push(el);
    }
  }
  flush();

  if (sections.length <= 1 && sections[0] && sections[0].data.content.length > 3000) {
    const blocks = nodes.filter((n) => !n.matches(HEADINGS));
    const chunks: TrackedSection[] = [];
    let buf: Element[] = [];
    let len = 0;
    const push = () => {
      if (!buf.length) return;
      const content = buf.map(textOf).join("\n\n");
      chunks.push(tracked({ heading: `Part ${chunks.length + 1}`, level: 2, content, position: chunks.length }, buf[0], buf));
      buf = [];
      len = 0;
    };
    for (const b of blocks) {
      buf.push(b);
      len += textOf(b).length;
      if (len > 1800) push();
    }
    push();
    return chunks;
  }
  return sections;
}

const words = (list: TrackedSection[]) => list.reduce((n, s) => n + s.words, 0);
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

/**
 * End-of-chapter quizzes for long pages with a heading hierarchy (each top-level heading starts a chapter), plus one
 * quiz on the whole page at the end.
 */
export function quizRanges(sections: TrackedSection[]): QuizRange[] {
  const out: QuizRange[] = [];
  if (!sections.length) return out;
  const levels = sections.map((s) => s.data.level);
  const top = Math.min(...levels);
  if (levels.some((l) => l > top)) {
    const chapters: TrackedSection[][] = [];
    for (const s of sections) {
      if (s.data.level === top || !chapters.length) chapters.push([s]);
      else chapters[chapters.length - 1].push(s);
    }
    if (chapters.length >= 2) {
      for (const ch of chapters.slice(0, -1)) {
        const w = words(ch);
        if ((ch.length >= 3 || w >= 900) && w >= 300) {
          out.push({
            scope: "chapter",
            heading: ch[0].data.heading,
            positions: ch.map((s) => s.data.position),
            count: w > 1500 ? 4 : 3,
            end: ch[ch.length - 1].end,
          });
        }
      }
    }
  }
  if (sections.length >= 2 && words(sections) >= 250) {
    const substantive = sections.filter((s) => s.words >= 60).length;
    out.push({
      scope: "page",
      heading: "the whole page",
      positions: sections.map((s) => s.data.position),
      count: clamp(Math.round(substantive * 0.75), 3, 6),
      end: sections[sections.length - 1].end,
    });
  }
  return out;
}


/** Sites where mnemo never starts by itself: mail, chat, feeds, search, docs editors, shopping, video, AI chat. */
const NEVER_AUTO = [
  /(^|\.)mail\./, /(^|\.)(outlook|calendar|docs|drive|sheets|meet|chat|web\.whatsapp)\./, /(^|\.)slack\.com$/, /(^|\.)discord\.com$/,
  /(^|\.)(x|twitter|facebook|instagram|linkedin|tiktok|reddit)\.com$/, /(^|\.)youtube\.com$/, /(^|\.)netflix\.com$/,
  /(^|\.)(google|bing|duckduckgo|kagi|ecosia)\.[a-z.]+$/, /(^|\.)amazon\.[a-z.]+$/, /(^|\.)(chatgpt|openai)\.com$/,
  /(^|\.)claude\.ai$/, /(^|\.)notion\.so$/, /(^|\.)figma\.com$/, /(^|\.)(github|gitlab)\.com$/,
];

export function autoBlocked(host: string, disabled: string[]): boolean {
  return disabled.includes(host) || NEVER_AUTO.some((r) => r.test(host));
}

/** Does this page read like an article or docs page: enough running prose, not mostly links or forms? */
export function looksLikeArticle(root: Element, sections: TrackedSection[]): boolean {
  if (document.querySelector("input[type='password']")) return false;
  const all = (root.textContent ?? "").length || 1;
  const paragraphs = [...root.querySelectorAll("p")].map((p) => textOf(p)).filter((t) => t.length >= 80);
  const prose = paragraphs.reduce((n, t) => n + t.length, 0);
  // Old-style pages separate paragraphs with <br> instead of <p>: then judge by one long block of running text.
  const longBlock = sections.some((s) => s.words >= 800);
  if ((paragraphs.length < 4 || prose < 1500) && !longBlock) return false;
  const linked = [...root.querySelectorAll("a")].reduce((n, a) => n + (a.textContent ?? "").length, 0);
  if (linked / all > 0.35) return false;
  const words = sections.reduce((n, s) => n + s.words, 0);
  return words >= 300;
}

/** Where a block-level bar can safely go after an element without landing inside a list, table or paragraph. */
export function insertionPoint(el: Element): Element {
  let n = el;
  while (n.parentElement && n.parentElement.matches("p, li, ul, ol, dl, dd, dt, table, thead, tbody, tfoot, tr, td, th, blockquote, figure, pre, details")) {
    n = n.parentElement;
  }
  return n;
}
