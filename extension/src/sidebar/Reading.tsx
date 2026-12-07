import type { PanelItem } from "../lib/contract";
import type { AppliedRecord, PageRecord, QuizRecord } from "../lib/store";
import type { TabState } from "../messages";

interface Props {
  tab: TabState;
  page: PageRecord | null;
  host: string | null;
  onJump: (key: string) => void;
  onDisableSite: () => void;
}

/**
 * One card per recall or quiz block on the page, in reading order. A card you haven't opened on the page is just its
 * heading; once you have, it shows the questions (and, for a quiz, how you answered).
 */
export function ReadingView({ tab, page, host, onJump, onDisableSite }: Props) {
  return (
    <div className="reading">
      <h1 className="title">{tab.title}</h1>

      {tab.items.length ? (
        <ol className="cards">
          {tab.items.map((item) => (
            <Card key={item.key} item={item} page={page} onJump={() => onJump(item.key)} />
          ))}
        </ol>
      ) : (
        <p className="muted empty-list">
          Recall and quiz cards show up here as you read: one under each section worth remembering, and a quiz at the end of long
          chapters and of the page.
        </p>
      )}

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

function Card({ item, page, onJump }: { item: PanelItem; page: PageRecord | null; onJump: () => void }) {
  const body = item.kind === "recall" ? recallBody(item, page) : quizBody(item, page);
  return (
    <li className={body ? "card opened" : "card"}>
      <button className="card-head" onClick={onJump} title="Show it on the page">
        <span className="label">{item.kind === "recall" ? "Recall" : "Quiz"}</span>
        <span className="state">{body?.state ?? "Not opened"}</span>
        <span className="heading">{item.heading}</span>
      </button>
      {body?.content}
    </li>
  );
}

function recallBody(item: PanelItem, page: PageRecord | null) {
  const s = page?.sections[item.positions[0]];
  if (!s?.recalled || !s.recall?.length) return null;
  return {
    state: "Opened",
    content: (
      <ol className="qs">
        {s.recall.map((q) => (
          <li key={q.question}>{q.question}</li>
        ))}
      </ol>
    ),
  };
}

const sameRange = (a: number[], b: number[]) => a.length === b.length && a.every((x, i) => x === b[i]);

function quizBody(item: PanelItem, page: PageRecord | null) {
  // Not a quiz written from an earlier version of the page. Ones saved before 0.1.5 carry no hash and still show.
  const quiz: QuizRecord | undefined = page?.quizzes
    .filter((q) => q.scope === item.scope && sameRange(q.positions, item.positions) && (!q.textHash || q.textHash === page.textHash))
    .at(-1);
  if (!quiz) return null;
  const answered = quiz.items.filter((i) => i.choice !== null);
  const right = answered.filter((i) => i.choice === i.answerIndex).length;
  const applied: AppliedRecord | undefined = page?.applied
    .filter((a) => a.status === "answered" && a.createdAt >= quiz.createdAt && sameRange(a.positions, item.positions))
    .at(-1);
  return {
    state: answered.length ? `${right}/${quiz.items.length} right` : "Opened",
    content: (
      <ul className="qs">
        {quiz.items.map((q) => {
          const mark = q.choice === null ? "–" : q.choice === q.answerIndex ? "✓" : "✕";
          return (
            <li key={q.id} className={q.choice !== null && q.choice !== q.answerIndex ? "miss" : ""}>
              <span className="m" aria-label={mark === "✓" ? "right" : mark === "✕" ? "wrong" : "not answered"}>
                {mark}
              </span>
              <span>{q.question}</span>
            </li>
          );
        })}
        {applied && (
          <li className="longer">
            <span className="m">{Math.round((applied.score ?? 0) * 100)}%</span>
            <span>{applied.question}</span>
          </li>
        )}
      </ul>
    ),
  };
}
