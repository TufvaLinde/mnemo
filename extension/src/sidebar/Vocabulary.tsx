import type { TabState } from "../messages";

/**
 * This page's words, in two lists one above the other: the ones you looked up, then the page's central terms. Nothing
 * is kept: close the tab and they're gone.
 */
export function VocabularyView({ tab }: { tab: TabState | null }) {
  if (!tab) return <p className="muted empty-list">Start mnemo on an article to see its words here.</p>;
  return (
    <div className="vocabulary">
      <section>
        <h2 className="label">Looked up</h2>
        {tab.lookedUp.length ? (
          <ul className="terms">
            {tab.lookedUp.map((l) => (
              <Term key={l.term} name={l.term} short={l.definition} long={l.explanation} marked />
            ))}
          </ul>
        ) : (
          <p className="muted small none">Select a word on the page and press the eye under it to have it explained.</p>
        )}
      </section>
      <section>
        <h2 className="label">Central terms</h2>
        {tab.terms.length ? (
          <ul className="terms">
            {tab.terms.map((t) => (
              <Term key={t.name} name={t.name} short={t.definition} />
            ))}
          </ul>
        ) : (
          <p className="muted small none">The page's key terms show up here as you read.</p>
        )}
      </section>
    </div>
  );
}

function Term({ name, short, long, marked = false }: { name: string; short: string; long?: string; marked?: boolean }) {
  return (
    <li>
      <details>
        <summary>
          {marked && <span className="flag" aria-hidden />}
          <span className="name">{name}</span>
        </summary>
        <div className="detail">
          {short && <p className={long ? "short" : ""}>{short}</p>}
          {long && <p>{long}</p>}
        </div>
      </details>
    </li>
  );
}
