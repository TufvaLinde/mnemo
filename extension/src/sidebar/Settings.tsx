import { useEffect, useState, type ReactNode } from "react";
import { ACCENT_PRESETS, DEFAULT_ACCENT, isHex } from "../lib/accent";
import type { Reply } from "../lib/contract";
import { DEFAULT_LOCAL_URL, PROVIDERS, ownAccount, provider as providerInfo, type ProviderId } from "../lib/providers";
import { updateSettings, type Settings } from "../lib/store";
import type { ModelList, TrialStatus } from "../messages";
import { send } from "./App";

/**
 * One settings view, two depths: `detailed` is the options page (about:addons → mnemo → Preferences), where each
 * setting is explained. The sidebar shows the same controls with almost no words.
 */
export function SettingsView({ settings, detailed = false }: { settings: Settings; detailed?: boolean }) {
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
        <AiAccount settings={settings} />
      </Section>

      <Section title="Data" detailed={detailed} explain={EXPLAIN.data(settings)}>
        <p className="small">Nothing is kept. Closing the tab forgets the page.</p>
      </Section>

      {!detailed && (
        <button className="link more" onClick={() => void browser.runtime.openOptionsPage()}>
          How mnemo works and what each setting does →
        </button>
      )}
    </div>
  );
}

/**
 * Your own AI account: pick a provider, paste its key (or a local server's address), and mnemo checks it and picks
 * the provider's fast model. Once connected, the model can be changed from the account's own list.
 */
function AiAccount({ settings }: { settings: Settings }) {
  const connected = ownAccount(settings);
  const [editing, setEditing] = useState(!connected);
  const [pid, setPid] = useState<ProviderId>(settings.apiProvider);
  const [key, setKey] = useState("");
  const [url, setUrl] = useState(settings.baseUrl ?? DEFAULT_LOCAL_URL);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [trial, setTrial] = useState<TrialStatus | null>(null);
  const [models, setModels] = useState<string[] | null>(null);
  const [modelError, setModelError] = useState<string | null>(null);
  const p = providerInfo(pid);
  const local = pid === "local";

  useEffect(() => {
    if (settings.mode === "trial") void send<TrialStatus>({ type: "mnemo:trial_status" }).then(setTrial);
  }, [settings.mode]);

  useEffect(() => {
    if (!connected || editing || models) return;
    void send<Reply<ModelList>>({ type: "mnemo:list_models" }).then((r) => {
      if (r.ok) setModels(r.data.models);
      else setModelError(r.error);
    });
  }, [connected, editing, models, settings.apiProvider]);

  const save = async () => {
    const k = key.trim();
    if (!k && !local) return;
    setBusy(true);
    setError(null);
    const baseUrl = local ? url.trim() || DEFAULT_LOCAL_URL : null;
    const r = await send<Reply<ModelList>>({ type: "mnemo:connect", provider: pid, key: k, baseUrl });
    setBusy(false);
    if (!r.ok) return setError(r.error);
    await updateSettings({ mode: "own", apiProvider: pid, apiKey: k || null, baseUrl, model: r.data.model });
    setModels(r.data.models);
    setModelError(null);
    setKey("");
    setEditing(false);
  };

  if (connected && !editing) {
    const current = providerInfo(settings.apiProvider);
    const model = settings.model || current.fallbackModel;
    const options = models ? (models.includes(model) ? models : [model, ...models]) : [model];
    return (
      <>
        <div className="row between account">
          <span className="small">
            {current.name}
            {settings.apiKey ? ` · key …${settings.apiKey.slice(-4)}` : current.id === "local" ? ` · ${settings.baseUrl ?? DEFAULT_LOCAL_URL}` : ""}
          </span>
          <span className="row">
            <button className="link" onClick={() => { setPid(settings.apiProvider); setEditing(true); }}>
              Change
            </button>
            <button className="link" onClick={() => void updateSettings({ mode: "trial", apiKey: null })}>
              Use trial
            </button>
          </span>
        </div>
        <label className="field">
          <span className="field-label">Model</span>
          <select value={model} disabled={!models} onChange={(e) => void updateSettings({ model: e.target.value })}>
            {options.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </label>
        {modelError && <p className="error">{modelError}</p>}
      </>
    );
  }

  const trialLeft = trial?.ok ? `${Math.max(0, Math.round(100 * (1 - trial.used / Math.max(1, trial.limit))))}% of free trial left` : null;
  return (
    <>
      {settings.mode === "trial" && <p className="small muted">{trial === null ? "Checking trial…" : (trialLeft ?? trial.message)}</p>}
      <label className="field">
        <span className="field-label">Provider</span>
        <select value={pid} onChange={(e) => { setPid(e.target.value as ProviderId); setError(null); }}>
          {PROVIDERS.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </select>
      </label>
      <p className="small muted blurb">
        {p.blurb}
        {p.keyUrl && (
          <>
            {" "}
            <a href={p.keyUrl} target="_blank" rel="noreferrer">
              Get a key
            </a>
          </>
        )}
      </p>
      {local && (
        <input
          className="stacked"
          value={url}
          spellCheck={false}
          aria-label="Local server address"
          placeholder={DEFAULT_LOCAL_URL}
          onChange={(e) => setUrl(e.target.value)}
        />
      )}
      <div className="inline">
        <input
          type="password"
          value={key}
          autoComplete="off"
          spellCheck={false}
          placeholder={local ? "API key (if your server needs one)" : p.keyPlaceholder}
          aria-label={`${p.name} API key`}
          onChange={(e) => setKey(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && void save()}
        />
        <button className="ghost" onClick={() => void save()} disabled={(!key.trim() && !local) || busy}>
          {busy ? "…" : "Connect"}
        </button>
      </div>
      {error && <p className="error">{error}</p>}
      {connected && (
        <button className="link" onClick={() => { setEditing(false); setKey(""); setError(null); }}>
          Cancel
        </button>
      )}
    </>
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
      When you press the eye under a section, mnemo blurs the text you're being asked about, so you answer from memory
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
        mnemo uses an AI model to write recall questions and to explain words. It's written for Claude, and the free trial runs on
        Claude Haiku. After that, connect your own account with any of these:
      </p>
      <ul className="sources">
        <li><strong>Anthropic</strong>: Claude, directly.</li>
        <li><strong>OpenAI</strong>: GPT models.</li>
        <li><strong>Google Gemini</strong>: has a free tier with rate limits.</li>
        <li><strong>OpenRouter</strong>: one key for Claude, GPT, Gemini and many open models.</li>
        <li>
          <strong>Local</strong>: a model running on your own computer in Ollama or LM Studio. Free, and nothing leaves your computer,
          but small models ask weaker questions. Ollama may need <code>OLLAMA_ORIGINS=moz-extension://*</code> to accept mnemo.
        </li>
        <li><strong>Runware</strong>: Claude, billed to your Runware balance.</li>
      </ul>
      <p>
        mnemo checks the key and picks that provider's fast, cheap model; you can choose another from your account's list. The key
        stays in this browser, and mnemo sends requests directly to the provider you chose. That provider bills you.
      </p>
    </>
  ),
  data: (s: Settings) => (
    <p>
      mnemo stores only these settings. What it works out about a page (recall questions, central terms, words you looked up) lives
      only while the tab is open. To write questions it sends the section you just read and the page title to the AI model (
      {ownAccount(s) ? `directly to ${providerInfo(s.apiProvider).name}` : "Claude, through the trial service"}).
      Words you select are sent the same way, with the text around them. mnemo does not run in private windows.
    </p>
  ),
};
