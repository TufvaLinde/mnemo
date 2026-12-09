import type { SectionIn } from "../lib/contract";

export interface TrackedSection {
  data: SectionIn;
  start: Element;
  end: Element;
  /** The section's text blocks (not its heading): what is read and sent to the model. */
  blocks: Element[];
  /**
   * Everything between the section's heading and the next one that could give an answer away: text, sub-headings,
   * formulas, figures, images, tables and code. This is what blurs while you're asked about it.
   */
  cover: Element[];
  words: number;
  dwellMs: number;
  completed: boolean;
  /** From the backend analysis; null until it has been analysed. */
  testworthy: boolean | null;
  /** Back matter or a list of links (References, External links, See also…): never recalled or analysed. */
  skip: boolean;
  recalled: boolean;
}

export const BLOCKS = "p, li, pre, blockquote, figcaption, dt, dd, td, h5, h6";
/** Blocks that name what follows (definition terms, minor headings): marked as sub-headings in the text the model reads. */
const SUBHEADS = "dt, h5, h6";
/** Anything that can hold part of an answer, outermost first. */
const COVER = [
  BLOCKS, "dl", "ul", "ol", "table", "figure", "img", "picture", "svg", "video", "canvas", "iframe", "math",
  ".mwe-math-element", ".katex-display", ".MathJax_Display", "mjx-container", "pre",
].join(", ");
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
    (el) => !el.closest("mnemo-overlay, mnemo-recall") && el.checkVisibility({ visibilityProperty: true }),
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
  return {
    data, start, end: blocks[blocks.length - 1], blocks, cover: [], words: data.content.split(/\s+/).length, dwellMs: 0, completed: false,
    testworthy: null, skip: nothingToRecall(data.heading, blocks), recalled: false,
  };
}

/** Headings of back matter and link lists, in the languages mnemo is most often read in. */
const BACK_MATTER = new RegExp(
  "^(" +
    [
      // English
      "references?", "external links?", "see also", "(end|foot)?notes?", "notes and references", "citations?", "bibliography",
      "sources", "further reading", "works cited", "literature", "acknowledge?ments?", "related( articles| posts| reading| links)?",
      "comments?", "share( this( article| post)?)?", "about the authors?", "(table of )?contents", "navigation", "read more",
      // Swedish, German, French, Spanish
      "referenser", "källor", "externa länkar", "se även", "noter", "fotnoter", "litteratur", "vidare läsning",
      "einzelnachweise", "weblinks", "siehe auch", "literatur", "anmerkungen", "quellen",
      "références", "liens externes", "voir aussi", "notes et références", "bibliographie",
      "referencias", "enlaces externos", "véase también", "bibliografía", "notas",
    ].join("|") +
    ")$",
  "i",
);

/**
 * Sections nobody wants to recall: back matter by its heading, or anything that is mostly links or citations (a
 * reference list, a link roundup, "more from this author").
 */
function nothingToRecall(heading: string, blocks: Element[]): boolean {
  const h = heading.replace(/\[[^\]]*\]/g, "").replace(/[\s:.]+$/, "").trim();
  if (BACK_MATTER.test(h)) return true;
  let text = 0;
  let linked = 0;
  let cited = 0;
  for (const b of blocks) {
    const len = (b.textContent ?? "").trim().length;
    text += len;
    for (const a of b.querySelectorAll("a")) linked += (a.textContent ?? "").trim().length;
    if (b.closest(".references, .reflist, .refbegin, .footnotes, .citation") || b.querySelector("cite")) cited += len;
  }
  return text > 0 && (linked / text > 0.5 || cited / text > 0.5);
}

export function extractSections(root: Element): TrackedSection[] {
  const nodes = [...root.querySelectorAll(`${HEADINGS}, ${BLOCKS}`)].filter(
    (el) => !el.closest(EXCLUDE) && (el.matches(HEADINGS) || !el.parentElement?.closest(BLOCKS)) && isShown(el),
  );
  const sections: TrackedSection[] = [];
  let current: { heading: Element | null; level: number; blocks: Element[] } = { heading: null, level: 2, blocks: [] };
  const flush = () => {
    const content = blockText(current.blocks);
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
      const content = blockText(buf);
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
    coverSections(root, chunks);
    return chunks;
  }
  coverSections(root, sections);
  return sections;
}

/** The section's text for the model, with sub-headings marked so it can see how the section is organised. */
function blockText(blocks: Element[]): string {
  return blocks
    .map((b) => {
      const t = textOf(b);
      return t && b.matches(SUBHEADS) ? `#### ${t}` : t;
    })
    .filter(Boolean)
    .join("\n\n");
}

/**
 * Give each section everything that sits between its heading and the next section's: the outermost element of each
 * answer-bearing kind, in document order. Its own heading stays sharp so you know what you're recalling. The recall
 * eye then goes after the last of them, so a closing figure or formula is above it, not below.
 */
function coverSections(root: Element, sections: TrackedSection[]) {
  if (!sections.length) return;
  const starts = sections.map((s) => s.start);
  const all = [...root.querySelectorAll(COVER)].filter((el) => {
    if (el.closest(EXCLUDE) || el.closest("mnemo-recall, mnemo-overlay, mnemo-term")) return false;
    const outer = el.parentElement?.closest(COVER);
    return !(outer && root.contains(outer));
  });
  let j = -1;
  for (const el of all) {
    while (j + 1 < sections.length && (starts[j + 1] === el || starts[j + 1].compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)) j++;
    if (j < 0 || el.matches(HEADINGS)) continue;
    sections[j].cover.push(el);
  }
  for (const s of sections) {
    for (const b of s.blocks) if (!s.cover.some((c) => c === b || c.contains(b))) s.cover.push(b);
    const last = s.cover.reduce<Element | null>(
      (a, c) => (!a || a.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING ? c : a),
      null,
    );
    if (last && s.end.compareDocumentPosition(last) & Node.DOCUMENT_POSITION_FOLLOWING && !last.contains(s.end)) s.end = last;
  }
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
