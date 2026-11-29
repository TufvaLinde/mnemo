import assert from "node:assert/strict";
import { test } from "node:test";
import { costMicroUsd, handle, type Env, type Store } from "../src/index.ts";

function memStore(): Store & { data: Map<string, number> } {
  const data = new Map<string, number>();
  const get = (k: string) => data.get(k) ?? 0;
  return {
    data,
    install: async (id) => get(`i:${id}`),
    ipDay: async (ip, day) => get(`ip:${ip}:${day}`),
    month: async (m) => get(`m:${m}`),
    async record(id, ip, day, month, micro) {
      for (const k of [`i:${id}`, `ip:${ip}:${day}`, `m:${month}`]) data.set(k, get(k) + micro);
    },
  };
}

const env = (over: Partial<Env> = {}): Env =>
  ({ DB: undefined as never, UPSTREAM: "runware", TRIAL_USD: "0.50", MONTHLY_BUDGET_USD: "20", IP_DAILY_USD: "1.00", RUNWARE_API_KEY: "rw", ...over }) as Env;
const ID = "mi_123e4567-e89b-12d3-a456-426614174000";

let upstreamCalls: { url: string; body: any; headers: Record<string, string> }[] = [];
function fakeUpstream(status = 200, usage = { input_tokens: 2000, output_tokens: 600 }) {
  upstreamCalls = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    upstreamCalls.push({ url, body: JSON.parse(String(init.body)), headers: init.headers as Record<string, string> });
    return new Response(JSON.stringify(status === 200
      ? { id: "m", type: "message", role: "assistant", model: "anthropic:claude@haiku-5.5", stop_reason: "end_turn", content: [{ type: "text", text: "{}" }], usage }
      : { error: { message: "nope" } }), { status });
  }) as typeof fetch;
}

const call = (body: object, headers: Record<string, string> = { "x-api-key": ID }) =>
  new Request("https://trial.test/v1/messages", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
const haiku = { model: "claude-haiku-5-5", max_tokens: 50000, system: "s", messages: [{ role: "user", content: "hi" }], output_config: { effort: "low" }, betas: ["x"], tools: [{}] };

test("cost follows the published per-token prices", () => {
  assert.equal(costMicroUsd("claude-haiku-5-5", { input_tokens: 1_000_000, output_tokens: 1_000_000 }), 600_000);
  assert.equal(costMicroUsd("claude-sonnet-5-5", { input_tokens: 1000, output_tokens: 1000 }), 12_000);
});

test("proxies to Runware with mnemo's key, maps the model, strips extras and records cost", async () => {
  fakeUpstream();
  const store = memStore();
  const r = await handle(call(haiku), env(), store);
  assert.equal(r.status, 200);
  const data = await r.json() as any;
  assert.equal(data.model, "claude-haiku-5-5");
  const up = upstreamCalls[0];
  assert.equal(up.url, "https://api.runware.ai/v1/messages");
  assert.equal(up.headers.authorization, "Bearer rw");
  assert.equal(up.body.model, "anthropic:claude@haiku-5.5");
  assert.equal(up.body.max_tokens, 8000);
  assert.equal(up.body.betas, undefined);
  assert.equal(up.body.tools, undefined);
  assert.deepEqual(up.body.output_config, { effort: "low" });
  assert.equal(store.data.get(`i:${ID}`), costMicroUsd("claude-haiku-5-5", { input_tokens: 2000, output_tokens: 600 }));
  const trial = await (await handle(new Request("https://trial.test/v1/trial", { headers: { "x-api-key": ID } }), env(), store)).json() as any;
  assert.deepEqual(trial, { used: 500, limit: 500_000 });
});

test("accepts the install id as a bearer token too", async () => {
  fakeUpstream();
  const r = await handle(call(haiku, { authorization: `Bearer ${ID}` }), env(), memStore());
  assert.equal(r.status, 200);
});

test("anthropic upstream uses x-api-key and the plain model id", async () => {
  fakeUpstream();
  await handle(call(haiku), env({ UPSTREAM: "anthropic", ANTHROPIC_API_KEY: "sk" }), memStore());
  assert.equal(upstreamCalls[0].url, "https://api.anthropic.com/v1/messages");
  assert.equal(upstreamCalls[0].headers["x-api-key"], "sk");
  assert.equal(upstreamCalls[0].body.model, "claude-haiku-5-5");
});

test("rejects bad installs, other models and exhausted budgets in Anthropic's error shape", async () => {
  fakeUpstream();
  const store = memStore();
  assert.equal((await handle(call(haiku, { "x-api-key": "sk-ant-real-key" }), env(), store)).status, 401);
  const wrong = await handle(call({ ...haiku, model: "claude-opus-5-5" }), env(), store);
  assert.equal(wrong.status, 400);
  assert.equal(((await wrong.json()) as any).type, "error");

  store.data.set(`i:${ID}`, 500_000);
  const out = await handle(call(haiku), env(), store);
  assert.equal(out.status, 402);
  assert.equal(((await out.json()) as any).error.type, "trial_exhausted");

  const other = "mi_223e4567-e89b-12d3-a456-426614174000";
  const month = new Date().toISOString().slice(0, 7);
  store.data.set(`m:${month}`, 20_000_000);
  assert.equal((await handle(call(haiku, { "x-api-key": other }), env(), store)).status, 503);
  assert.equal(upstreamCalls.length, 0);
});

test("per-IP daily cap stops trial farming across installs", async () => {
  fakeUpstream(200, { input_tokens: 0, output_tokens: 2_000_000 }); // $1.00 on Haiku
  const store = memStore();
  const req = (id: string) => call(haiku, { "x-api-key": id, "CF-Connecting-IP": "1.2.3.4" });
  assert.equal((await handle(req(ID), env(), store)).status, 200);
  const r = await handle(req("mi_323e4567-e89b-12d3-a456-426614174000"), env(), store);
  assert.equal(r.status, 402);
  assert.ok(![...store.data.keys()].some((k) => k.includes("1.2.3.4")), "IP addresses are stored hashed");
});

test("upstream auth failures don't look like the reader's key being wrong", async () => {
  fakeUpstream(401);
  const r = await handle(call(haiku), env(), memStore());
  assert.equal(r.status, 502);
});
