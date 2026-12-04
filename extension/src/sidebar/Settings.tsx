import { useEffect, useState, type ReactNode } from "react";
import { ACCENT_PRESETS, DEFAULT_ACCENT, isHex } from "../lib/accent";
import type { Reply } from "../lib/contract";
import { updateSettings, type Settings } from "../lib/store";
import type { TrialStatus } from "../messages";
import { send } from "./App";

/**
 * One settings view, two depths: `detailed` is the options page (about:addons → mnemo → Preferences), where each
 * setting is explained. The sidebar shows the same controls with almost no words.
 */
export function SettingsView({ settings, detailed = false }: { settings: Settings; detailed?: boolean }) {
  const [trial, setTrial] = useState<TrialStatus | null>(null);
  const [key, setKey] = useState("");
  const [provider, setProvider] = useState<"anthropic" | "runware">(settings.apiProvider ?? "anthropic");
  const [editingKey, setEditingKey] = useState(settings.mode !== "own");
  const [keyState, setKeyState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const [erase, setErase] = useState(false);
  const [stick, setStick] = useState("");
  const [stickState, setStickState] = useState<{ busy: boolean; error: string | null; paused: boolean }>({ busy: false, error: null, paused: false });

  const connectStick = async () => {
    if (!stick.trim()) return;
    setStickState({ busy: true, error: null, paused: false });
    const r = await send<Reply<{ captureEnabled: boolean }>>({ type: "mnemo:connect_stick", url: stick.trim() });
    if (!r.ok) return setStickState({ busy: false, error: r.error, paused: false });
    setStick("");
    setStickState({ busy: false, error: null, paused: !r.data.captureEnabled });
  };

  useEffect(() => {
    if (settings.mode === "trial") void send<TrialStatus>({ type: "mnemo:trial_status" }).then(setTrial);
  }, [settings.mode]);

  useEffect(() => setProvider(settings.apiProvider ?? "anthropic"), [settings.apiProvider]);

  const saveKey = async () => {
    const k = key.trim();
    if (!k) return;
    setKeyState({ busy: true, error: null });
    const r = await send<Reply<unknown>>({ type: "mnemo:check_key", key: k, provider });
    if (!r.ok) {
      setKeyState({ busy: false, error: r.error });
      return;
    }
    await updateSettings({ mode: "own", apiProvider: provider, apiKey: k });
    setKey("");
    setEditingKey(false);
    setKeyState({ busy: false, error: null });
  };

  const eraseAll = async () => {
    if (!erase) {
      setErase(true);
      return;
    }
    const all = await browser.storage.local.get(null);
    await browser.storage.local.remove(Object.keys(all).filter((k) => k !== "settings" && k !== "introSeen"));
    setErase(false);
  };

  const trialLeft = trial?.ok ? `${Math.max(0, Math.round(100 * (1 - trial.used / Math.max(1, trial.limit))))}% of free trial left` : null;

  return (
    <div className={detailed ? "settings detailed" : "settings"}>
      <Section title="Accent colour" detailed={detailed} explain={EXPLAIN.accent}>
        <AccentPicker value={settings.accent} />
      </Section>

      <Section title="Questions" detailed={detailed} explain={EXPLAIN.blur}>
        <label className="check">
          <input type="checkbox" checked={settings.blurWhileAsked} onChange={(e) => void updateSettings({ blurWhileAsked: e.target.checked })} />
          Blur the text while you're asked about it
        </label>
      </Section>

      <Section title="Start" detailed={detailed} explain={EXPLAIN.start}>
        <label className="check">
          <input type="checkbox" checked={settings.autoStart} onChange={(e) => void updateSettings({ autoStart: e.target.checked })} />
          Start on articles automatically
        </label>
        {settings.disabledSites.length > 0 && (
          <ul className="sites">
            {settings.disabledSites.map((h) => (
              <li key={h}>
                <span>{h}</span>
                <button className="link" onClick={() => void updateSettings({ disabledSites: settings.disabledSites.filter((x) => x !== h) })}>
                  Allow
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="AI account" detailed={detailed} explain={EXPLAIN.ai}>
        {settings.mode === "own" && settings.apiKey && !editingKey ? (
          <div className="row between">
            <span className="small">Connected to {settings.apiProvider === "runware" ? "Runware" : "Anthropic"} · key …{settings.apiKey.slice(-4)}</span>
            <button className="link" onClick={() => setEditingKey(true)}>
              Change
            </button>
            <button className="link" onClick={() => void updateSettings({ mode: "trial", apiKey: null })}>
              Use trial
            </button>
          </div>
        ) : (
          <>
            {settings.mode === "trial" && <p className="small muted">{trial === null ? "Checking trial…" : (trialLeft ?? trial.message)}</p>}
            <div className="segmented provider-choice" role="group" aria-label="AI provider">
              <button className={provider === "anthropic" ? "on" : ""} onClick={() => setProvider("anthropic")}>Anthropic</button>
              <button className={provider === "runware" ? "on" : ""} onClick={() => setProvider("runware")}>Runware</button>
            </div>
            <div className="inline">
              <input
                type="password"
                value={key}
                autoComplete="off"
                spellCheck={false}
                placeholder={provider === "runware" ? "Runware API key" : "Anthropic key sk-ant-…"}
                aria-label={provider === "runware" ? "Runware API key" : "Anthropic API key"}
                onChange={(e) => setKey(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && void saveKey()}
              />
              <button className="ghost" onClick={() => void saveKey()} disabled={!key.trim() || keyState.busy}>
                {keyState.busy ? "…" : "Connect"}
              </button>
            </div>
            {keyState.error && <p className="error">{keyState.error}</p>}
            {settings.mode === "own" && <button className="link" onClick={() => { setEditingKey(false); setKey(""); }}>Cancel</button>}
          </>
        )}
      </Section>

      <Section title="Stick" detailed={detailed} explain={EXPLAIN.stick}>
        {settings.stickUrl ? (
          <>
            <div className="row between">
              <span className="small">Connected · {new URL(settings.stickUrl).host}</span>
              <button className="link" onClick={() => void updateSettings({ stickUrl: null })}>
                Disconnect
              </button>
            </div>
            {stickState.paused && <p className="error">Capture is paused in your Stick space.</p>}
          </>
        ) : (
          <>
            <div className="inline">
              <input
                type="password"
                value={stick}
                autoComplete="off"
                spellCheck={false}
                placeholder="Stick MCP link"
                aria-label="Stick MCP link"
                onChange={(e) => setStick(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && void connectStick()}
              />
              <button className="ghost" onClick={() => void connectStick()} disabled={!stick.trim() || stickState.busy}>
                {stickState.busy ? "…" : "Connect"}
              </button>
            </div>
            {stickState.error && <p className="error">{stickState.error}</p>}
          </>
        )}
      </Section>

      <Section title="Data" detailed={detailed} explain={EXPLAIN.data(settings)}>
        <button className="link" onClick={() => void eraseAll()}>
          {erase ? "Click again to erase everything" : "Erase everything mnemo remembers"}
        </button>
      </Section>

      {!detailed && (
        <button className="link more" onClick={() => void browser.runtime.openOptionsPage()}>
          How mnemo works and what each setting does →
        </button>
      )}
    </div>
  );
}

function Section({ title, detailed, explain, children }: { title: string; detailed: boolean; explain: ReactNode; children: ReactNode }) {
  return (
    <section>
      <h2>{title}</h2>
      {children}
      {detailed && <div className="explain">{explain}</div>}
    </section>
  );
}

function AccentPicker({ value }: { value: string }) {
  const current = isHex(value) ? value.toLowerCase() : DEFAULT_ACCENT;
  const custom = !ACCENT_PRESETS.some((p) => p.value === current);
  return (
    <div className="swatches" role="radiogroup" aria-label="Accent colour">
      {ACCENT_PRESETS.map((p) => (
        <button
          key={p.value}
          role="radio"
          aria-checked={p.value === current}
          aria-label={p.name}
          title={p.name}
          className={p.value === current ? "swatch on" : "swatch"}
          style={{ background: p.value }}
          onClick={() => void updateSettings({ accent: p.value })}
        />
      ))}
      <label className={custom ? "swatch custom on" : "swatch custom"} title="Custom colour" style={custom ? { background: current } : undefined}>
        <input type="color" value={current} aria-label="Custom colour" onChange={(e) => void updateSettings({ accent: e.target.value.toLowerCase() })} />
      </label>
    </div>
  );
}

const EXPLAIN = {
  accent: (
    <p>
      The colour of the recall mark, the underline on words you looked up, and mnemo's other highlights. The presets are all neons, so
      the recall blocks are hard to miss, and their faint tint behind cards keeps long reads calm. The last swatch picks any colour
      you like.
    </p>
  ),
  blur: (
    <p>
      When you press the eye under a section or a quiz, mnemo blurs the text you're being asked about, so you answer from memory
      instead of glancing back up. Fold the questions away and the text comes back. Turn this off to
      keep the text sharp.
    </p>
  ),
  start: (
    <>
      <p>
        When this is on, mnemo starts by itself on pages that look like articles: long text broken into sections by headings. It never
        starts on mail, chat, search, social feeds, shopping or document editors.
      </p>
      <p>
        You can always start it by hand from the toolbar button. To keep mnemo off one site, open the panel on that site and choose
        “Never start on …”. Those sites are listed here, and <em>Allow</em> lets mnemo start there again.
      </p>
    </>
  ),
  ai: (
    <>
      <p>
        mnemo uses Claude to write recall questions and quizzes and to explain words. Runware's Anthropic-compatible API lets you use
        your Runware balance for those calls.
      </p>
      <p>
        Choose Anthropic or Runware, then connect that account's API key. The key stays in this browser; mnemo sends requests directly
        to the provider you chose. You can also use mnemo's trial when its service is available.
      </p>
    </>
  ),
  stick: (
    <>
      <p>
        Optional. Stick brings back what you read later, with spaced repetition (for example, quiz questions on Telegram). When you
        connect it, quizzes you finish, written answers and words you look up are sent to your Stick space.
      </p>
      <p>
        To connect, open your Stick space and copy the link under “MCP link for any compatible agent”. It looks like
        https://…/mcp/…. Keep it private: anyone with the link can write to your space.
      </p>
    </>
  ),
  data: (s: Settings) => (
    <p>
      Your reading progress and vocabulary are stored only in this browser. mnemo never stores article text. To write questions, it
      sends the section you just read, the page title and related terms from your earlier reading to Claude (
      {s.mode === "own" ? `directly to ${s.apiProvider === "runware" ? "Runware" : "Anthropic"}` : "through the trial service"}).
      Words you select and answers you write are sent the same way. mnemo does not run in private windows.
      {s.stickUrl && " Quiz questions, your results and looked-up words also go to your Stick space."} Erasing clears your progress and
      vocabulary. It keeps your settings.
    </p>
  ),
};
