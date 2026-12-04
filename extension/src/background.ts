import * as brain from "./lib/brain";
import type { Article, ContentEvent, ContentRequest, Hello, LookupRef, PageMeta, Reply } from "./lib/contract";
import { LlmError, checkKey, workerUrl } from "./lib/llm";
import { getConcepts, getPage, getSettings, updatePage, updateSettings } from "./lib/store";
import { StickError, checkStick, flushStick, validStickUrl } from "./lib/stick";
import type { BackgroundMessage, Broadcast, TabState, TrialStatus } from "./messages";

/**
 * The background script holds the article text for each tab where mnemo is running (only in memory), runs the
 * model calls, and keeps the page and the panel in sync. Everything that persists lives in browser storage.
 */

interface Tab {
  state: TabState;
  article: Article;
}

const tabs = new Map<number, Tab>();
const progressTimers = new Map<number, number>();

function broadcast(msg: Broadcast) {
  browser.runtime.sendMessage(msg).catch(() => undefined);
}

function publish(tab: Tab) {
  if (tabs.get(tab.state.tabId) === tab) broadcast({ type: "mnemo:state", state: tab.state });
}

async function pushMeta(tab: Tab) {
  if (tabs.get(tab.state.tabId) !== tab) return;
  const page = await getPage(tab.article.url);
  if (!page) return;
  const concepts = await getConcepts();
  const lookups: LookupRef[] = page.lookups.map((l) => ({
    selected: l.selected,
    term: concepts[l.conceptId]?.name ?? l.selected,
    explanation: concepts[l.conceptId]?.lookups.at(-1)?.explanation ?? concepts[l.conceptId]?.description ?? "",
  }));
  const meta: PageMeta = {
    type: "mnemo:meta",
    sections: page.sections.map((s) => ({ position: s.position, testworthy: s.analysis ? s.analysis.testworthy : null, recalled: s.recalled })),
    lookups,
    error: tab.state.error,
  };
  browser.tabs.sendMessage(tab.state.tabId, meta).catch(() => undefined);
}

async function register(tabId: number, article: Article, auto: boolean) {
  const tab: Tab = {
    article,
    state: { tabId, url: article.url, title: article.title, auto, position: 0, progress: 0, completed: [], error: null },
  };
  tabs.set(tabId, tab);
  const page = await brain.ensurePage(article);
  tab.state.progress = page.progress;
  void browser.browserAction.setBadgeText({ tabId, text: "on" });
  void browser.browserAction.setBadgeBackgroundColor({ tabId, color: "#ff00ff" });
  void browser.browserAction.setTitle({ tabId, title: "mnemo: open or close the panel" });
  publish(tab);
  await pushMeta(tab);
}

function forget(tabId: number) {
  if (!tabs.has(tabId)) return;
  tabs.delete(tabId);
  window.clearTimeout(progressTimers.get(tabId));
  progressTimers.delete(tabId);
  void browser.browserAction.setBadgeText({ tabId, text: "" }).catch(() => undefined);
  void browser.browserAction.setTitle({ tabId, title: "mnemo: start on this page" }).catch(() => undefined);
  broadcast({ type: "mnemo:inactive", tabId });
}

/** Start mnemo on a tab by hand: the content script is normally already there; inject it if not. */
async function activate(tabId: number): Promise<boolean> {
  const send = () => browser.tabs.sendMessage(tabId, { type: "mnemo:start" }) as Promise<boolean>;
  try {
    if (await send()) return true;
  } catch {
    try {
      await browser.tabs.executeScript(tabId, { file: "content.js" });
      if (await send()) return true;
    } catch {
      /* not allowed on this page */
    }
  }
  broadcast({ type: "mnemo:error", tabId, message: "mnemo can't find article text on this page. It works on articles, docs and blog posts." });
  return false;
}

function setError(tab: Tab, e: unknown) {
  if (!(e instanceof LlmError)) return;
  if (e.kind === "trial_exhausted" || e.kind === "auth") {
    tab.state.error = { message: e.message, kind: e.kind };
    publish(tab);
  }
}

/** Analyse each section once it has been read: the cost follows what you actually read. */
async function onSectionComplete(tab: Tab, position: number) {
  const s = tab.article.sections[position];
  if (!s || s.content.length < 200) return;
  try {
    await brain.analyzeOnce(tab.article, position);
    if (tab.state.error) {
      tab.state.error = null;
      publish(tab);
    }
  } catch (e) {
    setError(tab, e);
  }
  await pushMeta(tab);
}

function scheduleProgress(tab: Tab) {
  window.clearTimeout(progressTimers.get(tab.state.tabId));
  progressTimers.set(
    tab.state.tabId,
    window.setTimeout(() => {
      void updatePage(tab.article.url, (p) => {
        p.progress = Math.max(p.progress, tab.state.progress);
        for (const i of tab.state.completed) if (p.sections[i]) p.sections[i].read = true;
      });
    }, 1500),
  );
}

async function handleRequest(tabId: number, req: ContentRequest): Promise<unknown> {
  if (req.type === "mnemo:hello") {
    const s = await getSettings();
    const host = new URL(req.url).hostname;
    return { auto: s.autoStart && !s.disabledSites.includes(host) } satisfies Hello;
  }
  if (req.type === "mnemo:open_settings") {
    await browser.runtime.openOptionsPage();
    return null;
  }
  const tab = tabs.get(tabId);
  if (!tab) throw new Error("mnemo is not running on this page. Click the toolbar button to start it.");
  const { article } = tab;
  try {
    switch (req.type) {
      case "mnemo:recall": {
        const out = await brain.recall(article, req.position);
        void pushMeta(tab);
        return out;
      }
      case "mnemo:recalled":
        await brain.markRecalled(article.url, req.position);
        return null;
      case "mnemo:recall_save":
        await brain.saveRecall(article.url, req.position, req.saved);
        return null;
      case "mnemo:quiz":
        return await brain.quiz(article, req.scope, req.positions, req.count);
      case "mnemo:quiz_answer":
        return await brain.answerQuiz(article.url, req.quizId, req.itemId, req.choice);
      case "mnemo:applied":
        return await brain.applied(article, req.positions);
      case "mnemo:applied_answer":
        return await brain.evaluateApplied(article, req.id, req.answer);
      case "mnemo:applied_skip":
        await brain.skipApplied(article.url, req.id);
        return null;
      case "mnemo:lookup": {
        const out = await brain.lookup(article, req.term, req.context);
        void pushMeta(tab);
        return out;
      }
    }
  } catch (e) {
    setError(tab, e);
    throw e;
  }
}

function reply<T>(p: Promise<T>): Promise<Reply<T>> {
  return p.then(
    (data) => ({ ok: true as const, data }),
    (e: unknown) => ({ ok: false as const, error: (e as Error)?.message || String(e), kind: e instanceof LlmError ? e.kind : undefined }),
  );
}

async function trialStatus(): Promise<TrialStatus> {
  const s = await getSettings();
  try {
    const r = await fetch(`${workerUrl()}/v1/trial`, { headers: { "x-api-key": s.installId } });
    if (!r.ok) return { ok: false, used: 0, limit: 0, message: `Trial service error (${r.status}).` };
    return { ok: true, ...((await r.json()) as { used: number; limit: number }) };
  } catch {
    return { ok: false, used: 0, limit: 0, message: "Can't reach mnemo's trial service." };
  }
}

browser.browserAction.onClicked.addListener((tab) => {
  if (tab.id === undefined) return;
  // When mnemo is running, the button opens and closes the panel; sidebarAction.toggle() must be called synchronously
  // inside the click handler. Otherwise the click starts mnemo on the page.
  if (tabs.has(tab.id)) void browser.sidebarAction.toggle();
  else void activate(tab.id);
});

browser.runtime.onMessage.addListener((raw: unknown, sender) => {
  const msg = raw as BackgroundMessage | ContentEvent | ContentRequest;
  // mnemo's own pages (the panel, and Settings when it opens in a tab) also have sender.tab; only content scripts
  // running on web pages go through the per-page routing below.
  const fromExtensionPage = sender.url?.startsWith(browser.runtime.getURL("")) ?? false;
  const tabId = fromExtensionPage ? undefined : sender.tab?.id;

  if (tabId !== undefined && sender.tab) {
    switch (msg.type) {
      case "mnemo:article":
        void register(tabId, msg.article, msg.auto);
        return;
      case "mnemo:stopped":
        forget(tabId);
        return;
      case "mnemo:progress": {
        const tab = tabs.get(tabId);
        if (tab) {
          Object.assign(tab.state, { position: msg.position, progress: msg.progress, completed: msg.completed });
          publish(tab);
          scheduleProgress(tab);
        }
        return;
      }
      case "mnemo:section_complete": {
        const tab = tabs.get(tabId);
        if (tab) void onSectionComplete(tab, msg.position);
        return;
      }
      default:
        if (msg.type.startsWith("mnemo:")) return reply(handleRequest(tabId, msg as ContentRequest));
        return;
    }
  }

  switch (msg.type) {
    case "mnemo:get_state":
      return Promise.resolve(tabs.get(msg.tabId)?.state ?? null);
    case "mnemo:activate":
      return activate(msg.tabId);
    case "mnemo:deactivate":
      return browser.tabs.sendMessage(msg.tabId, { type: "mnemo:stop" }).catch(() => forget(msg.tabId));
    case "mnemo:scroll_to":
      browser.tabs.sendMessage(msg.tabId, { type: "mnemo:scroll_to", position: msg.position }).catch(() => undefined);
      return;
    case "mnemo:disable_site":
      return getSettings().then(async (s) => {
        await updateSettings({ disabledSites: [...new Set([...s.disabledSites, msg.host])] });
        await browser.tabs.sendMessage(msg.tabId, { type: "mnemo:stop" }).catch(() => undefined);
        return true;
      });
    case "mnemo:check_key":
      return reply(checkKey(msg.key, msg.provider));
    case "mnemo:trial_status":
      return trialStatus();
    case "mnemo:connect_stick":
      return reply(connectStick(msg.url));
  }
  return;
});

browser.tabs.onRemoved.addListener((tabId) => forget(tabId));

/** Check a pasted Stick link really answers before saving it. */
async function connectStick(raw: string): Promise<{ captureEnabled: boolean }> {
  const url = validStickUrl(raw);
  if (!url) throw new StickError("That isn't a Stick MCP link. In your Stick space, copy the one under “MCP link for any compatible agent” (it contains /mcp/).");
  const status = await checkStick(url);
  await updateSettings({ stickUrl: url });
  void flushStick();
  return status;
}

// Anything that couldn't be sent to Stick last time goes out on startup.
void flushStick().catch(() => undefined);
