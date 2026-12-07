import type { AppliedQuestion, EvaluationOut, PanelItem, QuizItemOut, QuizOut, QuizResultOut } from "../lib/contract";
import { blurFor, unblurFor } from "./blur";
import { insertionPoint, type QuizRange, type TrackedSection } from "./extract";
import { EyeBlock } from "./eyeblock";
import { ACCENT, ask, errorLine, h } from "./ui";

const LETTERS = "ABCDEFGH";
const VERDICT: Record<string, string> = { correct: "Solid answer", partially_correct: "Partly there", incorrect: "Not yet" };

interface Block {
  eye: EyeBlock;
  quiz: QuizSheet | null;
}

/**
 * The bigger eye at the end of long chapters and of the page. Press it and what it covers blurs while the quiz
 * folds out, the same pattern as recall.
 */
export class QuizBlocks {
  private blocks: Block[] = [];

  constructor(private ranges: QuizRange[], private sections: TrackedSection[]) {
    ranges.forEach((range, i) => {
      const eye = new EyeBlock({ tag: "mnemo-quiz", region: "mnemo quiz", pair: true, extraCss: QUIZ_CSS, onChange: (open) => this.changed(i, open) });
      insertionPoint(range.end).insertAdjacentElement("afterend", eye.host);
      this.blocks.push({ eye, quiz: null });
      this.paint(i);
    });
  }

  private paint(i: number) {
    const b = this.blocks[i];
    const range = this.ranges[i];
    const done = !!b.quiz?.finished;
    b.eye.setDone(done);
    const what = range.scope === "page" ? "the whole page" : `“${range.heading}”`;
    b.eye.setLabel(b.eye.isOpen ? "Fold the quiz away" : `${done ? "Quiz yourself again" : "Quiz yourself"} on ${what} · ${range.count} questions`);
  }

  private changed(i: number, open: boolean) {
    const b = this.blocks[i];
    if (open) {
      // A finished quiz starts over with fresh questions; an unfinished one carries on where you left it.
      if (!b.quiz || b.quiz.finished) {
        b.quiz?.end();
        b.quiz = new QuizSheet(b.eye.body, this.ranges[i], () => b.eye.setOpen(false));
      }
      blurFor(b, this.ranges[i].positions.flatMap((p) => this.sections[p]?.blocks ?? []));
    } else {
      unblurFor(b);
    }
    this.paint(i);
  }

  /** The quiz blocks on the page, for the panel's list. */
  items(): PanelItem[] {
    return this.ranges.map((r, i) => ({ key: `q:${i}`, kind: "quiz", scope: r.scope, heading: r.scope === "page" ? "The whole page" : r.heading, positions: r.positions }));
  }

  host(i: number): Element | undefined {
    return this.blocks[i]?.eye.host;
  }

  destroy() {
    for (const b of this.blocks) {
      b.quiz?.end();
      unblurFor(b);
      b.eye.host.remove();
    }
  }
}

const QUIZ_CSS = `
.sheet .meta { display: flex; justify-content: space-between; align-items: center; }
`;

interface Answered {
  item: QuizItemOut;
  result: QuizResultOut;
}

class QuizSheet {
  private body: HTMLElement;
  private answered: Answered[] = [];
  private applied: Promise<AppliedQuestion>;
  private openApplied = new Set<string>();
  private ended = false;
  /** You chose to leave it (or it failed to load): the next open starts a fresh quiz. */
  finished = false;

  constructor(sheet: HTMLElement, private range: QuizRange, private fold: () => void) {
    this.body = h("div", {}, h("p", { class: "loading", text: "Writing your quiz" }));
    sheet.replaceChildren(this.body);

    // The applied question is written in parallel so it is ready when the quiz ends.
    this.applied = ask<AppliedQuestion>({ type: "mnemo:applied", positions: range.positions });
    this.applied.then((q) => this.openApplied.add(q.id)).catch(() => undefined);
    ask<QuizOut>({ type: "mnemo:quiz", scope: range.scope, positions: range.positions, count: range.count }).then(
      (quiz) => !this.ended && this.question(quiz.id, quiz.items, 0),
      (e: unknown) => {
        this.finished = true; // so the next open tries again
        this.body.replaceChildren(this.header("Quiz"), errorLine(e));
      },
    );
  }

  private header(right: string, progress?: number) {
    const scope = this.range.scope === "page" ? "Whole page" : this.range.heading;
    return h(
      "div",
      {},
      h(
        "div",
        { class: "meta" },
        h("div", { class: "label" }, h("span", { class: "dot" }), `Quiz · ${scope}`),
        h("span", { class: "counter", text: right }),
      ),
      progress !== undefined && h("div", { class: "bar" }, h("div", { attrs: { style: `width: ${Math.round(progress * 100)}%` } })),
    );
  }

  private question(quizId: string, items: QuizItemOut[], i: number) {
    const item = items[i];
    const buttons = item.options.map((o, k) =>
      h("button", { class: "opt" }, h("span", { class: "k", text: LETTERS[k] }), h("span", { text: o })),
    );
    const after = h("div", {});
    const choose = async (k: number) => {
      buttons.forEach((b) => b.setAttribute("disabled", ""));
      buttons[k].classList.add("chosen");
      try {
        const result = await ask<QuizResultOut>({ type: "mnemo:quiz_answer", quizId, itemId: item.id, choice: k });
        this.answered.push({ item, result });
        buttons[result.answer_index]?.classList.add("right");
        if (!result.correct) buttons[k].classList.add("wrong");
        const last = i === items.length - 1;
        const next = h("button", {
          class: "btn",
          text: last ? "See how you did" : "Next question",
          on: { click: () => (last ? this.summary() : this.question(quizId, items, i + 1)) },
        });
        after.replaceChildren(
          h(
            "div",
            { class: result.correct ? "explain" : "explain miss" },
            h("strong", { text: result.correct ? "Right." : `Not quite. It's ${LETTERS[result.answer_index]}.` }),
            result.explanation,
          ),
          h("div", { class: "row" }, next),
        );
        next.focus();
      } catch (e) {
        buttons.forEach((b) => b.removeAttribute("disabled"));
        after.replaceChildren(errorLine(e));
      }
    };
    buttons.forEach((b, k) => b.addEventListener("click", () => void choose(k)));
    this.body.replaceChildren(
      this.header(`${i + 1} / ${items.length}`, i / items.length),
      h("p", { class: "q", text: item.question }),
      h("div", { class: "opts" }, ...buttons),
      after,
    );
    buttons[0]?.focus();
  }

  private summary() {
    const right = this.answered.filter((a) => a.result.correct).length;
    const appliedBox = h("div", {}, h("div", { class: "applied" }, h("p", { class: "loading", text: "One more, a longer question" })));
    this.body.replaceChildren(
      this.header("Done", 1),
      h("p", { class: "score", text: `${right}/${this.answered.length}` }),
      h(
        "p",
        { class: "hint" },
        right === this.answered.length ? "All right." : "Your answers are in the panel, with the ones you missed marked.",
      ),
      h(
        "ul",
        { class: "results" },
        ...this.answered.map((a) =>
          h(
            "li",
            { class: a.result.correct ? "" : "miss" },
            h("span", { class: "m", text: a.result.correct ? "✓" : "✕" }),
            h("span", { text: a.item.question }),
          ),
        ),
      ),
      appliedBox,
    );
    this.applied.then(
      (q) => appliedBox.replaceChildren(this.appliedBlock(q)),
      (e: unknown) => appliedBox.replaceChildren(h("div", { class: "applied" }, errorLine(e), this.closeRow())),
    );
  }

  private closeRow() {
    return h("div", { class: "row" }, h("button", { class: "btn", text: "Back to reading", on: { click: () => this.finish() } }));
  }

  private appliedBlock(q: AppliedQuestion): HTMLElement {
    const box = h("div", { class: "applied" });
    const src = q.buildsOn.map((c) => `Builds on ${c.name}${c.firstSeenIn ? ` from “${c.firstSeenIn}”` : ""}`).join(" · ");
    const textarea = h("textarea", { attrs: { placeholder: "Think it through. Or write it out here and mnemo will give you feedback.", rows: "4" } });
    const submit = h("button", { class: "btn", text: "Get feedback", attrs: { disabled: "" } });
    const thought = h("button", { class: "btn ghost", text: "I thought it through" });
    const out = h("div", {});
    const actions = h("div", { class: "row" }, submit, thought);
    textarea.addEventListener("input", () => {
      if (textarea.value.trim()) submit.removeAttribute("disabled");
      else submit.setAttribute("disabled", "");
    });
    textarea.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && textarea.value.trim()) submit.click();
    });
    thought.addEventListener("click", () => {
      this.skipOpen();
      this.finish();
    });
    submit.addEventListener("click", async () => {
      submit.setAttribute("disabled", "");
      thought.setAttribute("disabled", "");
      textarea.setAttribute("disabled", "");
      out.replaceChildren(h("p", { class: "loading", text: "Reading your answer" }));
      try {
        const ev = await ask<EvaluationOut>({ type: "mnemo:applied_answer", id: q.id, answer: textarea.value.trim() });
        this.openApplied.delete(q.id);
        actions.remove();
        out.replaceChildren(this.feedback(ev), this.closeRow());
      } catch (e) {
        out.replaceChildren(errorLine(e));
        submit.removeAttribute("disabled");
        thought.removeAttribute("disabled");
        textarea.removeAttribute("disabled");
      }
    });
    const parts: (Node | string | false)[] = [
      h("div", { class: "label" }, h("span", { class: "dot" }), q.kind === "explain" ? "Explain" : "Apply it"),
      h("p", { class: "q", text: q.question }),
      !!src && h("p", { class: "src", text: src }),
      textarea,
      actions,
      out,
    ];
    box.append(...parts.filter((c): c is Node | string => c !== false));
    return box;
  }

  private feedback(ev: EvaluationOut) {
    return h(
      "div",
      {},
      h(
        "p",
        { class: "verdict" },
        h("span", { class: "dot", attrs: { style: `background: ${ev.verdict === "correct" ? "#000" : ACCENT}` } }),
        `${VERDICT[ev.verdict] ?? ev.verdict} · ${Math.round(ev.score * 100)}%`,
      ),
      h("p", { text: ev.feedback }),
      (ev.covered_points.length > 0 || ev.missing_points.length > 0) &&
        h(
          "ul",
          { class: "points" },
          ...ev.covered_points.map((t) => h("li", { class: "got", text: t })),
          ...ev.missing_points.map((t) => h("li", { class: "miss", text: t })),
        ),
    );
  }

  private finish() {
    this.finished = true;
    this.fold();
  }

  /** Questions left unanswered are skipped, so they don't linger as open. */
  private skipOpen() {
    for (const id of this.openApplied) ask({ type: "mnemo:applied_skip", id }).catch(() => undefined);
    this.openApplied.clear();
  }

  /** This quiz is being replaced or the page is closing. */
  end() {
    if (this.ended) return;
    this.ended = true;
    this.skipOpen();
    this.applied.then((q) => {
      if (this.openApplied.has(q.id)) ask({ type: "mnemo:applied_skip", id: q.id }).catch(() => undefined);
    }).catch(() => undefined);
  }
}
