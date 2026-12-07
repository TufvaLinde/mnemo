import { useEffect, useState } from "react";
import { EYE_ICON, applyAccent } from "../lib/accent";
import { getConcepts, getPage, getSettings, pageKey, type ConceptRecord, type PageRecord, type Settings } from "../lib/store";
import type { BackgroundMessage, Broadcast, TabState } from "../messages";
import { ReadingView } from "./Reading";
import { SettingsView } from "./Settings";
import { VocabularyView } from "./Vocabulary";

export type View = "reading" | "vocabulary" | "settings";
const VIEWS: { id: View; label: string }[] = [
  { id: "reading", label: "Reading" },
  { id: "vocabulary", label: "Vocabulary" },
  { id: "settings", label: "Settings" },
];

export function send<T>(msg: BackgroundMessage): Promise<T> {
  return browser.runtime.sendMessage(msg) as Promise<T>;
}

/** Live view of mnemo's storage: re-reads when anything changes. */
function useStore(url: string | null) {
  const [page, setPage] = useState<PageRecord | null>(null);
  const [concepts, setConcepts] = useState<Record<string, ConceptRecord>>({});
  const [settings, setSettings] = useState<Settings | null>(null);
  useEffect(() => {
    const load = async () => {
      setPage(url ? ((await getPage(url)) ?? null) : null);
      setConcepts(await getConcepts());
      setSettings(await getSettings());
    };
    void load();
    const onChange = (changes: Record<string, unknown>) => {
      if ((url && pageKey(url) in changes) || "concepts" in changes || "settings" in changes) void load();
    };
    browser.storage.onChanged.addListener(onChange);
    return () => browser.storage.onChanged.removeListener(onChange);
  }, [url]);
  return { page, concepts, settings };
}

export function App({ initialView = "reading", standalone = false }: { initialView?: View; standalone?: boolean }) {
  const [tabId, setTabId] = useState<number | null>(null);
  const [host, setHost] = useState<string | null>(null);
  const [tab, setTab] = useState<TabState | null>(null);
  const [tabError, setTabError] = useState<string | null>(null);
  const [view, setView] = useState<View>(initialView);
  const { page, concepts, settings } = useStore(tab?.url ?? null);

  useEffect(() => applyAccent(document.documentElement, settings?.accent), [settings?.accent]);

  useEffect(() => {
    if (standalone) return;
    const refreshTab = async () => {
      const [active] = await browser.tabs.query({ active: true, currentWindow: true });
      if (active?.id === undefined) return;
      setTabId(active.id);
      setTabError(null);
      try {
        setHost(active.url ? new URL(active.url).hostname : null);
      } catch {
        setHost(null);
      }
      setTab(await send<TabState | null>({ type: "mnemo:get_state", tabId: active.id }));
    };
    const onUpdated = (_id: number, info: { status?: string; url?: string }) => {
      if (info.url || info.status === "complete") void refreshTab();
    };
    void refreshTab();
    browser.tabs.onActivated.addListener(refreshTab);
    browser.tabs.onUpdated.addListener(onUpdated);
    return () => {
      browser.tabs.onActivated.removeListener(refreshTab);
      browser.tabs.onUpdated.removeListener(onUpdated);
    };
  }, [standalone]);

  useEffect(() => {
    const onMessage = (raw: unknown) => {
      const msg = raw as Broadcast;
      const id = msg.type === "mnemo:state" ? msg.state.tabId : msg.tabId;
      if (id !== tabId) return;
      if (msg.type === "mnemo:state") {
        setTab({ ...msg.state });
        setTabError(null);
      } else if (msg.type === "mnemo:inactive") {
        setTab(null);
      } else if (msg.type === "mnemo:error") {
        setTabError(msg.message);
      }
    };
    browser.runtime.onMessage.addListener(onMessage);
    return () => browser.runtime.onMessage.removeListener(onMessage);
  }, [tabId]);

  if (standalone) {
    return (
      <div className="shell standalone">
        <header className="brand">
          <Wordmark />
        </header>
        <main className="content">
          <Guide />
          <h1 className="page-h">Settings</h1>
          {settings && <SettingsView settings={settings} detailed />}
        </main>
      </div>
    );
  }

  return (
    <div className="shell">
      <Header
        active={!!tab}
        progress={tab?.progress ?? 0}
        onToggle={tabId === null ? null : () => void send({ type: tab ? "mnemo:deactivate" : "mnemo:activate", tabId })}
      />
      <nav className="tabs">
        {VIEWS.map((v) => (
          <button key={v.id} className={view === v.id ? "tab on" : "tab"} onClick={() => setView(v.id)}>
            {v.label}
          </button>
        ))}
      </nav>
      <main className="content">
        {tab?.error && view !== "settings" && (
          <div className="error">
            {tab.error.message}{" "}
            <button className="link" onClick={() => setView("settings")}>
              Settings
            </button>
          </div>
        )}
        {view === "reading" &&
          (tab ? (
            <ReadingView
              tab={tab}
              page={page}
              host={host}
              onJump={(key) => tabId !== null && void send({ type: "mnemo:scroll_to", tabId, key })}
              onDisableSite={() => tabId !== null && host && void send({ type: "mnemo:disable_site", tabId, host })}
            />
          ) : (
            <Inactive error={tabError} onActivate={() => tabId !== null && void send({ type: "mnemo:activate", tabId })} />
          ))}
        {view === "vocabulary" && <VocabularyView concepts={concepts} page={tab ? page : null} />}
        {view === "settings" && settings && <SettingsView settings={settings} />}
      </main>
    </div>
  );
}

/** No wordmark: Firefox already names the sidebar. The switch turns mnemo on or off for this page. */
function Header({ active, progress, onToggle }: { active: boolean; progress: number; onToggle: (() => void) | null }) {
  return (
    <header className="top">
      <div className="progress" aria-hidden>
        <div style={{ width: `${Math.round(progress * 100)}%` }} />
      </div>
      <button
        role="switch"
        aria-checked={active}
        aria-label="mnemo on this page"
        title={active ? "Stop mnemo on this page" : "Start mnemo on this page"}
        className={active ? "power on" : "power"}
        disabled={!onToggle}
        onClick={() => onToggle?.()}
      >
        <span className="knob" aria-hidden />
        {active ? "on" : "off"}
      </button>
    </header>
  );
}

function Inactive({ error, onActivate }: { error: string | null; onActivate: () => void }) {
  return (
    <div className="empty">
      <p className="lead">Not running on this page.</p>
      <button className="primary" onClick={onActivate}>
        Start on this page
      </button>
      {error && <p className="error">{error}</p>}
    </div>
  );
}

function Wordmark() {
  return (
    <span className="wordmark">
      <span className="mark" aria-hidden dangerouslySetInnerHTML={{ __html: EYE_ICON }} />
      mnemo
    </span>
  );
}

/** The long explanation, shown on the options page only, so the sidebar can stay quiet. */
function Guide() {
  return (
    <section className="guide">
      <h1 className="page-h">How mnemo works</h1>
      <p>mnemo reads along with you and helps you keep what you read, by getting you to recall it.</p>
      <h3>Recall after each section</h3>
      <p>
        When you finish a section, an eye appears under it. Press it and the eye closes: the section blurs, and two or three questions
        about it fold out. Answer them in your head (there's nothing to type), then press the eye again to fold them away. Sections that are too short, or that have nothing worth remembering, don't get one.
      </p>
      <h3>Quizzes</h3>
      <p>
        At the end of long chapters and at the end of the page there's a bigger eye. It works the same way: press it and the chapter
        blurs while a short multiple-choice quiz folds out. Some quizzes end with a question you answer in writing, and Claude gives
        you feedback on it.
      </p>
      <h3>Words you don't know</h3>
      <p>
        Select a word or phrase and choose Explain. mnemo explains it in the context of the page, underlines it, and adds it to your
        vocabulary.
      </p>
      <h3>The panel</h3>
      <p>
        Open it with the toolbar button or Alt+Shift+M. <strong>Reading</strong> has a card for each recall and quiz on the page.
        Once you've opened one, its card shows the questions, and for a quiz how you answered. Click a card to jump to it.{" "}
        <strong>Vocabulary</strong> shows the key terms of the page you're on and every word you've looked up. <em>Solid</em> means
        you've shown you know a term, and a <em>gap</em> means a quiz showed you don't know it yet.
      </p>
    </section>
  );
}
