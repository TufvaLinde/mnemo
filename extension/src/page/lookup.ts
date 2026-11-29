import type { LookupOut, LookupRef } from "../lib/contract";
import { BLOCKS, textOf } from "./extract";
import { ACCENT, ask, closeButton, errorLine, h, placeCard, type Overlay } from "./ui";

const TAG = "mnemo-term";
const MARK_STYLE = `text-decoration: underline 2px ${ACCENT}; text-underline-offset: 3px; text-decoration-skip-ink: none; cursor: help;`;
const MAX_CHARS = 80;
const MAX_WORDS = 8;

interface Known {
  term: string;
  explanation: string;
}

/** Select a word you don't understand → "Explain" → mnemo explains it in context and remembers you stumbled on it. */
export class Lookup {
  private chip: HTMLButtonElement | null = null;
  private known = new Map<string, Known>();
  private restored = new Set<string>();

  constructor(private ov: Overlay, private root: Element) {
    document.addEventListener("mouseup", this.onMouseUp);
    document.addEventListener("keyup", this.onKeyUp);
    document.addEventListener("selectionchange", this.onSelectionChange);
    document.addEventListener("click", this.onTermClick, true);
  }

  private onMouseUp = (e: MouseEvent) => {
    if (this.ov.contains(e)) return;
    window.setTimeout(this.check, 0);
  };

  private onKeyUp = (e: KeyboardEvent) => {
    if (e.shiftKey || e.key === "Shift") this.check();
  };

  private onSelectionChange = () => {
    if (this.chip && window.getSelection()?.isCollapsed) this.hideChip();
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
    if (!info) {
      this.hideChip();
      return;
    }
    this.hideChip();
    const chip = h(
      "button",
      { class: "chip", attrs: { title: "mnemo: explain this and remember it" } },
      h("span", { class: "dot" }),
      "Explain",
    );
    // Keep the page selection alive while clicking the chip.
    chip.addEventListener("mousedown", (e) => e.preventDefault());
    chip.addEventListener("click", () => this.explain(info.text, info.range, info.rect));
    chip.style.left = `${window.scrollX + Math.min(info.rect.right + 4, document.documentElement.clientWidth - 90)}px`;
    chip.style.top = `${window.scrollY + info.rect.bottom + 6}px`;
    this.ov.layer.append(chip);
    this.chip = chip;
  };

  private hideChip() {
    this.chip?.remove();
    this.chip = null;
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

  private card(rect: { right: number; bottom: number }, title: string, body: HTMLElement) {
    const card = h(
      "div",
      { class: "card lookup", attrs: { role: "dialog", "aria-label": `Explanation of ${title}` } },
      h("div", { class: "label" }, h("span", { class: "dot" }), "Looked up"),
      closeButton(() => this.ov.closePopover()),
      h("p", { class: "title", text: title }),
      body,
    );
    placeCard(card, window.scrollX + rect.right + 40, window.scrollY + rect.bottom + 8);
    this.ov.showPopover(card);
    return card;
  }

  private explain(text: string, range: Range, rect: DOMRect) {
    this.hideChip();
    const context = this.contextFor(range, text);
    window.getSelection()?.removeAllRanges();
    const body = h("div", {}, h("p", { class: "loading", text: "Explaining" }));
    const card = this.card(rect, text, body);
    ask<LookupOut>({ type: "mnemo:lookup", term: text, context }).then(
      (r) => {
        this.known.set(text.toLowerCase(), { term: r.term, explanation: r.explanation });
        this.mark(range);
        if (!this.ov.hasPopover(card)) return;
        card.querySelector(".title")!.textContent = r.term;
        body.replaceChildren(
          h("p", { class: "def", text: r.short_definition }),
          h("p", { class: "body", text: r.explanation }),
          h("p", { class: "saved" }, h("span", { class: "dot" }), "Saved to your vocabulary. mnemo will bring it back later."),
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
    const rect = el.getBoundingClientRect();
    this.card(rect, k.term, h("div", {}, h("p", { class: "body", text: k.explanation })));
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

  /** On a revisited page, underline the words looked up last time. */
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
      acceptNode: (n) => (n.parentElement?.closest(`${TAG}, script, style, mnemo-quiz`) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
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
    this.hideChip();
    document.removeEventListener("mouseup", this.onMouseUp);
    document.removeEventListener("keyup", this.onKeyUp);
    document.removeEventListener("selectionchange", this.onSelectionChange);
    document.removeEventListener("click", this.onTermClick, true);
    for (const el of document.querySelectorAll(TAG)) el.replaceWith(...el.childNodes);
  }
}
