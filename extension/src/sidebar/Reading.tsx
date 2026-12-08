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
 * does. Each recall you've passed shows as an eye with its section's title: open while it waits, closed once you've
 * recalled it, with the questions underneath.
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
          // A recall on the chapter's own opening section sits on the heading; the others get their own row.
          const own = c.recall.find((r) => r.position === c.position);
          return (
            <li key={c.position} className={`stop ${state}`} style={{ "--fill": fill } as CSSProperties}>
              <div className="node">
                <span className="dot" aria-hidden />
                <button className="heading" onClick={() => onJump(`s:${c.position}`)} title="Go to this part">
                  {c.heading}
                </button>
                {own && <EyeButton r={own} onJump={() => onJump(`r:${own.position}`)} />}
              </div>
              {own && <Questions r={own} />}
              {c.recall
                .filter((r) => r !== own)
                .map((r) => (
                  <div key={r.position} className="sub">
                    <button className={r.opened ? "sub-row opened" : "sub-row"} onClick={() => onJump(`r:${r.position}`)} title={label(r)}>
                      <Eye closed={r.opened} />
                      <span>{r.heading}</span>
                    </button>
                    <Questions r={r} />
                  </div>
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

const label = (r: Recall) => (r.opened ? `Recalled: go to “${r.heading}”` : `Recall waiting: go to “${r.heading}”`);

function EyeButton({ r, onJump }: { r: Recall; onJump: () => void }) {
  return (
    <button className={r.opened ? "eye-jump opened" : "eye-jump"} onClick={onJump} title={label(r)} aria-label={label(r)}>
      <Eye closed={r.opened} />
    </button>
  );
}

function Questions({ r }: { r: Recall }) {
  if (!r.opened || !r.questions.length) return null;
  return (
    <ol className="qs">
      {r.questions.map((q) => (
        <li key={q}>{q}</li>
      ))}
    </ol>
  );
}

/** mnemo's eye, as on the page: open (lid over the iris) until you've recalled the section, then closed (lid flipped, lashes down). */
function Eye({ closed }: { closed: boolean }) {
  return (
    <svg className="eye" viewBox="0 0 32 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {closed ? (
        <path d="M2.5 8.5C5 15 10 19.2 16 19.2S27 15 29.5 8.5M16 19.2V22.8M7.4 15.8L5.3 18.4M24.6 15.8L26.7 18.4" />
      ) : (
        <>
          <clipPath id="panel-iris">
            <path d="M2.5 15.5C6.2 10.6 10.6 7.6 16 7.6S25.8 10.6 29.5 15.5V28H2.5Z" />
          </clipPath>
          <circle className="iris" cx="16" cy="12.4" r="6.4" stroke="none" clipPath="url(#panel-iris)" />
          <path d="M2.5 15.5C6.2 10.6 10.6 7.6 16 7.6S25.8 10.6 29.5 15.5" />
        </>
      )}
    </svg>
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
