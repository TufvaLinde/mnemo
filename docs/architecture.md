# Architecture

```
 Firefox                                   backend (FastAPI)                               external
┌──────────────────────────┐   REST   ┌──────────────────────────────────────────┐
│ content.js               │          │ api/routes.py   validated Pydantic I/O   │
│  extract sections        │          │                                          │
│  track position + dwell  │          │ agent/orchestrator.py  ── one agent ──┐  │
│ background.js            │          │   analyze_section  (structured output)│  │    ┌───────────────┐
│  activation, tab state   │          │   intervene  policy → planner loop   ─┼──┼───►│ Anthropic API │
│ sidebar (React)          │◄────────►│   evaluate   rubric → memory update   │  │    └───────────────┘
│  Companion / Reading /   │          │   review     (Telegram)               │  │
│  Knowledge / Settings    │          │                                       │  │    ┌───────────────┐
└──────────────────────────┘          │ agent/memory.py   mastery, reviews,   │  │    │ Nexla REST API│
 Telegram ◄── telegram/bot.py ───────►│                   history, dedupe     │  ├───►│ /token        │
                                      │ nexla/  KnowledgeProvider: rest | mock ◄──┘    │ /data_sets    │
                                      │ SQLite / Postgres (SQLAlchemy async)     │    │ /…/samples    │
                                      └──────────────────────────────────────────┘    └───────────────┘
```

## The learning loop

1. **Activate.** The toolbar button grants `activeTab`; the background script injects `content.js`, which extracts title and
   sections (headings plus block text inside the main article element). Nothing is read on pages where mnemo is not activated,
   and state is dropped when the tab navigates away.
2. **Analyse.** `POST /sessions/{id}/sections` stores sections and schedules background analysis (four at a time). Each section
   gets one structured-output call (`SectionAnalysis`): summary, difficulty, whether it is worth testing, 1–5 concepts with
   definitions, examples and applications, and relations. The prompt includes the learner's known concept names, so relations
   can link to concepts from earlier reading.
3. **Track.** The content script reports position and completed sections. A section is *skimmed* if the reader spent less than
   about a quarter of its estimated reading time on it; skimmed sections are never quizzed automatically (the sidebar offers a
   question instead).
4. **Decide.** `POST /intervene` first runs a deterministic **pacing policy** (`agent/policy.py`): an explicit request always
   proceeds; otherwise mnemo stays quiet if a question is already open, the frequency preference is off, the section is thin or
   not testworthy, a question was asked under 90 seconds ago, or pacing says wait. Only then does the **planner** run: a tool-use
   loop where the model can call
   - `get_learner_history`: mastery, misconceptions and previous questions for named concepts
   - `search_external_knowledge`, `retrieve_reference_material`, `get_source_context`: Nexla (see `docs/nexla.md`)
   - `propose_intervention`: the final decision (action, question, rubric, external refs used, prior concepts used)

   The planner context already contains the section, its concepts, history for connected concepts, the learner profile (weak
   concepts, due reviews, preferences) and every question already asked about these concepts.
5. **Guardrails on the proposal.** A near-duplicate of an earlier question is rejected back to the model once. External refs the
   model cites but did not actually retrieve in this run are dropped and logged. Provenance (article section, external documents
   with provider, live flag and source, prior concepts) is stored on the question.
6. **Evaluate.** `POST /answers` sends the question, rubric, source section, retrieved reference excerpts and the earlier
   exchange to a structured `Evaluation`: four criteria scored 0–4 with evidence, covered and missing points, missing concepts,
   misconceptions, feedback, and an optional follow-up. The overall score is a weighted mean (correctness .4, completeness .3,
   relationships .15, application .15) computed in code.
7. **Remember.** For each target concept the observation blends the score with the per-concept judgement. Missing concepts that
   exist in memory receive a weak observation (0.2), which is how a gap like "virtual nodes" becomes visible. Mastery moves
   toward the observation with a step that shrinks as attempts grow; confidence rises with attempts; the next review is due in
   1 day (weak), about 2 days (partial) or 4+ days (strong, growing ×2.5). A follow-up targeting the gap is created at most two
   levels deep.
8. **Come back.** The Knowledge view and Telegram `/review` use the same memory. Review questions are grounded in the section
   where the concept was first met.

Every decision is written to `agent_events` with its trace; the sidebar shows it under **Why this question?**

## Data model

| Table | Holds |
|---|---|
| `users` | goals, preferences (frequency, difficulty, formats, Telegram nudges), Telegram link |
| `sessions` | one per user and URL: title, status, position, progress |
| `sections` | heading, level, content, position, read status, analysis JSON and status |
| `concepts` | per-user concept (unique slug), description, where it was first seen |
| `section_concepts` | concept in a section: importance, definition, examples, applications |
| `concept_relations` | typed relation between two concepts with evidence |
| `questions` | kind, text, target concepts, rubric, provenance, rationale, parent (follow-ups), channel, status |
| `learning_attempts` | answer, full evaluation JSON, score |
| `mastery` | estimate, confidence, attempts, misconceptions, last missing points, last reviewed |
| `reviews` | next due date and interval per concept |
| `agent_events` | analysis, intervention, evaluation and review traces |

## LLM provider

`llm/base.py` defines a two-method protocol: `structured(system, prompt, schema)` returns a validated Pydantic model, and
`tool_turn(system, messages, tools)` returns one assistant turn with tool calls. `AnthropicProvider` implements it with
`claude-opus-5-5`, adaptive thinking (always on for this model), effort `medium` by default, strict tool schemas, Pydantic
structured outputs via `messages.parse`, refusal detection, and the server-side refusal fallback (`fallbacks: "default"`,
disable with `LLM_REFUSAL_FALLBACKS=false`). Assistant content is passed back unchanged between tool turns. `ScriptedProvider`
implements the same protocol for tests. Another provider only needs these two methods.

Errors map to HTTP: missing or invalid credentials → 503, other model errors → 502. External knowledge failures never fail
an intervention; they are reported to the model as a tool error and shown in the trace.
