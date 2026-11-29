import { useEffect, useState } from "react";
import { conceptStatus, type ConceptRecord } from "../lib/store";

type Filter = "page" | "looked_up" | "all";

export function VocabularyView({ concepts, pageUrl }: { concepts: Record<string, ConceptRecord>; pageUrl: string | null }) {
  const [filter, setFilter] = useState<Filter>(pageUrl ? "page" : "all");
  useEffect(() => {
    if (!pageUrl && filter === "page") setFilter("all");
  }, [pageUrl, filter]);

  const all = Object.values(concepts);
  const lookedUp = all.filter((c) => c.lookups.length);
  const items = all
    .filter((c) => (filter === "page" ? pageUrl !== null && c.pages.includes(pageUrl) : filter === "looked_up" ? c.lookups.length > 0 : true))
    .sort((a, b) => Number(b.lookups.length > 0) - Number(a.lookups.length > 0) || b.createdAt - a.createdAt);
  const counts = { solid: 0, gap: 0 };
  for (const c of all) {
    const s = conceptStatus(c);
    if (s === "solid" || s === "gap") counts[s]++;
  }

  return (
    <div className="vocabulary">
      <div className="segmented">
        {pageUrl && (
          <button className={filter === "page" ? "on" : ""} onClick={() => setFilter("page")}>
            This page
          </button>
        )}
        <button className={filter === "looked_up" ? "on" : ""} onClick={() => setFilter("looked_up")}>
          Looked up · {lookedUp.length}
        </button>
        <button className={filter === "all" ? "on" : ""} onClick={() => setFilter("all")}>
          All · {all.length}
        </button>
      </div>

      <p className="muted small">
        {counts.solid} solid · {counts.gap} gaps
      </p>

      {!items.length ? (
        <p className="muted empty-list">
          {filter === "looked_up"
            ? "Select a word on a page to look it up."
            : filter === "page"
              ? "Nothing from this page yet."
              : "Nothing yet."}
        </p>
      ) : (
        <ul className="terms">
          {items.map((c) => (
            <Term key={c.id} c={c} />
          ))}
        </ul>
      )}
    </div>
  );
}

function Term({ c }: { c: ConceptRecord }) {
  const status = conceptStatus(c);
  const explanation = c.lookups.at(-1)?.explanation;
  return (
    <li>
      <details>
        <summary>
          {c.lookups.length > 0 && <span className="flag" title="You looked this up" />}
          <span className="name">{c.name}</span>
          <span className={`status ${status}`}>{status}</span>
          <span className="mini" aria-hidden>
            <span style={{ width: `${(c.mastery ?? 0) * 100}%` }} />
          </span>
        </summary>
        <div className="detail">
          <p>{explanation ?? c.description}</p>
          {explanation && c.description && <p className="muted">{c.description}</p>}
          {c.missingPoints.length > 0 && (
            <ul className="missed">
              {c.missingPoints.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
          <p className="muted small">
            {c.firstSeen && (
              <>
                From{" "}
                <a href={c.firstSeen.url} target="_blank" rel="noreferrer">
                  {c.firstSeen.title}
                </a>
                .{" "}
              </>
            )}
            {c.attempts > 0 && <>{c.attempts} check{c.attempts > 1 ? "s" : ""}.</>}
          </p>
        </div>
      </details>
    </li>
  );
}
