import type { RecallOut } from "../lib/contract";
import { blurFor, unblurFor } from "./blur";
import { insertionPoint, type TrackedSection } from "./extract";
import { EyeBlock } from "./eyeblock";
import { ACCENT, ask, errorLine, h } from "./ui";

const MIN_RECALL_WORDS = 40;

interface Block {
  eye: EyeBlock;
  loaded: boolean;
  /** The questions have been on screen. */
  shown: boolean;
  /** Question indexes you've chosen to keep, and what was last sent to the background. */
  saved: Set<number>;
  stored: string;
}

/**
 * The eye under each finished section. Press it and the section blurs while recall questions fold out, to be
 * answered in your head.
 */
export class RecallBlocks {
  private blocks = new Map<number, Block>();

  constructor(private sections: TrackedSection[]) {}

  private eligible(s: TrackedSection) {
    return s.words >= MIN_RECALL_WORDS && s.testworthy !== false;
  }

  reveal(i: number) {
    const s = this.sections[i];
    if (!s || this.blocks.has(i) || !this.eligible(s) || !s.end.isConnected) return;
    const block: Block = {
      loaded: false,
      shown: false,
      saved: new Set(),
      stored: "",
      eye: new EyeBlock({
        tag: "mnemo-recall",
        extraCss: SAVE_CSS,
        region: `Recall: ${s.data.heading}`,
        growIn: true,
        onChange: (open) => this.changed(i, open),
      }),
    };
    insertionPoint(s.end).insertAdjacentElement("afterend", block.eye.host);
    this.blocks.set(i, block);
    this.paint(i);
  }

  /** Backend analysis arrived: drop blocks on sections with nothing worth recalling, mark recalled ones. */
  update() {
    this.sections.forEach((s, i) => {
      const b = this.blocks.get(i);
      if (!b) {
        if (s.completed) this.reveal(i);
        return;
      }
      if (!this.eligible(s) && !b.eye.isOpen) {
        this.blocks.delete(i);
        b.eye.remove();
        return;
      }
      this.paint(i);
    });
  }

  private paint(i: number) {
    const b = this.blocks.get(i);
    if (!b) return;
    const done = this.sections[i].recalled;
    b.eye.setDone(done);
    const what = `“${this.sections[i].data.heading}”`;
    b.eye.setLabel(b.eye.isOpen ? "Hide recall questions" : done ? `Recall ${what} again` : `Recall ${what}`);
  }

  private changed(i: number, open: boolean) {
    const b = this.blocks.get(i);
    if (!b) return;
    if (open) blurFor(b, this.sections[i].blocks);
    else {
      unblurFor(b);
      // No Done button: closing the eye after seeing the questions is what counts as having recalled the section.
      const s = this.sections[i];
      this.store(i);
      if (b.shown && !s.recalled) {
        s.recalled = true;
        ask({ type: "mnemo:recalled", position: s.data.position }).catch(() => undefined);
      }
    }
    this.paint(i);
    if (open && !b.loaded) this.load(i);
  }

  /** The card holds only the questions; pressing the eye again is how you close it. */
  private load(i: number) {
    const b = this.blocks.get(i)!;
    const s = this.sections[i];
    b.loaded = true;
    b.eye.body.replaceChildren(h("p", { class: "loading", text: "Thinking of what to ask" }));

    ask<RecallOut>({ type: "mnemo:recall", position: s.data.position }).then(
      (set) => {
        b.saved = new Set(set.saved);
        b.stored = key(b.saved);
        b.eye.body.replaceChildren(this.questions(b, set.questions));
        b.shown = true;
      },
      (e: unknown) => {
        b.loaded = false; // let the next open try again
        b.eye.body.replaceChildren(errorLine(e));
      },
    );
  }

  /** Each question with a quiet save toggle; "Save all" underneath. Saved ones are kept, and go to Stick on close. */
  private questions(b: Block, questions: string[]) {
    const toggles: HTMLButtonElement[] = [];
    const all = h("button", { class: "save-all link" });
    const paint = () => {
      toggles.forEach((t, k) => {
        const on = b.saved.has(k);
        t.classList.toggle("on", on);
        t.setAttribute("aria-pressed", String(on));
        t.title = on ? "Saved. Click to forget it" : "Save this question to mnemo (and Stick)";
      });
      all.textContent = b.saved.size === questions.length ? "Unsave all" : "Save all";
    };
    const list = h(
      "ol",
      { class: "prompts" },
      ...questions.map((q, k) => {
        const t = h("button", { class: "save", attrs: { "aria-label": `Save “${q}”` } });
        t.innerHTML = BOOKMARK;
        t.addEventListener("click", () => {
          if (b.saved.has(k)) b.saved.delete(k);
          else b.saved.add(k);
          paint();
        });
        toggles.push(t);
        return h("li", {}, h("span", { class: "qt", text: q }), t);
      }),
    );
    all.addEventListener("click", () => {
      b.saved = b.saved.size === questions.length ? new Set() : new Set(questions.map((_, k) => k));
      paint();
    });
    paint();
    return h("div", {}, list, h("div", { class: "save-row" }, all));
  }

  /** Send your picks to the background if they changed since last time. */
  private store(i: number) {
    const b = this.blocks.get(i);
    if (!b?.shown || key(b.saved) === b.stored) return;
    b.stored = key(b.saved);
    ask({ type: "mnemo:recall_save", position: this.sections[i].data.position, saved: [...b.saved] }).catch(() => undefined);
  }

  destroy() {
    for (const i of this.blocks.keys()) this.store(i);
    for (const b of this.blocks.values()) {
      unblurFor(b);
      b.eye.host.remove();
    }
    this.blocks.clear();
  }
}

const key = (set: Set<number>) => [...set].sort((a, b) => a - b).join(",");

const BOOKMARK = `<svg viewBox="0 0 16 16" width="100%" height="100%" aria-hidden="true"><path d="M4 2.5h8v11l-4-3-4 3z" fill="var(--fill)" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>`;

const SAVE_CSS = `
.sheet .prompts li { grid-template-columns: 24px 1fr auto; column-gap: 0; align-items: start; }
.save { --fill: none; width: 26px; height: 26px; margin: -3px -4px 0 10px; padding: 5px; border: 0; background: none; color: ${ACCENT}; opacity: .3; transition: opacity .15s ease; }
.prompts li:hover .save, .save:focus-visible { opacity: .75; }
.save:hover { opacity: 1; }
.save.on { --fill: currentColor; opacity: 1; }
.save-row { display: flex; justify-content: flex-end; margin-top: 6px; }
.save-all { font-size: 12px; color: #555; padding: 2px 0; }
`;
