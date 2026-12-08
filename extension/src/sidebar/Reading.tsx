import type { CSSProperties } from "react";
import type { TabState } from "../messages";

interface Props {
  tab: TabState;
  host: string | null;
  onJump: (key: string) => void;
  onDisableSite: () => void;
}

type Recall = TabState["recall"][number];

interface Chapter {
  position: number;
  heading: string;
  /** Positions of the sections in this chapter, its own heading first. */
  sections: number[];
  recall: Recall[];
}

/**
 * The reading line: a vertical bar down the article's main headings that fills as you scroll, the way the page itself
 * does. Each recall eye you've passed hangs on the line under its heading; once you've opened it, its questions show.
 */
export function ReadingView({ tab, host, onJump, onDisableSite }: Props) {
  const chapters = chaptersOf(tab);
  const done = tab.progress >= 0.995;
  const current = chapters.findIndex((c) => c.sections.includes(tab.position));

  return (
    <div className="reading">
      <h1 className="title">{tab.title}</h1>

      <ol className="line">
        {chapters.map((c, i) => {
          const state = done || i < current ? "passed" : i === current ? "here" : "ahead";
          const fill =
            state === "passed" ? 1 : state === "here" ? (c.sections.indexOf(tab.position) + 0.5) / Math.max(1, c.sections.length) : 0;
          return (
            <li key={c.position} className={`stop ${state}`} style={{ "--fill": fill } as CSSProperties}>
              <button className="node" onClick={() => onJump(`s:${c.position}`)} title="Go to this part">
                <span className="dot" aria-hidden />
                <span className="heading">{c.heading}</span>
              </button>
              {c.recall.map((r) => (
                <RecallCard key={r.position} r={r} sub={r.position !== c.position} onJump={() => onJump(`r:${r.position}`)} />
              ))}
            </li>
          );
        })}
      </ol>

      {tab.auto && host && (
        <div className="row small footer-actions">
          <button className="link" onClick={onDisableSite}>
            Never start on {host}
          </button>
        </div>
      )}
    </div>
  );
}

function RecallCard({ r, sub, onJump }: { r: Recall; sub: boolean; onJump: () => void }) {
  return (
    <div className={r.opened ? "recall opened" : "recall"}>
      <button className="recall-head" onClick={onJump} title="Show it on the page">
        <span className="label">Recall</span>
        <span className="state">{r.opened ? "Opened" : "Not opened"}</span>
        {sub && <span className="sub">{r.heading}</span>}
      </button>
      {r.opened && r.questions.length > 0 && (
        <ol className="qs">
          {r.questions.map((q) => (
            <li key={q}>{q}</li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** Group sections under the article's main headings (the top level used on the page). */
function chaptersOf(tab: TabState): Chapter[] {
  const outline = tab.outline;
  if (!outline.length) return [];
  const top = Math.min(...outline.map((s) => s.level));
  const chapters: Chapter[] = [];
  for (const s of outline) {
    if (s.level === top || !chapters.length) chapters.push({ position: s.position, heading: s.heading, sections: [s.position], recall: [] });
    else chapters[chapters.length - 1].sections.push(s.position);
  }
  for (const r of tab.recall) chapters.find((c) => c.sections.includes(r.position))?.recall.push(r);
  return chapters;
}
