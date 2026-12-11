import type { ContentEvent, ContentRequest, Reply } from "../lib/contract";
import type { LlmErrorKind } from "../lib/llm";
import { ACCENT } from "../lib/accent";

export { ACCENT };

export function send(event: ContentEvent) {
  browser.runtime.sendMessage(event).catch(() => undefined);
}

export class AskError extends Error {
  constructor(message: string, public kind?: LlmErrorKind) {
    super(message);
  }
}

export async function ask<T>(req: ContentRequest): Promise<T> {
  const r = (await browser.runtime.sendMessage(req)) as Reply<T> | undefined;
  if (!r) throw new AskError("mnemo is not running on this page any more. Click the toolbar icon to start it again.");
  if (!r.ok) throw new AskError(r.error, r.kind);
  return r.data;
}

/** An error line; when it's about the trial or the key, with a way to fix it. */
export function errorLine(e: unknown): HTMLElement {
  const err = e as AskError;
  const line = h("p", { class: "error", text: err.message || "Something went wrong." });
  if (err.kind === "trial_exhausted" || err.kind === "auth") {
    line.append(" ", h("button", { class: "link", text: "Open settings", on: { click: () => void ask({ type: "mnemo:open_settings" }) } }));
  }
  return line;
}

type Child = Node | string | null | undefined | false;
interface Props {
  class?: string;
  text?: string;
  attrs?: Record<string, string>;
  on?: Partial<Record<keyof HTMLElementEventMap, (e: Event) => void>>;
}

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props.class) el.className = props.class;
  if (props.text !== undefined) el.textContent = props.text;
  for (const [k, v] of Object.entries(props.attrs ?? {})) el.setAttribute(k, v);
  for (const [k, fn] of Object.entries(props.on ?? {})) if (fn) el.addEventListener(k, fn);
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

/** The quiz card's colours: a light tint of the accent for cards, a stronger one for rules and hover. */
export const TINT = `color-mix(in srgb, ${ACCENT} 11%, #fff)`;
const RULE = `color-mix(in srgb, ${ACCENT} 22%, #fff)`;
/** On the cards that fold out of the eye: see-through, so they sit on light and dark pages alike. */
const CARD_RULE = `color-mix(in srgb, ${ACCENT} 32%, transparent)`;

type Rgba = [number, number, number, number];

function parseColor(c: string): Rgba | null {
  const m = c.match(/rgba?\(([^)]+)\)/);
  if (!m) return null;
  const [r, g, b, a = 1] = m[1].split(/[\s,/]+/).filter(Boolean).map(parseFloat);
  return [r, g, b, a];
}

function luminance([r, g, b]: Rgba): number {
  const lin = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/**
 * How the page looks where mnemo puts something: the first solid background up the tree from `el` (else the page's),
 * and whether that's dark. A site's own dark mode counts, whatever the system setting. With no background anywhere,
 * light text gives a dark page away.
 */
export function pageLook(el: Element | null): { dark: boolean; bg: string } {
  for (let n: Element | null = el; n; n = n.parentElement) {
    const c = parseColor(getComputedStyle(n).backgroundColor);
    if (c && c[3] >= 0.5) return { dark: luminance(c) < 0.18, bg: `rgb(${c[0]}, ${c[1]}, ${c[2]})` };
  }
  const ink = parseColor(getComputedStyle(el ?? document.body).color);
  const dark = !!ink && luminance(ink) > 0.5;
  return { dark, bg: dark ? "#121212" : "#fff" };
}

export const CSS = `
:host { all: initial; }
* { box-sizing: border-box; }
.ui { font: 14px/1.45 "Helvetica Neue", Helvetica, Arial, sans-serif; color: #000; -webkit-font-smoothing: antialiased; text-align: left; }
.fixed { position: fixed; inset: 0; pointer-events: none; }
.fixed > * { pointer-events: auto; }
button { font: inherit; color: inherit; border-radius: 0; cursor: pointer; margin: 0; }
button:focus-visible, textarea:focus-visible { outline: 2px solid ${ACCENT}; outline-offset: 2px; }
p { margin: 0; }


@keyframes fade { from { opacity: 0; transform: translateY(-3px); } }
.label { font-size: 11px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; display: flex; align-items: center; gap: 7px; }
.dot { width: 9px; height: 9px; border-radius: 50%; background: ${ACCENT}; flex: none; }
.title { font-size: 17px; font-weight: 700; line-height: 1.25; margin: 8px 28px 14px 0; }
.prompts { margin: 0 0 14px; padding: 0; list-style: none; counter-reset: q; }
.prompts li { counter-increment: q; display: grid; grid-template-columns: 24px 1fr; padding: 9px 0; border-top: 1px solid #000; font-size: 15px; line-height: 1.35; }
.prompts li::before { content: counter(q); font-weight: 700; }
.hint { font-size: 12px; color: #555; }
.row { display: flex; gap: 10px; align-items: center; margin-top: 14px; flex-wrap: wrap; }
.btn { background: #000; color: #fff; border: 1px solid #000; border-radius: 999px; padding: 8px 18px; font-weight: 700; font-size: 13px; }
.btn.ghost { background: #fff; color: #000; }
.btn.ghost:hover:not(:disabled) { background: #000; color: #fff; }
.btn:disabled { opacity: .35; cursor: default; }
.link { background: none; border: 0; padding: 4px 0; font-size: 13px; text-decoration: underline; text-underline-offset: 3px; }
.link:hover { color: ${ACCENT}; }
.loading { color: #555; font-size: 14px; padding: 6px 0 4px; }
.loading::after { content: ""; animation: dots 1.2s steps(4) infinite; }
@keyframes dots { 0% { content: ""; } 25% { content: "."; } 50% { content: ".."; } 75% { content: "..."; } }
.error { border-left: 3px solid ${ACCENT}; padding: 2px 0 2px 10px; font-size: 13px; margin: 6px 0; }

.saved { margin-top: 14px; padding-top: 10px; border-top: 1px solid ${RULE}; font-size: 12px; display: flex; gap: 7px; align-items: center; }

.toast { position: fixed; right: 20px; bottom: 20px; width: 320px; background: #000; color: #fff; border-radius: 20px; padding: 14px 16px 14px; font-size: 13px; line-height: 1.45; animation: fade .2s ease-out both; cursor: pointer; }
.toast strong { display: flex; align-items: center; gap: 8px; margin-bottom: 4px; font-size: 14px; }

.backdrop { position: fixed; inset: 0; background: rgba(255,255,255,.9); display: flex; justify-content: center; align-items: flex-start; overflow-y: auto; padding: 7vh 16px 7vh; }
.dialog { position: relative; width: 100%; max-width: 600px; background: #fff; border: 1px solid #000; padding: 26px 32px 30px; animation: fade .18s ease-out both; }
.dialog .meta { display: flex; justify-content: space-between; align-items: center; margin-right: 30px; }
.counter { font-size: 12px; font-weight: 700; font-variant-numeric: tabular-nums; }
.bar { height: 2px; background: #e5e5e5; margin: 14px 0 0; }
.bar > div { height: 100%; background: #000; transition: width .3s; }
.q { font-size: 21px; font-weight: 700; line-height: 1.3; margin: 22px 0 20px; }
.opts { display: grid; }
.opt { display: grid; grid-template-columns: 28px 1fr; text-align: left; width: 100%; background: #fff; border: 1px solid #000; padding: 12px 14px; margin: 0 0 -1px; font-size: 15px; line-height: 1.35; }
.opt:hover:not(:disabled) { background: #f0f0f0; }
.opt:disabled { cursor: default; }
.opt .k { font-weight: 700; }
.opt.right { background: #000; color: #fff; }
.opt.wrong { text-decoration: line-through; text-decoration-color: ${ACCENT}; text-decoration-thickness: 2px; }
.opt.wrong .k { color: ${ACCENT}; text-decoration: none; }
.explain { margin-top: 18px; padding-left: 12px; border-left: 3px solid #000; font-size: 14px; line-height: 1.5; }
.explain.miss { border-left-color: ${ACCENT}; }
.explain strong { display: block; margin-bottom: 2px; }
.score { font-size: 64px; font-weight: 700; line-height: 1; letter-spacing: -.03em; margin: 18px 0 6px; }
.results { list-style: none; padding: 0; margin: 14px 0 0; }
.results li { display: grid; grid-template-columns: 22px 1fr; padding: 7px 0; border-top: 1px solid #e0e0e0; font-size: 13.5px; }
.results li .m { font-weight: 700; }
.results li.miss .m { color: ${ACCENT}; }
.applied { border-top: 1px solid #000; margin-top: 28px; padding-top: 20px; }
.applied + .applied { margin-top: 20px; }
.applied .q { margin: 10px 0 10px; font-size: 19px; }
.src { font-size: 12px; color: #555; margin-bottom: 12px; }
.badge { font-size: 10px; font-weight: 700; letter-spacing: .05em; text-transform: uppercase; border: 1px solid currentColor; padding: 0 4px; margin-right: 4px; }
textarea { width: 100%; min-height: 110px; border: 1px solid #000; border-radius: 0; padding: 10px 12px; font: 15px/1.5 "Helvetica Neue", Helvetica, Arial, sans-serif; color: #000; background: #fff; resize: vertical; }
.verdict { font-size: 17px; font-weight: 700; margin: 16px 0 6px; display: flex; align-items: center; gap: 8px; }
.points { list-style: none; padding: 0; margin: 10px 0 0; font-size: 13.5px; }
.points li { display: grid; grid-template-columns: 20px 1fr; padding: 3px 0; }
.points li.miss::before { content: "○"; color: ${ACCENT}; font-weight: 700; }
.points li.got::before { content: "✓"; font-weight: 700; }
`;

/** What goes inside the cards that fold out of the eye (see eyeblock.ts). */
export const BLOCK_CSS = `
.sheet .prompts { margin: 0; }
.sheet .prompts li:last-child { padding-bottom: 0; }
.sheet .prompts li { border-top: 1px solid ${CARD_RULE}; }
.sheet .prompts li:first-child { border-top: 0; padding-top: 0; }
.sheet .hint, .sheet .loading { color: var(--muted); }
.sheet .row { margin-top: 14px; }
.sheet .btn { border-radius: 999px; padding: 8px 18px; }
.sheet .btn.ghost { background: transparent; }
.sheet .bar { background: ${RULE}; border-radius: 2px; }
.sheet .bar > div { border-radius: 2px; }
.sheet .q { margin: 18px 0 16px; }
.sheet .opts { gap: 8px; }
.sheet .opt { margin: 0; border: 0; border-radius: 14px; background: #fff; }
.sheet .opt:hover:not(:disabled) { background: ${RULE}; }
.sheet .opt.right { background: #000; color: #fff; }
.sheet .results li { border-top-color: ${RULE}; }
.sheet .applied { border-top-color: ${RULE}; }
.sheet textarea { border: 0; border-radius: 14px; }
`;

/** A zero-size layer at the document origin; children are positioned in document coordinates and scroll with the page. */
export class Overlay {
  readonly host: HTMLElement;
  readonly shadow: ShadowRoot;
  readonly layer: HTMLElement;
  readonly fixed: HTMLElement;

  constructor() {
    this.host = document.createElement("mnemo-overlay");
    this.host.setAttribute("style", "all: initial; position: absolute; top: 0; left: 0; width: 0; height: 0; z-index: 2147483600;");
    this.shadow = this.host.attachShadow({ mode: "open" });
    this.layer = h("div", { class: "ui" });
    this.fixed = h("div", { class: "ui fixed" });
    this.shadow.append(h("style", { text: CSS }), this.layer, this.fixed);
    document.documentElement.append(this.host);
  }

  contains(e: Event) {
    return e.composedPath().includes(this.host);
  }

  destroy() {
    this.host.remove();
  }
}
