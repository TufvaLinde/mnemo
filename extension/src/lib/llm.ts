import Anthropic from "@anthropic-ai/sdk";
import { getSettings } from "./store";

/**
 * Every model call goes through here. With the reader's own Anthropic key the extension calls Anthropic directly;
 * on the free trial it calls the mnemo Worker, which speaks the same API, adds mnemo's key and counts usage.
 */

declare const MNEMO_WORKER_URL: string;

export type Purpose = "analysis" | "recall" | "quiz" | "applied" | "evaluate" | "lookup";

type Effort = "low" | "medium" | "high";
const HAIKU = "claude-haiku-5-5";
const SONNET = "claude-sonnet-5-5";

/** High-volume work on Haiku 5.5; the one longer question per chapter and its grading on Sonnet 5.5. */
export const ROUTES: Record<Purpose, { model: string; effort: Effort; maxTokens: number }> = {
  analysis: { model: HAIKU, effort: "low", maxTokens: 4000 },
  recall: { model: HAIKU, effort: "low", maxTokens: 3000 },
  lookup: { model: HAIKU, effort: "low", maxTokens: 3000 },
  quiz: { model: HAIKU, effort: "medium", maxTokens: 8000 },
  applied: { model: SONNET, effort: "medium", maxTokens: 8000 },
  evaluate: { model: SONNET, effort: "medium", maxTokens: 6000 },
};

export type LlmErrorKind = "trial_exhausted" | "auth" | "rate" | "refusal" | "network" | "other";

export class LlmError extends Error {
  constructor(public kind: LlmErrorKind, message: string) {
    super(message);
  }
}

export const workerUrl = () => (typeof MNEMO_WORKER_URL === "string" && MNEMO_WORKER_URL) || "http://localhost:8787";

async function client(): Promise<{ client: Anthropic; direct: boolean }> {
  const s = await getSettings();
  if (s.mode === "own" && s.apiKey) {
    return { client: new Anthropic({ apiKey: s.apiKey, dangerouslyAllowBrowser: true, maxRetries: 2 }), direct: true };
  }
  return {
    client: new Anthropic({ apiKey: s.installId, baseURL: workerUrl(), dangerouslyAllowBrowser: true, maxRetries: 1 }),
    direct: false,
  };
}

function mapError(e: unknown, direct: boolean): LlmError {
  if (e instanceof LlmError) return e;
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) {
    return new LlmError("auth", direct ? "Your Anthropic API key was not accepted. Check it in mnemo's Settings." : "mnemo's trial service rejected this install.");
  }
  if (e instanceof Anthropic.RateLimitError) {
    return new LlmError("rate", "Too many requests right now. Try again in a minute.");
  }
  if (e instanceof Anthropic.APIError && e.status === 402) {
    return new LlmError("trial_exhausted", "Your free mnemo trial is used up. Add your own Anthropic key in Settings to keep going.");
  }
  if (e instanceof Anthropic.APIConnectionError) {
    return new LlmError("network", direct ? "Can't reach Anthropic. Are you online?" : "Can't reach mnemo's trial service. Are you online?");
  }
  if (e instanceof Anthropic.APIError) return new LlmError("other", `Claude returned an error (${e.status ?? "?"}). Try again.`);
  return new LlmError("other", (e as Error)?.message || "Something went wrong.");
}

/** One structured-output call: the response is guaranteed to match the JSON schema. */
export async function structured<T>(purpose: Purpose, system: string, prompt: string, schema: Record<string, unknown>): Promise<T> {
  const route = ROUTES[purpose];
  const { client: c, direct } = await client();
  const body = {
    model: route.model,
    max_tokens: route.maxTokens,
    system: [{ type: "text" as const, text: system, cache_control: { type: "ephemeral" as const } }],
    messages: [{ role: "user" as const, content: prompt }],
    output_config: { effort: route.effort, format: { type: "json_schema" as const, schema } },
  };
  let response: { stop_reason: string | null; content: { type: string; text?: string }[] };
  try {
    // Server-side refusal fallback (Sonnet only, direct Anthropic calls): a declined request is retried on another
    // model inside the same call. The trial path goes through a reseller that may not support it, so it's off there.
    response =
      direct && route.model === SONNET
        ? await c.beta.messages.create({ ...body, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" })
        : await c.messages.create(body);
  } catch (e) {
    throw mapError(e, direct);
  }
  if (response.stop_reason === "refusal") throw new LlmError("refusal", "Claude declined to process this text.");
  if (response.stop_reason === "max_tokens") throw new LlmError("other", "The answer got cut off. Try again.");
  const text = response.content.flatMap((b) => (b.type === "text" && b.text ? [b.text] : [])).join("");
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new LlmError("other", "Claude's answer could not be read. Try again.");
  }
}

/** Cheap check that a pasted key works, before saving it. */
export async function checkKey(apiKey: string): Promise<void> {
  const c = new Anthropic({ apiKey, dangerouslyAllowBrowser: true, maxRetries: 0 });
  try {
    await c.models.retrieve(HAIKU);
  } catch (e) {
    throw mapError(e, true);
  }
}
