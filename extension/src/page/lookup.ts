import type { LookupOut, LookupRef } from "../lib/contract";
import { EyeBlock } from "./eyeblock";
import { BLOCKS, textOf } from "./extract";
import { ACCENT, ask, errorLine, h, type Overlay } from "./ui";

const TAG = "mnemo-term";
const MARK_STYLE = `text-decoration: underline 2px ${ACCENT}; text-underline-offset: 3px; text-decoration-skip-ink: none; cursor: help;`;
const MAX_CHARS = 80;
const MAX_WORDS = 8;
const WIDTH = 340;
const EYE = 30;

/** The explanation inside the folded-out card. */
const LOOKUP_CSS = `
.sheet .title { font-size: 17px; font-weight: 700; line-height: 1.25; margin: 8px 0 10px; }
.sheet .def { font-weight: 700; font-size: 15px; margin-bottom: 8px; line-height: 1.35; }
.sheet .expl { font-size: 14px; line-height: 1.5; }
`;
interface Known {
  term: string;
  explanation: string;
}

interface Floating {
  eye: EyeBlock;
  opened: boolean;
}

/**
 * Select a word you don't understand and mnemo's eye appears under it. Press the eye and it folds out an explanation
 * in context, the same way recall does. The word stays underlined while the tab is open.
 */
export class Lookup {
  private block: Floating | null = null;
  private known = new Map<string, Known>();
  private restored = new Set<string>();

  constructor(private ov: Overlay, private root: Element) {
    document.addEventListener("mouseup", this.onMouseUp);
    document.addEventListener("keyup", this.onKeyUp);
    document.addEventListener("selectionchange", this.onSelectionChange);
    document.addEventListener("click", this.onTermClick, true);
    document.addEventListener("mousedown", this.onOutside, true);
    document.addEventListener("keydown", this.onKey, true);
  }

  private onOutside = (e: MouseEvent) => {
    if (this.block && !e.composedPath().includes(this.block.eye.host)) this.dismiss();
  };

  private onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && this.block) this.dismiss();
  };

  private onMouseUp = (e: MouseEvent) => {
    if (this.ov.contains(e)) return;
    window.setTimeout(this.check, 0);
  };

  private onKeyUp = (e: KeyboardEvent) => {
    if (e.shiftKey || e.key === "Shift") this.check();
  };

  private onSelectionChange = () => {
    if (this.block && !this.block.opened && window.getSelection()?.isCollapsed) this.dismiss();
  };

  private selectionInfo() {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
    const text = sel.toString().replace(/\s+/g, " ").trim();
    if (text.length < 2 || text.length > MAX_CHARS || text.split(" ").length > MAX_WORDS) return null;
    const range = sel.getRangeAt(0);
    if (!this.root.contains(range.commonAncestorContainer)) return null;
    const rects = range.getClientRects();
    const rect = rects[rects.length - 1] ?? range.getBoundingClientRect();
    return { text, range: range.cloneRange(), rect };
  }

  private check = () => {
    const info = this.selectionInfo();
    if (this.block?.opened) return;
    this.dismiss();
    if (!info) return;
    const node = info.range.commonAncestorContainer;
    const at = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
    const eye = this.showEye(info.rect, at, `Explain “${info.text}”`, (body) => this.explain(info.text, info.range, body));
    // Keep the page selection alive while pressing the eye.
    eye.host.addEventListener("mousedown", (e) => {
      if (!this.block?.opened) e.preventDefault();
    });
  };

  /** mnemo's eye under a rect; pressing it folds out the card, and fill() writes what goes in it (once). `at` is the text it explains, to match the page's colours. */
  private showEye(rect: { left: number; right: number; bottom: number }, at: Element | null, label: string, fill: (body: HTMLElement) => void) {
    const eye = new EyeBlock({
      tag: "mnemo-lookup",
      region: "mnemo explanation",
      size: EYE,
      floating: true,
      themeFrom: () => at,
      extraCss: LOOKUP_CSS,
      onChange: (open) => {
        if (open && b && !b.opened) {
          b.opened = true;
          eye.setLabel("Fold the explanation away");
          fill(eye.body);
        } else if (!open) {
          this.dismiss();
        }
      },
    });
    const b: Floating = { eye, opened: false };
    eye.setLabel(label);
    const view = document.documentElement.clientWidth;
    const mid = (rect.left + rect.right) / 2;
    const left = Math.max(8, Math.min(view - WIDTH - 8, mid - WIDTH / 2));
    eye.host.setAttribute(
      "style",
      `all: initial; display: block; position: absolute; width: ${WIDTH}px; left: ${window.scrollX + left}px; top: ${window.scrollY + rect.bottom + 10}px;`,
    );
    this.ov.layer.append(eye.host);
    eye.matchPage();
    this.block = b;
    return eye;
  }

  /** Fold away (or just remove the unopened eye). */
  private dismiss() {
    const b = this.block;
    if (!b) return;
    this.block = null;
    if (b.eye.isOpen) {
      b.eye.setOpen(false);
      window.setTimeout(() => b.eye.host.remove(), 450);
    } else {
      b.eye.host.remove();
    }
  }

  private contextFor(range: Range, text: string) {
    const node = range.startContainer;
    const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
    const block = el?.closest(BLOCKS) ?? el;
    const full = block ? textOf(block) : text;
    if (full.length <= 1500) return full;
    const at = Math.max(0, full.toLowerCase().indexOf(text.toLowerCase()));
    return full.slice(Math.max(0, at - 700), at + 700);
  }

  private content(sheet: HTMLElement, title: string, ...rest: HTMLElement[]) {
    const titleEl = h("p", { class: "title", text: title });
    sheet.replaceChildren(h("div", { class: "label" }, h("span", { class: "dot" }), "Looked up"), titleEl, ...rest);
    return titleEl;
  }

  private explain(text: string, range: Range, sheet: HTMLElement) {
    const context = this.contextFor(range, text);
    window.getSelection()?.removeAllRanges();
    const body = h("div", {}, h("p", { class: "loading", text: "Explaining" }));
    const titleEl = this.content(sheet, text, body);
    ask<LookupOut>({ type: "mnemo:lookup", term: text, context }).then(
      (r) => {
        this.known.set(text.toLowerCase(), { term: r.term, explanation: r.explanation });
        this.mark(range);
        titleEl.textContent = r.term;
        body.replaceChildren(
          h("p", { class: "def", text: r.short_definition }),
          h("p", { class: "expl", text: r.explanation }),
        );
      },
      (e: unknown) => body.replaceChildren(errorLine(e)),
    );
  }

  private onTermClick = (e: MouseEvent) => {
    const el = (e.target as Element | null)?.closest?.(TAG) as HTMLElement | null;
    if (!el || !window.getSelection()?.isCollapsed) return;
    const k = this.known.get((el.dataset.term ?? el.textContent ?? "").toLowerCase().trim());
    if (!k) return;
    e.preventDefault();
    e.stopPropagation();
    this.dismiss();
    const eye = this.showEye(el.getBoundingClientRect(), el, `Explain “${k.term}”`, (sheet) => {
      this.content(sheet, k.term, h("p", { class: "expl", text: k.explanation }));
    });
    // Let the eye appear, then open it, so it folds out like a recall.
    requestAnimationFrame(() => requestAnimationFrame(() => eye.setOpen(true)));
  };

  private wrap(range: Range, key: string) {
    const mark = document.createElement(TAG);
    mark.setAttribute("style", MARK_STYLE);
    mark.dataset.term = key;
    range.surroundContents(mark);
  }

  /** Underline a looked-up selection. Selections that cross element boundaries are left unmarked. */
  private mark(range: Range) {
    try {
      this.wrap(range, range.toString().replace(/\s+/g, " ").trim().toLowerCase());
    } catch {
      /* partial element selection: surroundContents can't wrap it */
    }
  }

  /** Underline words already looked up in this tab (when mnemo restarts on the page). */
  restore(lookups: LookupRef[]) {
    for (const l of lookups) {
      const key = l.selected.toLowerCase();
      if (!this.known.has(key)) this.known.set(key, { term: l.term, explanation: l.explanation });
      if (this.restored.has(key)) continue;
      this.restored.add(key);
      if (this.root.querySelector(`${TAG}[data-term="${CSS.escape(key)}"]`)) continue;
      this.underlineFirst(l.selected, key);
    }
  }

  private underlineFirst(needle: string, key: string) {
    const walker = document.createTreeWalker(this.root, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.parentElement?.closest(`${TAG}, script, style, mnemo-recall`) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    const lower = needle.toLowerCase();
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const at = (n.nodeValue ?? "").toLowerCase().indexOf(lower);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(n, at);
      range.setEnd(n, at + needle.length);
      try {
        this.wrap(range, key);
      } catch {
        /* ignore */
      }
      return;
    }
  }

  destroy() {
    this.block?.eye.host.remove();
    this.block = null;
    document.removeEventListener("mousedown", this.onOutside, true);
    document.removeEventListener("keydown", this.onKey, true);
    document.removeEventListener("mouseup", this.onMouseUp);
    document.removeEventListener("keyup", this.onKeyUp);
    document.removeEventListener("selectionchange", this.onSelectionChange);
    document.removeEventListener("click", this.onTermClick, true);
    for (const el of document.querySelectorAll(TAG)) el.replaceWith(...el.childNodes);
  }
}
