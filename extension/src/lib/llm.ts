import Anthropic from "@anthropic-ai/sdk";
import { DEFAULT_LOCAL_URL, chatModels, ownAccount, pickModel, provider as providerInfo, type Provider, type ProviderId } from "./providers";
import { getSettings } from "./store";

/**
 * Every model call goes through here. With your own account, requests go straight from the browser to the provider
 * you chose: Anthropic and Runware through Anthropic's Messages API, the others through OpenAI's chat completions
 * API. The free trial goes through the mnemo Worker, which adds mnemo's key and counts usage.
 */

declare const MNEMO_WORKER_URL: string;

export type Purpose = "analysis" | "recall" | "lookup";

type Effort = "low" | "medium" | "high";
const HAIKU = "claude-haiku-5-5";
const RUNWARE_HAIKU = "anthropic:claude@haiku-5.5";

/** Everything runs on a small, fast model: short, frequent calls. */
export const ROUTES: Record<Purpose, { effort: Effort; maxTokens: number }> = {
  analysis: { effort: "low", maxTokens: 4000 },
  recall: { effort: "low", maxTokens: 3000 },
  lookup: { effort: "low", maxTokens: 3000 },
};
/** OpenAI-style models may think before they answer, and that counts against the limit. */
const OPENAI_MAX_TOKENS = 8000;

export type LlmErrorKind = "trial_exhausted" | "auth" | "rate" | "refusal" | "network" | "other";

export class LlmError extends Error {
  constructor(public kind: LlmErrorKind, message: string) {
    super(message);
  }
}

export const workerUrl = () => (typeof MNEMO_WORKER_URL === "string" && MNEMO_WORKER_URL) || "http://localhost:8787";

/** Where a call goes: the trial, or your own account with one provider. */
interface Target {
  trial: boolean;
  p: Provider;
  key: string;
  baseUrl: string;
  model: string;
}

function baseUrlOf(p: Provider, custom: string | null): string {
  return (p.id === "local" ? custom || DEFAULT_LOCAL_URL : (p.baseUrl ?? "")).replace(/\/+$/, "");
}

async function target(): Promise<Target> {
  const s = await getSettings();
  if (ownAccount(s)) {
    const p = providerInfo(s.apiProvider);
    return { trial: false, p, key: s.apiKey ?? "", baseUrl: baseUrlOf(p, s.baseUrl), model: s.model || p.fallbackModel };
  }
  return { trial: true, p: providerInfo("anthropic"), key: s.installId, baseUrl: workerUrl(), model: HAIKU };
}

function anthropicClient(t: Pick<Target, "trial" | "p" | "key" | "baseUrl">, maxRetries = 2): Anthropic {
  if (t.trial) return new Anthropic({ apiKey: t.key, baseURL: t.baseUrl, dangerouslyAllowBrowser: true, maxRetries: 1 });
  if (t.p.id === "runware") return new Anthropic({ authToken: t.key, baseURL: t.baseUrl, dangerouslyAllowBrowser: true, maxRetries });
  return new Anthropic({ apiKey: t.key, dangerouslyAllowBrowser: true, maxRetries });
}

const who = (t: Pick<Target, "trial" | "p">) => (t.trial ? "mnemo's trial service" : t.p.name);

function mapAnthropicError(e: unknown, t: Target): LlmError {
  if (e instanceof LlmError) return e;
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) {
    return new LlmError("auth", t.trial ? "mnemo's trial service rejected this install." : `Your ${t.p.name} key was not accepted. Check it in mnemo's Settings.`);
  }
  if (e instanceof Anthropic.NotFoundError && !t.trial) {
    return new LlmError("other", `${t.p.name} doesn't offer the model “${t.model}” to this key. Pick another in mnemo's Settings.`);
  }
  if (e instanceof Anthropic.RateLimitError) return new LlmError("rate", "Too many requests right now. Try again in a minute.");
  if (e instanceof Anthropic.APIError && e.status === 402) {
    return t.trial
      ? new LlmError("trial_exhausted", "Your free mnemo trial is used up. Connect your own AI account in Settings to keep going.")
      : new LlmError("other", `Your ${t.p.name} account could not cover this request. Check its credits and billing.`);
  }
  if (e instanceof Anthropic.APIConnectionError) return new LlmError("network", `Can't reach ${who(t)}. Are you online?`);
  if (e instanceof Anthropic.APIError) return new LlmError("other", `${t.trial ? "Claude" : t.p.name} returned an error (${e.status ?? "?"}). Try again.`);
  return new LlmError("other", (e as Error)?.message || "Something went wrong.");
}

/** One structured-output call: the response matches the JSON schema. */
export async function structured<T>(purpose: Purpose, system: string, prompt: string, schema: Record<string, unknown>): Promise<T> {
  const t = await target();
  if (t.p.api === "openai") return chatJson<T>(t, system, prompt, schema);

  const route = ROUTES[purpose];
  // Effort is a setting of mnemo's default models; an older model picked by hand may not take it.
  const usesDefault = t.trial || t.model === HAIKU || t.model === RUNWARE_HAIKU;
  const body = {
    model: t.model,
    max_tokens: route.maxTokens,
    system: [{ type: "text" as const, text: system, cache_control: { type: "ephemeral" as const } }],
    messages: [{ role: "user" as const, content: prompt }],
    output_config: { ...(usesDefault ? { effort: route.effort } : {}), format: { type: "json_schema" as const, schema } },
  };
  let response: { stop_reason: string | null; content: { type: string; text?: string }[] };
  try {
    response = await anthropicClient(t).messages.create(body);
  } catch (e) {
    throw mapAnthropicError(e, t);
  }
  if (response.stop_reason === "refusal") throw new LlmError("refusal", "The model declined to process this text.");
  if (response.stop_reason === "max_tokens") throw new LlmError("other", "The answer got cut off. Try again.");
  return parseJson<T>(response.content.flatMap((b) => (b.type === "text" && b.text ? [b.text] : [])).join(""));
}

/** JSON out of a model's reply, allowing for a code fence or a sentence around it. */
function parseJson<T>(text: string): T {
  const body = text.replace(/^\s*```(?:json)?\s*/i, "").replace(/\s*```\s*$/, "");
  try {
    return JSON.parse(body) as T;
  } catch {
    const start = body.indexOf("{");
    const end = body.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(body.slice(start, end + 1)) as T;
      } catch {
        /* fall through */
      }
    }
    throw new LlmError("other", "The model's answer could not be read. Try again, or pick another model in Settings.");
  }
}

function headers(t: Pick<Target, "p" | "key">): Record<string, string> {
  const h: Record<string, string> = { "content-type": "application/json" };
  if (t.key) h.authorization = `Bearer ${t.key}`;
  if (t.p.id === "openrouter") h["x-title"] = "mnemo";
  return h;
}

async function request(t: Pick<Target, "p" | "key" | "baseUrl">, path: string, init: { method: "GET" } | { method: "POST"; body: unknown }) {
  try {
    return await fetch(`${t.baseUrl}${path}`, {
      method: init.method,
      headers: headers(t),
      body: init.method === "POST" ? JSON.stringify(init.body) : undefined,
    });
  } catch {
    throw new LlmError(
      "network",
      t.p.id === "local" ? `Can't reach ${t.baseUrl}. Is Ollama or LM Studio running?` : `Can't reach ${t.p.name}. Are you online?`,
    );
  }
}

async function errorFor(res: Response, t: Pick<Target, "p" | "model">): Promise<LlmError> {
  let detail = "";
  try {
    const j = (await res.json()) as { error?: { message?: string } | string; message?: string };
    detail = (typeof j.error === "string" ? j.error : j.error?.message) ?? j.message ?? "";
  } catch {
    /* no JSON body */
  }
  const name = t.p.name;
  if (res.status === 401) return new LlmError("auth", `Your ${name} key was not accepted. Check it in mnemo's Settings.`);
  if (res.status === 403) {
    return t.p.id === "local"
      ? new LlmError("auth", "The local server refused mnemo. For Ollama, set OLLAMA_ORIGINS to moz-extension://* and restart it.")
      : new LlmError("auth", `${name} refused this key${detail ? `: ${detail}` : "."}`);
  }
  if (res.status === 402) return new LlmError("other", `Your ${name} account could not cover this request. Check its credits and billing.`);
  if (res.status === 404) return new LlmError("other", `${name} doesn't offer the model “${t.model}”. Pick another in mnemo's Settings.`);
  if (res.status === 429) return new LlmError("rate", `${name} says there are too many requests right now. Try again in a minute.`);
  return new LlmError("other", `${name} returned an error (${res.status})${detail ? `: ${detail}` : ". Try again."}`);
}

interface ChatReply {
  choices?: { finish_reason?: string; message?: { content?: string | null; refusal?: string | null } }[];
}

/**
 * OpenAI-style chat completion that must come back as JSON matching the schema. Models that can't take a schema
 * get one retry in plain JSON mode, with the schema spelled out in the instructions instead.
 */
async function chatJson<T>(t: Target, system: string, prompt: string, schema: Record<string, unknown>): Promise<T> {
  if (!t.model) throw new LlmError("other", "Pick a model for your local server in mnemo's Settings.");
  const body = (format: "schema" | "json") => ({
    model: t.model,
    messages: [
      { role: "system", content: format === "schema" ? system : `${system}\n\nReply with only a JSON object that matches this JSON schema:\n${JSON.stringify(schema)}` },
      { role: "user", content: prompt },
    ],
    response_format: format === "schema" ? { type: "json_schema", json_schema: { name: "mnemo", strict: true, schema } } : { type: "json_object" },
    ...(t.p.id === "openai" ? { max_completion_tokens: OPENAI_MAX_TOKENS } : { max_tokens: OPENAI_MAX_TOKENS }),
    // OpenRouter: only send this to hosts that honour the JSON schema.
    ...(t.p.id === "openrouter" && format === "schema" ? { provider: { require_parameters: true } } : {}),
  });

  let res = await request(t, "/chat/completions", { method: "POST", body: body("schema") });
  if (res.status === 400 || res.status === 422) res = await request(t, "/chat/completions", { method: "POST", body: body("json") });
  if (!res.ok) throw await errorFor(res, t);
  const reply = (await res.json()) as ChatReply;
  const choice = reply.choices?.[0];
  if (choice?.message?.refusal) throw new LlmError("refusal", "The model declined to process this text.");
  if (choice?.finish_reason === "length") throw new LlmError("other", "The answer got cut off. Try again.");
  return parseJson<T>(choice?.message?.content ?? "");
}

/** The account's text models, for the picker. Also proves the key works. */
async function listModels(t: Pick<Target, "trial" | "p" | "key" | "baseUrl" | "model">): Promise<string[]> {
  if (t.p.id === "runware") {
    // Runware's Anthropic-compatible API has no model list: check the key with a one-token request.
    await anthropicClient(t, 0).messages.create({ model: t.p.fallbackModel, max_tokens: 1, messages: [{ role: "user", content: "Reply with one character." }] });
    return ["anthropic:claude@haiku-5.5", "anthropic:claude@sonnet-5.5"];
  }
  if (t.p.api === "anthropic") {
    const page = await anthropicClient(t, 0).models.list({ limit: 100 });
    return chatModels(t.p, page.data.map((m) => m.id));
  }
  const res = await request(t, "/models", { method: "GET" });
  if (!res.ok) throw await errorFor(res, t);
  const json = (await res.json()) as { data?: { id: string; supported_parameters?: string[] }[]; models?: { name: string }[] };
  let items: { id: string; supported_parameters?: string[] }[] = json.data ?? (json.models ?? []).map((m) => ({ id: m.name }));
  // OpenRouter lists hundreds: keep the ones that can answer in a JSON schema.
  if (t.p.id === "openrouter") items = items.filter((m) => !m.supported_parameters || m.supported_parameters.includes("structured_outputs"));
  const ids = items.map((m) => m.id.replace(/^models\//, ""));
  // OpenRouter's list is public, so it doesn't prove the key: ask for the key's own details too.
  if (t.p.id === "openrouter") {
    const me = await request(t, "/key", { method: "GET" });
    if (!me.ok) throw await errorFor(me, t);
  }
  return chatModels(t.p, ids).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

/** Check a new account before saving it, and pick its default model. */
export async function connect(id: ProviderId, key: string, baseUrl: string | null): Promise<{ models: string[]; model: string }> {
  const p = providerInfo(id);
  const t = { trial: false, p, key, baseUrl: baseUrlOf(p, baseUrl), model: "" };
  let models: string[];
  try {
    models = await listModels(t);
  } catch (e) {
    throw p.api === "anthropic" ? mapAnthropicError(e, { ...t, model: p.fallbackModel }) : e;
  }
  if (p.id === "local" && !models.length) throw new LlmError("other", "The local server has no models yet. Download one (for example with “ollama pull”) and try again.");
  return { models, model: pickModel(p, models) };
}

/** The connected account's models, for the picker in Settings. */
export async function currentModels(): Promise<{ models: string[]; model: string }> {
  const t = await target();
  if (t.trial) return { models: [HAIKU], model: HAIKU };
  try {
    return { models: await listModels(t), model: t.model };
  } catch (e) {
    throw t.p.api === "anthropic" ? mapAnthropicError(e, t) : e;
  }
}
