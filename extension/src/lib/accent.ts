/** mnemo's accent colour: one setting, used by the page UI and the sidebar through CSS variables. */

export const DEFAULT_ACCENT = "#00ffcc";

/** Full-strength neons only: their faint tints (the card backgrounds) are the pastels. Anything else goes through the custom picker. */
export const ACCENT_PRESETS: { name: string; value: string }[] = [
  { name: "Turquoise", value: "#00ffcc" },
  { name: "Magenta", value: "#ff00ff" },
  { name: "Acid lime", value: "#b6ff00" },
  { name: "Electric cyan", value: "#00e5ff" },
  { name: "Ultramarine", value: "#4400ff" },
];

/** CSS that reads the accent from the page (set by applyAccent), falling back to the default. */
export const ACCENT = `var(--mnemo-accent, ${DEFAULT_ACCENT})`;
/** Text/icon colour that stays legible on top of the accent. */
export const ON_ACCENT = "var(--mnemo-on-accent, #fff)";

export function isHex(v: string): boolean {
  return /^#[0-9a-f]{6}$/i.test(v);
}

/** Black or white, whichever reads better on the given colour. */
export function onAccent(hex: string): string {
  if (!isHex(hex)) return "#fff";
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.4 ? "#000" : "#fff";
}

export function applyAccent(el: HTMLElement, hex: string | undefined) {
  const c = hex && isHex(hex) ? hex : DEFAULT_ACCENT;
  el.style.setProperty("--mnemo-accent", c);
  el.style.setProperty("--mnemo-on-accent", onAccent(c));
}

export function clearAccent(el: HTMLElement) {
  el.style.removeProperty("--mnemo-accent");
  el.style.removeProperty("--mnemo-on-accent");
}


/** mnemo's mark: the open eye from the sketches (a flat lid over a big iris it partly covers). Animated version: page/eyeblock.ts. */
export const EYE_ICON = `<svg viewBox="0 0 32 24" width="100%" height="100%" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><defs><clipPath id="mnemo-mark-iris"><path d="M2.5 15.5C6.2 10.6 10.6 7.6 16 7.6S25.8 10.6 29.5 15.5V28H2.5Z"/></clipPath></defs><circle cx="16" cy="12.4" r="6.4" fill="currentColor" stroke="none" clip-path="url(#mnemo-mark-iris)"/><path d="M2.5 15.5C6.2 10.6 10.6 7.6 16 7.6S25.8 10.6 29.5 15.5"/></svg>`;
