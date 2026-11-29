/**
 * mnemo trial service. The extension talks to this Worker exactly like it talks to Anthropic (POST /v1/messages), with
 * its random install id as the API key. The Worker checks the free-trial budget, forwards the call to Claude (through
 * Runware or Anthropic) with mnemo's own key, and records what it cost. It stores no text: only usage counters.
 */

export interface Env {
  DB: D1Database;
  INSTALL_LIMITER?: RateLimit;
  UPSTREAM: string;
  TRIAL_USD: string;
  MONTHLY_BUDGET_USD: string;
  IP_DAILY_USD: string;
  RUNWARE_API_KEY?: string;
  ANTHROPIC_API_KEY?: string;
  /** Salt for hashing IP addresses. */
  IP_SALT?: string;
  /** Tests only: replaces the upstream URL. */
  UPSTREAM_URL?: string;
}

/** USD per million tokens: input, output, cache read, cache write. */
const PRICES: Record<string, { in: number; out: number; cacheRead: number; cacheWrite: number; runware: string }> = {
  "claude-haiku-5-5": { in: 0.1, out: 0.5, cacheRead: 0.01, cacheWrite: 0.125, runware: "anthropic:claude@haiku-5.5" },
  "claude-sonnet-5-5": { in: 2, out: 10, cacheRead: 0.2, cacheWrite: 2.5, runware: "anthropic:claude@sonnet-5.5" },
};
const MAX_TOKENS = 8000;
const MAX_BODY_BYTES = 200_000;
const INSTALL_ID = /^mi_[0-9a-f-]{36}$/;

export interface Usage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

export function costMicroUsd(model: string, u: Usage): number {
  const p = PRICES[model];
  if (!p) return 0;
  const usd =
    ((u.input_tokens ?? 0) * p.in + (u.output_tokens ?? 0) * p.out + (u.cache_read_input_tokens ?? 0) * p.cacheRead +
      (u.cache_creation_input_tokens ?? 0) * p.cacheWrite) / 1_000_000;
  return Math.ceil(usd * 1_000_000);
}

/** Usage counters. D1 in production; an in-memory version in tests. */
export interface Store {
  install(id: string): Promise<number>;
  ipDay(ipHash: string, day: string): Promise<number>;
  month(month: string): Promise<number>;
  record(id: string, ipHash: string, day: string, month: string, microUsd: number): Promise<void>;
}

export function d1Store(db: D1Database): Store {
  const one = async (sql: string, ...args: unknown[]) => (await db.prepare(sql).bind(...args).first<{ v: number }>())?.v ?? 0;
  return {
    install: (id) => one("SELECT micro_usd AS v FROM installs WHERE install_id = ?", id),
    ipDay: (ip, day) => one("SELECT micro_usd AS v FROM ip_days WHERE ip_hash = ? AND day = ?", ip, day),
    month: (m) => one("SELECT micro_usd AS v FROM months WHERE month = ?", m),
    async record(id, ip, day, month, micro) {
      const now = Date.now();
      await db.batch([
        db.prepare("INSERT INTO installs(install_id,micro_usd,calls,created_at,last_used_at) VALUES (?,?,1,?,?) ON CONFLICT(install_id) DO UPDATE SET micro_usd = micro_usd + excluded.micro_usd, calls = calls + 1, last_used_at = excluded.last_used_at").bind(id, micro, now, now),
        db.prepare("INSERT INTO ip_days(ip_hash,day,micro_usd) VALUES (?,?,?) ON CONFLICT(ip_hash,day) DO UPDATE SET micro_usd = micro_usd + excluded.micro_usd").bind(ip, day, micro),
        db.prepare("INSERT INTO months(month,micro_usd) VALUES (?,?) ON CONFLICT(month) DO UPDATE SET micro_usd = micro_usd + excluded.micro_usd").bind(month, micro),
        // Keep only recent per-IP rows.
        db.prepare("DELETE FROM ip_days WHERE day < ?").bind(new Date(now - 3 * 86_400_000).toISOString().slice(0, 10)),
      ]);
    },
  };
}

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, x-api-key, authorization, anthropic-version, anthropic-beta, anthropic-dangerous-direct-browser-access, x-stainless-arch, x-stainless-lang, x-stainless-os, x-stainless-package-version, x-stainless-retry-count, x-stainless-runtime, x-stainless-runtime-version, x-stainless-timeout",
  "Access-Control-Max-Age": "86400",
};

/** Errors in Anthropic's shape, so the SDK in the extension understands them. */
function error(status: number, type: string, message: string): Response {
  return Response.json({ type: "error", error: { type, message } }, { status, headers: CORS });
}

async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const usd = (s: string) => Math.round(Number(s) * 1_000_000);

export async function handle(request: Request, env: Env, store: Store, now = new Date()): Promise<Response> {
  const url = new URL(request.url);
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (url.pathname === "/health") return Response.json({ ok: true, service: "mnemo-trial" }, { headers: CORS });

  // The install id arrives as the API key: x-api-key, or "Authorization: Bearer" depending on the SDK version.
  const installId = request.headers.get("x-api-key") ?? request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!INSTALL_ID.test(installId)) return error(401, "authentication_error", "This is mnemo's trial service; it only accepts mnemo installs.");
  const trialLimit = usd(env.TRIAL_USD);

  if (url.pathname === "/v1/trial" && request.method === "GET") {
    return Response.json({ used: await store.install(installId), limit: trialLimit }, { headers: CORS });
  }
  if (url.pathname !== "/v1/messages" || request.method !== "POST") return error(404, "not_found_error", "Not found.");

  if (env.INSTALL_LIMITER && !(await env.INSTALL_LIMITER.limit({ key: installId })).success) {
    return error(429, "rate_limit_error", "Slow down a little and try again in a minute.");
  }
  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) return error(413, "request_too_large", "Request too large.");
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw);
  } catch {
    return error(400, "invalid_request_error", "Invalid JSON.");
  }
  const model = String(body.model ?? "");
  if (!PRICES[model]) return error(400, "invalid_request_error", `Model ${model} is not available on the mnemo trial.`);

  const day = now.toISOString().slice(0, 10);
  const month = day.slice(0, 7);
  const ipHash = await sha256(`${env.IP_SALT ?? ""}:${request.headers.get("CF-Connecting-IP") ?? "local"}`);
  const [used, ipUsed, monthUsed] = await Promise.all([store.install(installId), store.ipDay(ipHash, day), store.month(month)]);
  if (used >= trialLimit) return error(402, "trial_exhausted", "Your free mnemo trial is used up. Add your own Anthropic key in Settings to keep going.");
  if (ipUsed >= usd(env.IP_DAILY_USD)) return error(402, "trial_exhausted", "The free trial limit for today is reached. Add your own Anthropic key in Settings, or try again tomorrow.");
  if (monthUsed >= usd(env.MONTHLY_BUDGET_USD)) return error(503, "overloaded_error", "mnemo's free trial is resting for this month. Add your own Anthropic key in Settings to keep going.");

  // Forward only what mnemo uses; no betas, no tools, bounded output.
  const forward: Record<string, unknown> = {
    model, max_tokens: Math.min(Number(body.max_tokens) || 1024, MAX_TOKENS),
    system: body.system, messages: body.messages, output_config: body.output_config,
  };
  let upstream: Response;
  try {
    if (env.UPSTREAM === "anthropic") {
      if (!env.ANTHROPIC_API_KEY) return error(500, "api_error", "Trial service is not configured.");
      upstream = await fetch(env.UPSTREAM_URL ?? "https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
        body: JSON.stringify(forward),
      });
    } else {
      if (!env.RUNWARE_API_KEY) return error(500, "api_error", "Trial service is not configured.");
      upstream = await fetch(env.UPSTREAM_URL ?? "https://api.runware.ai/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${env.RUNWARE_API_KEY}`, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({ ...forward, model: PRICES[model].runware }),
      });
    }
  } catch {
    return error(502, "api_error", "Couldn't reach Claude. Try again.");
  }
  const text = await upstream.text();
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(text);
  } catch {
    return error(502, "api_error", "Claude returned an unreadable response. Try again.");
  }
  if (!upstream.ok) {
    // Don't pass through upstream auth errors: the extension would think the reader's own key is wrong.
    const status = upstream.status === 401 || upstream.status === 403 ? 502 : upstream.status;
    return error(status, "api_error", `Claude is unavailable right now (${upstream.status}). Try again.`);
  }
  const cost = costMicroUsd(model, (data.usage ?? {}) as Usage);
  await store.record(installId, ipHash, day, month, cost);
  return Response.json({ ...data, model }, { headers: CORS });
}

export default {
  fetch: (request: Request, env: Env) => handle(request, env, d1Store(env.DB)),
} satisfies ExportedHandler<Env>;
