import { ACCENT } from "../lib/accent";
import { BLOCK_CSS, CSS, h, pageLook } from "./ui";

/**
 * mnemo's in-text block, shared by recall (one eye) and quizzes (two): an eye that sits in the text. Press it and the upper lid
 * flips down, and the lid's corners run out sideways and around the card that folds out under it, so the eye
 * becomes the top edge of the card. Press it again and everything runs backwards.
 */

const LINE = 3; // px, the lid, lashes and card border are one stroke
const RADIUS = 24;

/*
 * The eye, in a 32 × 24 box, drawn from the sketches: a wide upper lid over a big iris. Closing flips the lid (lashes and all) about y = FLIP, so the lashes then point down into the
 * card and the lid's corners land at y = 2·FLIP − CORNER_Y, which is where the card's top edge runs.
 */
const VB_W = 32;
const VB_H = 24;
const FLIP = 12;
const CORNER_X = 13.5; // from the centre
const CORNER_Y = 15.5;
const CLOSED_CORNER_Y = 2 * FLIP - CORNER_Y; // 8.5
const CLOSED_LASH_TIP = 2 * FLIP - 1.2; // lowest point once closed

/** The lid once closed (flipped): a deep curve that makes the notch in the card. */
const LID = `M${16 - CORNER_X} ${CORNER_Y}C5 9 10 4.8 16 4.8S27 9 ${16 + CORNER_X} ${CORNER_Y}`;
/** LID's control points spelled out (the S reflected into a C), so the card can be cut along the closed lid. */
const LID_POINTS: [number, number][] = [[5, 9], [10, 4.8], [16, 4.8], [22, 4.8], [27, 9], [16 + CORNER_X, CORNER_Y]];
/** The lid while open: a flatter arch, same corners, so it can morph into LID as it flips. */
const LID_OPEN = `M${16 - CORNER_X} ${CORNER_Y}C6.2 10.6 10.6 7.6 16 7.6S25.8 10.6 ${16 + CORNER_X} ${CORNER_Y}`;
/** The iris shows only below the open lid, so the lid covers its top like a real eye. */
const IRIS_CLIP = `${LID_OPEN}V${VB_H + 4}H${16 - CORNER_X}Z`;

let eyes = 0;

/* The open eye is the lid over a partly covered iris. Closing flips the lid and deepens its curve, and the lashes
 * appear, pointing down into the card. Inside the closed lid the page shows through: the card is cut away there. */
function eyeSvg() {
  const clip = `mnemo-iris-${++eyes}`;
  return `<svg class="eye" viewBox="0 0 ${VB_W} ${VB_H}" width="100%" height="100%" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" overflow="visible">
<defs><clipPath id="${clip}"><path d="${IRIS_CLIP}"/></clipPath></defs>
<g clip-path="url(#${clip})"><g class="look"><circle class="iris" cx="16" cy="12.4" r="6.4" fill="currentColor" stroke="none"/></g></g>
<g class="lid" stroke-width="${LINE}">
<path class="lid-line" d="${LID_OPEN}" vector-effect="non-scaling-stroke"/>
<path class="lashes" d="M16 4.8V1.2M7.4 8.2L5.3 5.6M24.6 8.2l2.1-2.6" vector-effect="non-scaling-stroke"/>
</g>
</svg>`;
}

export interface EyeBlockOptions {
  /** Two eyes side by side, for quizzes. */
  pair?: boolean;
  /** Grow into the page instead of appearing at once (for blocks added while you read). */
  growIn?: boolean;
  extraCss?: string;
  /** Eye width in px (default 54). */
  size?: number;
  /** Floats over the page (word lookups): no margins, and only the eye and the open card take clicks. */
  floating?: boolean;
  /** Where on the page it shows, to match a dark page (default: where the block is inserted). */
  themeFrom?: () => Element | null;
  tag: string;
  region: string;
  onChange: (open: boolean) => void;
}

export class EyeBlock {
  readonly host: HTMLElement;
  /** Put the card's content here. */
  readonly body: HTMLElement;
  private root: HTMLElement;
  private eb: HTMLElement;
  private eye: HTMLButtonElement;
  private sheet: HTMLElement;
  private outline: SVGSVGElement;
  private paths: SVGPathElement[];
  /** Eye width in px; its height is 3/4 of that. */
  private size: number;
  private count: number;
  private resize: ResizeObserver;
  private mutations: MutationObserver;

  constructor(private opts: EyeBlockOptions) {
    this.count = opts.pair ? 2 : 1;
    this.size = opts.size ?? 54;
    this.host = document.createElement(opts.tag);
    this.host.setAttribute("style", "all: initial; display: block;");
    const shadow = this.host.attachShadow({ mode: "open" });

    this.eye = h("button", { class: "eye-btn", attrs: { "aria-expanded": "false" }, on: { click: () => this.setOpen(!this.isOpen) } });
    this.eye.innerHTML = Array.from({ length: this.count }, eyeSvg).join("");

    const NS = "http://www.w3.org/2000/svg";
    this.outline = document.createElementNS(NS, "svg");
    this.outline.setAttribute("class", "outline");
    this.outline.setAttribute("aria-hidden", "true");
    this.paths = Array.from({ length: this.count * 2 }, () => {
      const p = document.createElementNS(NS, "path");
      p.setAttribute("pathLength", "1");
      this.outline.append(p);
      return p;
    });

    this.body = h("div", { class: "body" });
    this.sheet = h("div", { class: "sheet", attrs: { role: "region", "aria-label": opts.region } }, this.body);
    this.sheet.prepend(this.outline as unknown as Node);
    const fold = h("div", { class: "fold" }, h("div", { class: "fold-in" }, this.sheet));
    this.eb = h("div", { class: ["eb", opts.pair && "pair", opts.floating && "floating"].filter(Boolean).join(" "), attrs: { style: `--eye-w: ${this.size}px; --gap: ${GAP}px; --n: ${this.count}; --eye-h: ${(this.size * VB_H) / VB_W}px; --u: ${this.size / VB_W}px` } }, this.eye, fold);

    this.root = opts.growIn ? h("div", { class: "grow" }, h("div", { class: "grow-in" }, this.eb)) : this.eb;
    shadow.append(h("style", { text: CSS + BLOCK_CSS + EB_CSS + (opts.extraCss ?? "") }), h("div", { class: "ui" }, this.root));

    // Keep the border hugging the card as its content changes (questions arrive, quiz steps, feedback).
    this.resize = new ResizeObserver(() => this.drawOutline());
    this.resize.observe(this.sheet);
    this.mutations = new MutationObserver(() => this.drawOutline());
    this.mutations.observe(this.body, { childList: true, subtree: true, characterData: true });
    if (opts.growIn) requestAnimationFrame(() => requestAnimationFrame(() => this.root.classList.add("in")));
  }

  get isOpen() {
    return this.eb.classList.contains("open");
  }

  setOpen(open: boolean) {
    if (open === this.isOpen) return;
    if (open) {
      this.matchPage();
      this.drawOutline();
    }
    this.eb.classList.toggle("open", open);
    this.eye.setAttribute("aria-expanded", String(open));
    this.sheet.toggleAttribute("inert", !open);
    this.opts.onChange(open);
  }

  /**
   * Match the page around it: white text on a dark page, and the page's own colour under a floating card. Run once
   * it's on the page, and again on every open, since sites switch themes while you read.
   */
  matchPage() {
    const look = pageLook(this.opts.themeFrom?.() ?? this.host.parentElement);
    this.eb.classList.toggle("dark", look.dark);
    this.eb.style.setProperty("--page", look.bg);
  }

  setDone(done: boolean) {
    this.eb.classList.toggle("done", done);
  }

  setLabel(label: string) {
    this.eye.setAttribute("aria-label", label);
    this.eye.title = label;
  }

  /** Shrink out of the page, then go. */
  remove() {
    this.resize.disconnect();
    this.mutations.disconnect();
    if (!this.opts.growIn) return this.host.remove();
    this.root.classList.remove("in");
    window.setTimeout(() => this.host.remove(), 350);
  }

  /**
   * The card's border, drawn as strokes that start at the eyes' corners (on the card's top edge): the outer two
   * run around the card and meet at the bottom centre; with two eyes, two short ones close the gap between them.
   * Redrawn whenever the card changes size.
   */
  private drawOutline() {
    const w = this.sheet.offsetWidth;
    const hgt = this.sheet.offsetHeight;
    if (!w || !hgt) return;
    const t = LINE / 2;
    const r = RADIUS;
    const cx = w / 2;
    const a = (CORNER_X / VB_W) * this.size;
    const offset = this.count === 2 ? (this.size + GAP) / 2 : 0; // eye centres at cx ± offset
    const left = cx - offset - a;
    const right = cx + offset + a;
    this.outline.setAttribute("viewBox", `0 0 ${w} ${hgt}`);
    this.outline.setAttribute("width", String(w));
    this.outline.setAttribute("height", String(hgt));
    const d = [
      `M${left} ${t}H${t + r}A${r} ${r} 0 0 0 ${t} ${t + r}V${hgt - t - r}A${r} ${r} 0 0 0 ${t + r} ${hgt - t}H${cx}`,
      `M${right} ${t}H${w - t - r}A${r} ${r} 0 0 1 ${w - t} ${t + r}V${hgt - t - r}A${r} ${r} 0 0 1 ${w - t - r} ${hgt - t}H${cx}`,
    ];
    if (this.count === 2) d.push(`M${cx - offset + a} ${t}H${cx}`, `M${cx + offset - a} ${t}H${cx}`);
    this.paths.forEach((p, i) => p.setAttribute("d", d[i]));
    if (this.count === 1) this.cutNotch(w, hgt);
  }

  /**
   * The card is cut away inside the closed lid's curve, so the lid is see-through: the page shows inside the eye
   * instead of the card's tint. The cut follows the lid's centre line (flipped, as it is once closed).
   */
  private cutNotch(w: number, hgt: number) {
    const u = this.size / VB_W;
    const t = LINE / 2;
    const r = RADIUS;
    const cx = w / 2;
    const pt = ([x, y]: [number, number]) => `${cx + (x - 16) * u} ${(2 * FLIP - y - CLOSED_CORNER_Y) * u + t}`;
    const [c1, c2, p1, c3, c4, p2] = LID_POINTS.map(pt);
    const left = cx - CORNER_X * u;
    const right = cx + CORNER_X * u;
    const d =
      `M${r} 0H${left}V${t}C${c1} ${c2} ${p1}C${c3} ${c4} ${p2}V0H${w - r}A${r} ${r} 0 0 1 ${w} ${r}` +
      `V${hgt - r}A${r} ${r} 0 0 1 ${w - r} ${hgt}H${r}A${r} ${r} 0 0 1 0 ${hgt - r}V${r}A${r} ${r} 0 0 1 ${r} 0Z`;
    this.sheet.style.clipPath = `path("${d}")`;
  }
}

const GAP = 4;
const OPEN = ".34s cubic-bezier(.3,.7,.2,1)";

const EB_CSS = `
.grow { display: grid; grid-template-rows: 0fr; opacity: 0; transition: grid-template-rows .3s ease, opacity .3s ease; }
.grow.in { grid-template-rows: 1fr; opacity: 1; }
.grow-in { overflow: hidden; min-height: 0; }

.eb { --ink: #000; --muted: #555; --page: #fff; --wash: 12%;
  display: flex; flex-direction: column; align-items: center; margin: 18px 0 26px; color: ${ACCENT}; }
/* On a dark page: white text, and a little more of the accent so the card still reads as one. */
.eb.dark { --ink: #fff; --muted: #b8b8b8; --wash: 16%; }
.eb.pair { margin: 34px 0 32px; }

/* The eye. No disc: the shape carries itself. */
.eye-btn { position: relative; z-index: 2; display: flex; gap: var(--gap); height: var(--eye-h); padding: 0; border: 0; background: none; color: inherit; transition: transform .15s ease, opacity .2s ease; }
.eye-btn:hover { transform: scale(1.06); }
.eye-btn:focus-visible { outline-offset: 4px; border-radius: 8px; }
.eye { display: block; flex: none; width: var(--eye-w); height: var(--eye-h); overflow: visible; }
.eye .lid { transform-origin: 0 ${FLIP}px; transform-box: view-box; transition: transform .3s cubic-bezier(.5,0,.4,1) .22s; }
.eye .iris { transform-origin: 16px 12.4px; transform-box: view-box; transition: transform .22s ease .3s, opacity .15s linear .3s; }
.open .eye .lid { transform: scaleY(-1); transition-delay: 0s; }
.eye .lid-line { d: path("${LID_OPEN}"); transition: d .3s cubic-bezier(.5,0,.4,1) .22s; }
.open .eye .lid-line { d: path("${LID}"); transition-delay: 0s; }
.eye .lashes { opacity: 0; transition: opacity .1s linear; }
.open .eye .lashes { opacity: 1; transition: opacity .16s linear .26s; }
.open .eye .iris { transform: scale(.15); opacity: 0; transition-delay: 0s; transition-duration: .16s; }
.open .eye-btn:hover { transform: none; }

/* The quiz's two eyes look around while they wait: is anyone going to take the quiz? */
.eye .look { transform-box: view-box; }
/* A section you've already recalled keeps a fainter eye, back to full strength on hover. */
.done:not(.open) .eye-btn { opacity: .45; }
.done:not(.open) .eye-btn:hover { opacity: 1; }
.pair:not(.open):not(.done) .eye .look { animation: look 11s ease-in-out infinite; }
.pair:not(.open):not(.done) .eye-btn:hover .look { animation-play-state: paused; }
@keyframes look {
  0%, 12% { transform: translate(0, 0); }
  17%, 30% { transform: translate(-3.4px, .5px); }
  35%, 48% { transform: translate(3.4px, .5px); }
  53%, 62% { transform: translate(0, -1.6px); }
  67%, 100% { transform: translate(0, 0); }
}

/* The card folds down from the closed lid's corners: its top edge runs through them. */
.fold { align-self: stretch; display: grid; grid-template-rows: 0fr; margin-top: 0; visibility: hidden;
  transition: grid-template-rows ${OPEN}, margin-top ${OPEN}, visibility 0s linear .34s; }
.fold-in { overflow: hidden; min-height: 0; }
.open .fold { grid-template-rows: 1fr; margin-top: calc(-1 * (var(--eye-h) - var(--u) * ${CLOSED_CORNER_Y}) - ${LINE / 2}px); visibility: visible;
  transition: grid-template-rows .42s cubic-bezier(.3,.7,.2,1) .14s, margin-top .42s cubic-bezier(.3,.7,.2,1) .14s, visibility 0s; }
/* In the text, the card is the accent at low strength over whatever the page is. */
.sheet { position: relative; color: var(--ink); padding: calc(var(--u) * ${CLOSED_LASH_TIP - CLOSED_CORNER_Y} + 20px) 26px 22px;
  background: color-mix(in srgb, ${ACCENT} var(--wash), transparent); border-radius: ${RADIUS}px; margin: 0; }
.outline { position: absolute; inset: 0; overflow: visible; pointer-events: none; }
.outline path { fill: none; stroke: ${ACCENT}; stroke-width: ${LINE}; stroke-linecap: round; stroke-linejoin: round; stroke-dasharray: 1; stroke-dashoffset: 1;
  opacity: 0; transition: stroke-dashoffset .3s ease-in, opacity 0s linear .3s; }
.open .outline path { stroke-dashoffset: 0; opacity: 1; transition: stroke-dashoffset .55s cubic-bezier(.4,0,.2,1) .4s, opacity 0s linear .4s; }

/* Floating (word lookups): over the text, so the same tint is mixed with the page's colour to hide what's under it.
 * The eye sits on a pill of it until it opens into the card's top edge. */
.eb.floating { margin: 0; pointer-events: none; }
.floating .eye-btn, .floating.open .fold { pointer-events: auto; }
.floating .sheet, .floating .eye-btn::before { background: color-mix(in srgb, ${ACCENT} var(--wash), var(--page)); }
.floating .eye-btn::before { content: ""; position: absolute; inset: -7px -11px; z-index: -1; border-radius: 999px;
  box-shadow: 0 1px 6px rgba(0,0,0,.12); transition: opacity .2s ease .1s; }
.floating.open .eye-btn::before { opacity: 0; transition-delay: 0s; }
.floating .eye-btn { animation: pop .16s ease-out backwards; }
@keyframes pop { from { opacity: 0; transform: translateY(-3px) scale(.9); } }

@media (prefers-reduced-motion: reduce) {
  .pair .eye .look { animation: none !important; }
  .grow, .fold, .eye-btn, .eye .lid, .eye .lid-line, .eye .iris, .eye .lashes, .outline path { transition: none !important; }
}
`;
