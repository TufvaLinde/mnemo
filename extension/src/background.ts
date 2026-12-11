import * as brain from "./lib/brain";
import type { Article, ContentEvent, ContentRequest, Hello, PageMeta, Reply } from "./lib/contract";
import { DEFAULT_ACCENT, isHex, onAccent } from "./lib/accent";
import { LlmError, connect, currentModels, workerUrl } from "./lib/llm";
import { forgetStoredReading, getSettings, updateSettings } from "./lib/store";
import type { BackgroundMessage, Broadcast, TabState, TrialStatus } from "./messages";

/**
 * The background script holds each open article (text, analyses, recall questions, looked-up words) in memory only,
 * runs the model calls, and keeps the page and the panel in sync. Closing the tab or stopping mnemo forgets it all.
 */

interface Tab {
  state: TabState;
  session: brain.Session;
  /** Sections whose recall eye is on the page. */
  revealed: number[];
}

const tabs = new Map<number, Tab>();

function broadcast(msg: Broadcast) {
  browser.runtime.sendMessage(msg).catch(() => undefined);
}

/** Rebuild what the panel shows from the session, then send it. */
function publish(tab: Tab) {
  if (tabs.get(tab.state.tabId) !== tab) return;
  const { session } = tab;
  tab.state.recall = tab.revealed.map((p) => {
    const s = session.sections[p];
    return { position: p, heading: session.article.sections[p].heading, opened: s.recalled, questions: s.recalled ? (s.recall ?? []) : [] };
  });
  tab.state.lookedUp = session.lookups.map(({ term, definition, explanation }) => ({ term, definition, explanation }));
  tab.state.terms = brain.centralTerms(session);
  broadcast({ type: "mnemo:state", state: tab.state });
}

function pushMeta(tab: Tab) {
  if (tabs.get(tab.state.tabId) !== tab) return;
  const meta: PageMeta = {
    type: "mnemo:meta",
    sections: tab.session.sections.map((s, position) => ({ position, testworthy: s.analysis ? s.analysis.testworthy : null, recalled: s.recalled })),
    lookups: tab.session.lookups.map(({ selected, term, explanation }) => ({ selected, term, explanation })),
    error: tab.state.error,
  };
  browser.tabs.sendMessage(tab.state.tabId, meta).catch(() => undefined);
}

async function register(tabId: number, article: Article, auto: boolean) {
  const tab: Tab = {
    session: brain.newSession(article),
    revealed: [],
    state: {
      tabId, url: article.url, title: article.title, auto, position: 0, progress: 0, completed: [],
      outline: article.sections.map((s) => ({ position: s.position, heading: s.heading, level: s.level })),
      recall: [], lookedUp: [], terms: [], error: null,
    },
  };
  tabs.set(tabId, tab);
  const { accent } = await getSettings();
  const color = isHex(accent) ? accent : DEFAULT_ACCENT;
  void browser.browserAction.setBadgeText({ tabId, text: "on" });
  void browser.browserAction.setBadgeBackgroundColor({ tabId, color });
  void browser.browserAction.setBadgeTextColor({ tabId, color: onAccent(color) });
  void browser.browserAction.setTitle({ tabId, title: "mnemo: open or close the panel" });
  publish(tab);
  pushMeta(tab);
}

function forget(tabId: number) {
  if (!tabs.has(tabId)) return;
  tabs.delete(tabId);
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
  const s = tab.session.article.sections[position];
  if (!s || s.content.length < 200) return;
  try {
    await brain.analyzeOnce(tab.session, position);
    if (tab.state.error) tab.state.error = null;
  } catch (e) {
    setError(tab, e);
  }
  publish(tab);
  pushMeta(tab);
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
  const { session } = tab;
  try {
    switch (req.type) {
      case "mnemo:recall": {
        const out = await brain.recall(session, req.position);
        pushMeta(tab);
        return out;
      }
      case "mnemo:recalled":
        brain.markRecalled(session, req.position);
        publish(tab);
        return null;
      case "mnemo:lookup": {
        const out = await brain.lookup(session, req.term, req.context);
        publish(tab);
        pushMeta(tab);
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
        }
        return;
      }
      case "mnemo:revealed": {
        const tab = tabs.get(tabId);
        if (tab) {
          tab.revealed = msg.positions;
          publish(tab);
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
      browser.tabs.sendMessage(msg.tabId, { type: "mnemo:scroll_to", key: msg.key }).catch(() => undefined);
      return;
    case "mnemo:disable_site":
      return getSettings().then(async (s) => {
        await updateSettings({ disabledSites: [...new Set([...s.disabledSites, msg.host])] });
        await browser.tabs.sendMessage(msg.tabId, { type: "mnemo:stop" }).catch(() => undefined);
        return true;
      });
    case "mnemo:connect":
      return reply(connect(msg.provider, msg.key, msg.baseUrl));
    case "mnemo:list_models":
      return reply(currentModels());
    case "mnemo:trial_status":
      return trialStatus();
  }
  return;
});

browser.tabs.onRemoved.addListener((tabId) => forget(tabId));

// Earlier versions stored reading history, vocabulary and a Stick link. Clear them: mnemo keeps nothing now.
void forgetStoredReading().catch(() => undefined);
