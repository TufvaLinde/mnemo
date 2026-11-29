import type { PageRecord } from "../lib/store";
import type { TabState } from "../messages";

interface Props {
  tab: TabState;
  page: PageRecord | null;
  host: string | null;
  onJump: (p: number) => void;
  onStop: () => void;
  onDisableSite: () => void;
}

export function ReadingView({ tab, page, host, onJump, onStop, onDisableSite }: Props) {
  const sections = page?.sections ?? [];
  const read = (i: number) => tab.completed.includes(i) || !!sections[i]?.read;
  const readCount = sections.filter((_, i) => read(i)).length;
  const recalled = sections.filter((s) => s.recalled).length;
  const answered = (page?.quizzes ?? []).flatMap((q) => q.items).filter((i) => i.choice !== null);
  const right = answered.filter((i) => i.choice === i.answerIndex).length;

  return (
    <div className="reading">
      <h1 className="title">{tab.title}</h1>

      <div className="stats">
        <Stat n={`${Math.round(tab.progress * 100)}%`} label="read" />
        <Stat n={`${readCount}/${sections.length}`} label="sections" />
        <Stat n={recalled} label="recalled" />
        <Stat n={answered.length ? `${right}/${answered.length}` : "–"} label="quiz" />
      </div>

      <ol className="outline">
        {sections.map((s) => {
          const state = s.recalled ? "recalled" : read(s.position) ? "read" : "unread";
          return (
            <li
              key={s.position}
              className={`${state} ${s.position === tab.position ? "here" : ""} lvl${Math.min(s.level, 4)}`}
              onClick={() => onJump(s.position)}
            >
              <span className="marker" title={state} />
              <div>
                <div className="heading">{s.heading}</div>
                {s.analysis?.summary && <div className="summary">{s.analysis.summary}</div>}
                {s.analysis && s.analysis.concepts.length > 0 && <div className="concepts">{s.analysis.concepts.map((c) => c.name).join(" · ")}</div>}
              </div>
            </li>
          );
        })}
      </ol>


      <div className="row small footer-actions">
        <button className="link" onClick={onStop}>Stop</button>
        {tab.auto && host && (
          <button className="link" onClick={onDisableSite}>
            Never start on {host}
          </button>
        )}
      </div>
    </div>
  );
}

function Stat({ n, label }: { n: number | string; label: string }) {
  return (
    <div className="stat">
      <div className="n">{n}</div>
      <div className="l">{label}</div>
    </div>
  );
}
