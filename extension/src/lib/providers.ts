/**
 * The AI services a reader can connect their own account to. Anthropic and Runware speak Anthropic's Messages API;
 * the rest speak OpenAI's chat completions API (OpenAI, Gemini's compatible endpoint, OpenRouter, and local servers
 * such as Ollama and LM Studio).
 */

export type ProviderId = "anthropic" | "openai" | "gemini" | "openrouter" | "local" | "runware";

export interface Provider {
  id: ProviderId;
  name: string;
  /** Short line under the dropdown. */
  blurb: string;
  api: "anthropic" | "openai";
  /** Fixed API address; local servers have an editable one instead. */
  baseUrl?: string;
  /** Where to get a key. */
  keyUrl?: string;
  keyPlaceholder?: string;
  /** Used when the account's model list can't be read. */
  fallbackModel: string;
  /** Model ids to prefer as the default, best first; within each, the newest version wins. */
  prefer: RegExp[];
}

export const PROVIDERS: Provider[] = [
  {
    id: "anthropic",
    name: "Anthropic",
    blurb: "Claude, which mnemo is written for.",
    api: "anthropic",
    keyUrl: "https://console.anthropic.com/settings/keys",
    keyPlaceholder: "Anthropic key sk-ant-…",
    fallbackModel: "claude-haiku-5-5",
    prefer: [/^claude-haiku-\d+-\d+$/, /^claude-haiku/, /^claude-sonnet/],
  },
  {
    id: "openai",
    name: "OpenAI",
    blurb: "GPT models.",
    api: "openai",
    baseUrl: "https://api.openai.com/v1",
    keyUrl: "https://platform.openai.com/api-keys",
    keyPlaceholder: "OpenAI key sk-…",
    fallbackModel: "gpt-5-mini",
    prefer: [/^gpt-[\d.]+-mini$/, /^gpt-[\d.]+-nano$/, /^gpt-[\d.]+$/],
  },
  {
    id: "gemini",
    name: "Google Gemini",
    blurb: "Has a free tier.",
    api: "openai",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    keyUrl: "https://aistudio.google.com/apikey",
    keyPlaceholder: "Gemini API key",
    fallbackModel: "gemini-2.5-flash",
    prefer: [/^gemini-[\d.]+-flash$/, /^gemini-[\d.]+-flash-lite$/, /^gemini-[\d.]+-flash/, /^gemini/],
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    blurb: "One key for Claude, GPT, Gemini and open models.",
    api: "openai",
    baseUrl: "https://openrouter.ai/api/v1",
    keyUrl: "https://openrouter.ai/settings/keys",
    keyPlaceholder: "OpenRouter key sk-or-…",
    fallbackModel: "openrouter/auto",
    prefer: [/^anthropic\/claude-haiku/, /^google\/gemini-[\d.]+-flash$/, /^openai\/gpt-[\d.]+-mini$/],
  },
  {
    id: "local",
    name: "Local (Ollama, LM Studio)",
    blurb: "Free, and nothing leaves your computer. Small models ask weaker questions.",
    api: "openai",
    fallbackModel: "",
    prefer: [/./],
  },
  {
    id: "runware",
    name: "Runware",
    blurb: "Claude, billed to your Runware balance.",
    api: "anthropic",
    baseUrl: "https://api.runware.ai",
    keyUrl: "https://my.runware.ai/keys",
    keyPlaceholder: "Runware API key",
    fallbackModel: "anthropic:claude@haiku-5.5",
    prefer: [/haiku/],
  },
];

/** Ollama's address; LM Studio's is http://localhost:1234/v1. */
export const DEFAULT_LOCAL_URL = "http://localhost:11434/v1";

export function provider(id: string | null | undefined): Provider {
  return PROVIDERS.find((p) => p.id === id) ?? PROVIDERS[0];
}

/** The provider's best fast model among the ones the account offers. */
export function pickModel(p: Provider, ids: string[]): string {
  const newestFirst = (a: string, b: string) => b.localeCompare(a, undefined, { numeric: true });
  for (const re of p.prefer) {
    const hits = ids.filter((id) => re.test(id)).sort(newestFirst);
    if (hits.length) return hits[0];
  }
  return ids[0] ?? p.fallbackModel;
}

/** Only models that write text: no embedding, speech, image or realtime models in the picker. */
export function chatModels(p: Provider, ids: string[]): string[] {
  const notChat = /(embed|audio|realtime|tts|transcribe|whisper|dall-e|image|moderation|davinci|babbage|search|computer-use|aqa|live)/i;
  const keep = ids.filter((id) => !notChat.test(id));
  if (p.id === "openai") return keep.filter((id) => /^(gpt-|o\d|chatgpt-)/.test(id));
  if (p.id === "gemini") return keep.filter((id) => /^gemini/.test(id));
  if (p.id === "anthropic") return keep.filter((id) => /^claude/.test(id));
  return keep;
}

/** Is a reader-owned account set up? Local servers need no key. */
export function ownAccount(s: { mode: string; apiKey: string | null; apiProvider: string }): boolean {
  return s.mode === "own" && (!!s.apiKey || s.apiProvider === "local");
}
