/**
 * Optional: send what you were quizzed on to Stick (a separate memory/Telegram service you run yourself), so the same
 * questions come back later with spaced repetition. Nothing is sent unless you paste your Stick link in Settings.
 *
 * Stick is an MCP server; its private link is the credential. We call its `capture_interaction` tool with plain
 * JSON-RPC over HTTP. Captures are queued in storage and retried, so a flaky connection loses nothing.
 */

import { getConcepts, getPage, getSettings, normalizeUrl, updatePage, type PageRecord } from "./store";

const QUEUE_KEY = "stickQueue";
const MAX_QUEUED = 100;

export class StickError extends Error {}

/**
 * Accepts the MCP link Stick shows (https://<host>/mcp/<43-char key>) or the address of your Stick space page
 * (https://<host>/#<key>), which holds the same key. Returns the MCP link either way.
 */
export function validStickUrl(raw: string): string | null {
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "https:" && u.hostname !== "localhost") return null;
    const key = /^\/mcp\/([A-Za-z0-9_-]{43})$/.exec(u.pathname)?.[1] ?? (u.pathname === "/" ? /^#([A-Za-z0-9_-]{43})$/.exec(u.hash)?.[1] : undefined);
    return key ? `${u.origin}/mcp/${key}` : null;
  } catch {
    return null;
  }
}

let rpcId = 0;
export async function callStick(url: string, name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-06-18" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method: "tools/call", params: { name, arguments: args } }),
    });
  } catch {
    throw new StickError("Couldn't reach Stick. Check your connection.");
  }
  if (res.status === 404) throw new StickError("Stick doesn't know this link. Copy it again from your Stick space.");
  if (!res.ok) throw new StickError(`Stick answered ${res.status}.`);
  const text = await res.text();
  // Responses are JSON or a single SSE "data:" event, depending on the server mode.
  const json = text.trimStart().startsWith("{") ? text : (/^data: (.*)$/m.exec(text)?.[1] ?? "");
  let msg: { result?: { content?: { text?: string }[]; isError?: boolean }; error?: { message?: string } };
  try {
    msg = JSON.parse(json);
  } catch {
    throw new StickError("Stick sent something mnemo didn't understand.");
  }
  if (msg.error) throw new StickError(msg.error.message ?? "Stick refused the request.");
  const body = JSON.parse(msg.result?.content?.[0]?.text ?? "{}") as Record<string, unknown>;
  if (msg.result?.isError) throw new StickError(String(body.error ?? "Stick refused the request."));
  return body;
}

/** Used by Settings before saving a link. */
export async function checkStick(url: string): Promise<{ captureEnabled: boolean }> {
  const prefs = await callStick(url, "get_preferences", {});
  return { captureEnabled: prefs.capture_enabled !== false };
}

type Capture = Record<string, unknown> & { event_id: string };

async function queue(): Promise<Capture[]> {
  return ((await browser.storage.local.get(QUEUE_KEY))[QUEUE_KEY] as Capture[] | undefined) ?? [];
}

let flushing: Promise<void> | null = null;

/** Send everything queued. Network trouble keeps items for later; refusals (e.g. capture paused) drop them. */
export function flushStick(): Promise<void> {
  flushing ??= (async () => {
    try {
      const { stickUrl } = await getSettings();
      if (!stickUrl) return;
      for (const item of await queue()) {
        try {
          await callStick(stickUrl, "capture_interaction", item);
        } catch (e) {
          if (e instanceof StickError && /reach|answered 5|answered 429/.test(e.message)) return; // try again later
        }
        const rest = (await queue()).filter((q) => q.event_id !== item.event_id);
        await browser.storage.local.set({ [QUEUE_KEY]: rest });
      }
    } finally {
      flushing = null;
    }
  })();
  return flushing;
}

async function enqueue(capture: Capture): Promise<void> {
  if (!(await getSettings()).stickUrl) return;
  const q = (await queue()).filter((c) => c.event_id !== capture.event_id);
  q.push(capture);
  await browser.storage.local.set({ [QUEUE_KEY]: q.slice(-MAX_QUEUED) });
  await flushStick();
}

const importance = (n: number) => (n >= 0.7 ? "high" : n >= 0.4 ? "medium" : "low");
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function base(page: PageRecord) {
  const url = normalizeUrl(page.url);
  return {
    session_key: clip(`mnemo:${url}`, 120),
    session_title: clip(page.title || url, 200),
    source_agent: "mnemo",
    source_urls: /^https?:/.test(url) ? [url] : [],
    tags: ["mnemo", "reading"],
  };
}

function conceptInsights(page: PageRecord, positions: number[]) {
  return page.sections
    .filter((s) => positions.includes(s.position))
    .flatMap((s) => s.analysis?.concepts ?? [])
    .sort((a, b) => b.importance - a.importance)
    .slice(0, 5)
    .map((c) => ({ title: clip(c.name, 150), explanation: clip(c.definition, 1500), kind: "concept", importance: importance(c.importance) }));
}

/** A finished quiz: the questions exactly as shown, and whether you got each right. */
export async function captureQuiz(url: string, quizId: string): Promise<void> {
  const page = await getPage(url);
  const quiz = page?.quizzes.find((q) => q.id === quizId);
  if (!page || !quiz || quiz.items.some((i) => i.choice === null)) return;
  const right = quiz.items.filter((i) => i.choice === i.answerIndex).length;
  const headings = page.sections.filter((s) => quiz.positions.includes(s.position)).map((s) => s.heading);
  await enqueue({
    ...base(page),
    event_id: `quiz:${quiz.id}`,
    title: clip(`${quiz.scope === "page" ? "Quiz" : "Chapter quiz"}: ${page.title}`, 200),
    user_message: clip(`Read "${page.title}" with mnemo and took the ${quiz.scope} quiz.`, 2000),
    summary: clip(`Quiz on ${headings.join("; ") || page.title}. ${right} of ${quiz.items.length} right.`, 8000),
    insights: conceptInsights(page, quiz.positions),
    cards: quiz.items.slice(0, 5).map((i) => ({
      question: clip(i.question, 1000),
      expected_answer: clip(`${i.options[i.answerIndex]}. ${i.explanation}`, 3000),
      options: i.options.slice(0, 6).map((o) => clip(o, 300)),
      answer_index: i.answerIndex,
      initial_rating: i.choice === i.answerIndex ? "good" : "again",
    })),
  });
}

/** An applied question you answered in writing, with how the answer was graded. */
export async function captureApplied(url: string, id: string): Promise<void> {
  const page = await getPage(url);
  const a = page?.applied.find((x) => x.id === id);
  if (!page || !a || a.status !== "answered" || a.score === null) return;
  await enqueue({
    ...base(page),
    event_id: `applied:${a.id}`,
    title: clip(`Applied question: ${page.title}`, 200),
    user_message: clip(`Answered a longer question after reading "${page.title}" with mnemo.`, 2000),
    summary: clip(`${a.question}\n\nScored ${Math.round(a.score * 100)}%.`, 8000),
    insights: conceptInsights(page, a.positions),
    cards: [{
      question: clip(a.question, 1000),
      expected_answer: clip(a.keyPoints.map((k) => `- ${k}`).join("\n"), 3000),
      initial_rating: a.score >= 0.8 ? "good" : a.score >= 0.5 ? "hard" : "again",
    }],
  });
}

/** A word you selected and had explained. It becomes a card: what does it mean? */
export async function captureLookup(url: string, conceptId: string): Promise<void> {
  const page = await getPage(url);
  const c = (await getConcepts())[conceptId];
  const last = c?.lookups.at(-1);
  if (!page || !c || !last) return;
  await enqueue({
    ...base(page),
    event_id: `lookup:${c.id}:${normalizeUrl(url)}`.slice(0, 120),
    title: clip(`Looked up: ${c.name}`, 200),
    user_message: clip(`Didn't know "${last.selected}" while reading "${page.title}".`, 2000),
    summary: clip(last.explanation, 8000),
    insights: [{ title: clip(c.name, 150), explanation: clip(c.description, 1500), kind: "concept", importance: "medium" }],
    cards: [{ question: clip(`What does "${c.name}" mean?`, 1000), expected_answer: clip(`${c.description}\n\n${last.explanation}`, 3000) }],
  });
}

/** Short stable hash, so event ids stay under Stick's 120 characters whatever the URL. */
function hash(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

/** Recall questions you saved and haven't sent yet: one capture, a card each, answered with mnemo's own answer. */
export async function captureRecall(url: string, position: number): Promise<void> {
  if (!(await getSettings()).stickUrl) return;
  const page = await getPage(url);
  const s = page?.sections[position];
  if (!page || !s?.recall) return;
  const sent = s.sentRecall ?? [];
  const fresh = (s.savedRecall ?? []).filter((i) => !sent.includes(i) && s.recall![i]);
  if (!fresh.length) return;
  await enqueue({
    ...base(page),
    event_id: `recall:${hash(normalizeUrl(url))}:${position}:${fresh.join("-")}`,
    title: clip(`Recall: ${s.heading}`, 200),
    user_message: clip(`Saved recall questions on "${s.heading}" while reading "${page.title}" with mnemo.`, 2000),
    summary: clip(s.analysis?.summary || `Recall questions on "${s.heading}" from "${page.title}".`, 8000),
    insights: conceptInsights(page, [position]),
    cards: fresh.slice(0, 5).map((i) => ({ question: clip(s.recall![i].question, 1000), expected_answer: clip(s.recall![i].answer, 3000) })),
  });
  await updatePage(url, (p) => {
    const rec = p.sections[position];
    rec.sentRecall = [...new Set([...(rec.sentRecall ?? []), ...fresh])];
  });
}
