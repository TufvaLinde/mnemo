import { useState } from "react";
import { conceptStatus, findConcept, type ConceptRecord, type PageRecord } from "../lib/store";

/** How many of a page's own concepts to show, besides the words you looked up there. */
const KEY_TERMS = 8;

type Filter = "page" | "looked_up";

export function VocabularyView({ concepts, page }: { concepts: Record<string, ConceptRecord>; page: PageRecord | null }) {
  // "This page" whenever there is one, unless you picked a tab yourself.
  const [choice, setFilter] = useState<Filter | null>(null);
  const filter: Filter = page ? (choice ?? "page") : "looked_up";

  const onPage = page ? pageTerms(page, concepts) : [];
  const lookedUp = once(
    Object.values(concepts)
      .filter((c) => c.lookups.length)
      .sort((a, b) => (b.lookups.at(-1)?.at ?? 0) - (a.lookups.at(-1)?.at ?? 0)),
  );
  const items = filter === "page" ? onPage : lookedUp;

  return (
    <div className="vocabulary">
      <div className="segmented">
        {page && (
          <button className={filter === "page" ? "on" : ""} onClick={() => setFilter("page")}>
            This page · {onPage.length}
          </button>
        )}
        <button className={filter === "looked_up" ? "on" : ""} onClick={() => setFilter("looked_up")}>
          Looked up · {lookedUp.length}
        </button>
      </div>

      {!items.length ? (
        <p className="muted empty-list">
          {filter === "page"
            ? "The key terms of this page show up here as you read. Select any word to have it explained."
            : "Select a word on a page and choose Explain. It's kept here."}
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

/**
 * A page's vocabulary: the words you looked up on it, then its few most important concepts (by the importance the
 * section analysis gave them), each only once however often the page was read.
 */
function pageTerms(page: PageRecord, all: Record<string, ConceptRecord>): ConceptRecord[] {
  const looked = page.lookups.map((l) => all[l.conceptId]).filter((c): c is ConceptRecord => !!c);
  const found = new Map<string, { c: ConceptRecord; importance: number; order: number }>();
  let order = 0;
  for (const s of page.sections) {
    for (const x of s.analysis?.concepts ?? []) {
      const c = findConcept(all, x.name);
      order++;
      if (!c) continue;
      const prev = found.get(c.id);
      if (!prev || x.importance > prev.importance) found.set(c.id, { c, importance: x.importance, order: prev?.order ?? order });
    }
  }
  const key = [...found.values()]
    .sort((a, b) => b.importance - a.importance || a.order - b.order)
    .slice(0, KEY_TERMS)
    .map((f) => f.c);
  return once([...looked, ...key]);
}

/** Drop repeats: the same name in another casing, spelling of punctuation, or plural counts as the same word. */
function once(list: ConceptRecord[]): ConceptRecord[] {
  const seen = new Set<string>();
  return list.filter((c) => {
    const k = c.name.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, "").replace(/s$/, "");
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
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
