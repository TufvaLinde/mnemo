/**
 * Blurs the text you're being asked about, so you recall it instead of glancing back up. Several owners (a recall
 * card, a quiz) can blur at once; an element clears only when nobody needs it blurred any more.
 */

const BLUR = "blur(6px)";
const EASE = "filter .45s ease";

const owners = new Map<object, Element[]>();
const original = new WeakMap<HTMLElement, { filter: string; transition: string }>();
let enabled = true;

function wanted(el: Element) {
  for (const els of owners.values()) if (els.includes(el)) return true;
  return false;
}

function apply(el: Element) {
  const e = el as HTMLElement;
  if (!original.has(e)) original.set(e, { filter: e.style.filter, transition: e.style.transition });
  e.style.transition = EASE;
  e.style.filter = BLUR;
}

function clear(el: Element) {
  const e = el as HTMLElement;
  const o = original.get(e);
  if (!o) return;
  e.style.filter = o.filter;
  window.setTimeout(() => {
    if (wanted(e) && enabled) return;
    e.style.transition = o.transition;
    original.delete(e);
  }, 500);
}

export function blurFor(owner: object, els: Element[]) {
  owners.set(owner, els);
  if (enabled) els.forEach(apply);
}

export function unblurFor(owner: object) {
  const els = owners.get(owner);
  owners.delete(owner);
  els?.forEach((el) => !wanted(el) && clear(el));
}

export function setBlurEnabled(on: boolean) {
  if (on === enabled) return;
  enabled = on;
  for (const els of owners.values()) els.forEach(on ? apply : clear);
}

export function unblurAll() {
  const all = [...owners.values()].flat();
  owners.clear();
  all.forEach(clear);
}
