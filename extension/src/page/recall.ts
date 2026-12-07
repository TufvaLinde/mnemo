import type { PanelItem, RecallOut } from "../lib/contract";
import { blurFor, unblurFor } from "./blur";
import { insertionPoint, type TrackedSection } from "./extract";
import { EyeBlock } from "./eyeblock";
import { ask, errorLine, h } from "./ui";

const MIN_RECALL_WORDS = 40;

interface Block {
  eye: EyeBlock;
  loaded: boolean;
  /** The questions have been on screen. */
  shown: boolean;
}

/**
 * The eye under each finished section. Press it and the section blurs while recall questions fold out, to be
 * answered in your head.
 */
export class RecallBlocks {
  private blocks = new Map<number, Block>();

  /** `changed` runs whenever a block appears or goes, so the panel's list stays in step with the page. */
  constructor(private sections: TrackedSection[], private changedList: () => void) {}

  private eligible(s: TrackedSection) {
    return s.words >= MIN_RECALL_WORDS && s.testworthy !== false;
  }

  reveal(i: number) {
    const s = this.sections[i];
    if (!s || this.blocks.has(i) || !this.eligible(s) || !s.end.isConnected) return;
    const block: Block = {
      loaded: false,
      shown: false,
      eye: new EyeBlock({
        tag: "mnemo-recall",
        region: `Recall: ${s.data.heading}`,
        growIn: true,
        onChange: (open) => this.changed(i, open),
      }),
    };
    insertionPoint(s.end).insertAdjacentElement("afterend", block.eye.host);
    this.blocks.set(i, block);
    this.paint(i);
    this.changedList();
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
        this.changedList();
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
      if (b.shown) s.recalled = true;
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
        b.eye.body.replaceChildren(h("ol", { class: "prompts" }, ...set.questions.map((q) => h("li", {}, h("span", { text: q })))));
        b.shown = true;
        // Opening it is what the panel shows: from now on its card lists these questions.
        ask({ type: "mnemo:recalled", position: s.data.position }).catch(() => undefined);
      },
      (e: unknown) => {
        b.loaded = false; // let the next open try again
        b.eye.body.replaceChildren(errorLine(e));
      },
    );
  }

  /** The recall blocks on the page right now, for the panel's list. */
  items(): PanelItem[] {
    return [...this.blocks.keys()].map((i) => ({ key: `r:${i}`, kind: "recall", heading: this.sections[i].data.heading, positions: [this.sections[i].data.position] }));
  }

  host(i: number): Element | undefined {
    return this.blocks.get(i)?.eye.host;
  }

  destroy() {
    for (const b of this.blocks.values()) {
      unblurFor(b);
      b.eye.host.remove();
    }
    this.blocks.clear();
  }
}
