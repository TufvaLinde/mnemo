import Anthropic from "@anthropic-ai/sdk";
import { getSettings } from "./store";

/**
 * Every model call goes through here. A reader-owned Anthropic or Runware key is used directly;
 * the free trial goes through the mnemo Worker, which adds mnemo's key and counts usage.
 */

declare const MNEMO_WORKER_URL: string;

export type Purpose = "analysis" | "recall" | "quiz" | "applied" | "evaluate" | "lookup";

type Effort = "low" | "medium" | "high";
const HAIKU = "claude-haiku-5-5";
const SONNET = "claude-sonnet-5-5";
const RUNWARE_HAIKU = "anthropic:claude@haiku-5.5";
const RUNWARE_SONNET = "anthropic:claude@sonnet-5.5";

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

type Provider = "trial" | "anthropic" | "runware";

async function client(): Promise<{ client: Anthropic; provider: Provider }> {
  const s = await getSettings();
  if (s.mode === "own" && s.apiKey) {
    if (s.apiProvider === "runware") {
      return {
        client: new Anthropic({ authToken: s.apiKey, baseURL: "https://api.runware.ai", dangerouslyAllowBrowser: true, maxRetries: 2 }),
        provider: "runware",
      };
    }
    return { client: new Anthropic({ apiKey: s.apiKey, dangerouslyAllowBrowser: true, maxRetries: 2 }), provider: "anthropic" };
  }
  return {
    client: new Anthropic({ apiKey: s.installId, baseURL: workerUrl(), dangerouslyAllowBrowser: true, maxRetries: 1 }),
    provider: "trial",
  };
}

function mapError(e: unknown, provider: Provider): LlmError {
  if (e instanceof LlmError) return e;
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) {
    const where = provider === "runware" ? "Runware" : provider === "anthropic" ? "Anthropic" : "mnemo's trial service";
    return new LlmError("auth", provider === "trial" ? `${where} rejected this install.` : `Your ${where} key was not accepted. Check it in mnemo's Settings.`);
  }
  if (e instanceof Anthropic.RateLimitError) {
    return new LlmError("rate", "Too many requests right now. Try again in a minute.");
  }
  if (e instanceof Anthropic.APIError && e.status === 402) {
    return provider === "trial"
      ? new LlmError("trial_exhausted", "Your free mnemo trial is used up. Add your own Anthropic or Runware key in Settings to keep going.")
      : new LlmError("other", `Your ${provider === "runware" ? "Runware" : "Anthropic"} account could not cover this request. Check its credits and billing.`);
  }
  if (e instanceof Anthropic.APIConnectionError) {
    return new LlmError("network", provider === "trial" ? "Can't reach mnemo's trial service. Are you online?" : `Can't reach ${provider === "runware" ? "Runware" : "Anthropic"}. Are you online?`);
  }
  if (e instanceof Anthropic.APIError) return new LlmError("other", `${provider === "runware" ? "Runware" : "Claude"} returned an error (${e.status ?? "?"}). Try again.`);
  return new LlmError("other", (e as Error)?.message || "Something went wrong.");
}

/** One structured-output call: the response is guaranteed to match the JSON schema. */
export async function structured<T>(purpose: Purpose, system: string, prompt: string, schema: Record<string, unknown>): Promise<T> {
  const route = ROUTES[purpose];
  const { client: c, provider } = await client();
  const model = provider === "runware" ? (route.model === SONNET ? RUNWARE_SONNET : RUNWARE_HAIKU) : route.model;
  const body = {
    model,
    max_tokens: route.maxTokens,
    system: [{ type: "text" as const, text: system, cache_control: { type: "ephemeral" as const } }],
    messages: [{ role: "user" as const, content: prompt }],
    output_config: { effort: route.effort, format: { type: "json_schema" as const, schema } },
  };
  let response: { stop_reason: string | null; content: { type: string; text?: string }[] };
  try {
    // Anthropic's server-side refusal fallback applies only when calling Anthropic directly.
    response =
      provider === "anthropic" && route.model === SONNET
        ? await c.beta.messages.create({ ...body, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" })
        : await c.messages.create(body);
  } catch (e) {
    throw mapError(e, provider);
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
export async function checkKey(apiKey: string, provider: "anthropic" | "runware"): Promise<void> {
  const c = provider === "runware"
    ? new Anthropic({ authToken: apiKey, baseURL: "https://api.runware.ai", dangerouslyAllowBrowser: true, maxRetries: 0 })
    : new Anthropic({ apiKey, dangerouslyAllowBrowser: true, maxRetries: 0 });
  try {
    if (provider === "runware") {
      // Runware's compatible API has no need for a separate models endpoint; validate with a one-token request.
      await c.messages.create({ model: RUNWARE_HAIKU, max_tokens: 1, messages: [{ role: "user", content: "Reply with one character." }] });
    } else {
      await c.models.retrieve(HAIKU);
    }
  } catch (e) {
    throw mapError(e, provider);
  }
}
