/**
 * The only thing mnemo stores is your settings (browser.storage.local). What it works out about a page lives in the
 * background script's memory while the tab is open, and is gone when you close it: remembering is your job.
 */

import { DEFAULT_ACCENT } from "./accent";
import type { ProviderId } from "./providers";

export interface Settings {
  mode: "trial" | "own";
  /** Provider for a reader-owned API key. Older installs default to Anthropic. */
  apiProvider: ProviderId;
  /** Local servers need none. */
  apiKey: string | null;
  /** The model to use with your own account; null means the provider's default. */
  model: string | null;
  /** Address of a local server (Ollama, LM Studio). */
  baseUrl: string | null;
  /** Random id for this install; the trial service counts usage against it. */
  installId: string;
  autoStart: boolean;
  disabledSites: string[];
  /** Accent colour for everything mnemo draws (hex). */
  accent: string;
  /** Blur a section's text while mnemo asks you about it, so you recall instead of rereading. */
  blurWhileAsked: boolean;
}

const DEFAULT_SETTINGS: Omit<Settings, "installId"> = { mode: "trial", apiProvider: "anthropic", apiKey: null, model: null, baseUrl: null, autoStart: true, disabledSites: [], accent: DEFAULT_ACCENT, blurWhileAsked: true };

// Serialise read-modify-write updates so concurrent analyses don't overwrite each other.
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const next = queue.then(fn, fn);
  queue = next.catch(() => undefined);
  return next;
}

async function get<T>(key: string): Promise<T | undefined> {
  return (await browser.storage.local.get(key))[key] as T | undefined;
}

export async function getSettings(): Promise<Settings> {
  const s = await get<Partial<Settings>>("settings");
  if (s?.installId) return { ...DEFAULT_SETTINGS, ...s } as Settings;
  return serial(async () => {
    const again = await get<Partial<Settings>>("settings");
    if (again?.installId) return { ...DEFAULT_SETTINGS, ...again } as Settings;
    const fresh: Settings = { ...DEFAULT_SETTINGS, ...again, installId: `mi_${crypto.randomUUID()}` };
    await browser.storage.local.set({ settings: fresh });
    return fresh;
  });
}

export function updateSettings(patch: Partial<Settings>): Promise<Settings> {
  return serial(async () => {
    // Read directly: getSettings() may itself queue a write, which would wait on this one forever.
    const current = await get<Partial<Settings>>("settings");
    const next = { ...DEFAULT_SETTINGS, ...current, installId: current?.installId ?? `mi_${crypto.randomUUID()}`, ...patch } as Settings;
    await browser.storage.local.set({ settings: next });
    return next;
  });
}

/**
 * Earlier versions kept reading history, vocabulary and an optional Stick link. mnemo now keeps nothing between visits,
 * so clear all of that once: only settings stay.
 */
export async function forgetStoredReading(): Promise<void> {
  const all = await browser.storage.local.get(null);
  const stale = Object.keys(all).filter((k) => k.startsWith("page:") || k === "concepts" || k === "stickQueue");
  if (stale.length) await browser.storage.local.remove(stale);
  const settings = all.settings as Record<string, unknown> | undefined;
  if (settings && "stickUrl" in settings) {
    const rest = { ...settings };
    delete rest.stickUrl;
    await browser.storage.local.set({ settings: rest });
  }
}
