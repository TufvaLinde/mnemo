# Demo: from passive reading to remembered knowledge

About 6 minutes. It shows the difference between a chatbot and an agent that remembers, reasons about the moment, and acts.

## Setup (once)

```sh
cp .env.example .env                       # ANTHROPIC_API_KEY=…  (Nexla vars optional)
cd backend && uv sync && uv run uvicorn mnemo.app:app --port 8000
cd extension && npm install && npm run build && npm run firefox
```

For a clean run, stop the backend and delete `backend/mnemo.db` first.

## 1. Earlier learning (do before the audience arrives, or show it fast)

Prior history is what the agent will build on later. Create it for real:

- **Option A (in the browser):** open `http://localhost:8000/demo/replication`, click the mnemo toolbar button, read
  *Leader-follower replication*, click **Quiz me on this section** and answer.
- **Option B (scripted, same agent):** copy the profile id from the sidebar's **Settings**, then
  ```sh
  cd backend && uv run python scripts/seed_demo.py --user-id <profile id>
  ```
  This runs the real analysis, question and evaluation for the replication article with a fixed answer.

## 2. The live demo

| Step | Do | Point out |
|---|---|---|
| 1 | Open `http://localhost:8000/demo/sharding`, click the mnemo toolbar button | Nothing was read until now. The sidebar says *reading with you* |
| 2 | **Reading** tab | Extracted outline; sections fill in with summaries and concepts as the agent reads ahead |
| 3 | Back to **Companion**; scroll quickly past the first sections | mnemo holds back: "You moved through … quickly, so I held back." That is the pacing policy, not a model call |
| 4 | Read *Consistent hashing* properly (about 20 s), then scroll into *Rebalancing* | A question appears unprompted at the section boundary, with **Answer / Later / Skip**: usually an application scenario (e.g. a server dies under mod-N vs a ring vs virtual nodes) |
| 5 | Answer partially, e.g. only describe what moves when a node *joins* | Rubric scores with evidence, ✓ covered and ○ missing points. The feedback names exactly what was missing (e.g. which servers absorb the load, virtual nodes) |
| 6 | Look at **Memory updated**, then answer or skip the **Follow-up** | Mastery moves per concept with a next review date; the follow-up targets the gap and never repeats the first question |
| 7 | Read *Sharding and replication together*, scroll on (or **Quiz me**) | The agent connects to *Replication* from the earlier article. **Why this question?** shows: found connection to earlier learning → searched external sources → retrieved *Replication versus partitioning* and *Leader-follower replication* → decision. The question tests replication vs sharding, and provenance says "Builds on Replication from *Replication: keeping copies honest*" with the sources badged **Nexla · live** (or **Mock source · not Nexla**) |
| 8 | Contrast: **Quiz me** on *Rebalancing and hot spots* | No earlier-reading link, so no external lookup. It still adapts, pairing hot spots with the weak *virtual nodes* concept and saying so in its rationale |
| 9 | **Knowledge** tab | Gaps vs. taking shape vs. demonstrated, connections like *sharding contrasts with replication*, suggested reviews |
| 10 | (optional) Telegram: `/review` | Same memory, away from the browser: it asks about the weakest concept, grounded in the original section |

The contrast to draw: a chatbot answers what you ask. mnemo decided *when* to speak (and when not to), *what* was worth asking
given what you already know, went and *got* outside material to sharpen the question, and *changed its model of you*, which
changes what it asks next.

## Verification checklist

- [ ] Extension extracts the article (Reading tab lists 8 sections)
- [ ] Backend receives it (`GET /sessions/{id}` shows sections with `analysis_status: done`)
- [ ] Question is grounded (provenance names the *Consistent hashing* section)
- [ ] Answer is evaluated (criteria with evidence, missing concept)
- [ ] History persists (restart the backend: Knowledge tab unchanged; reopening the article says *Welcome back*)
- [ ] A later question adapts (the follow-up targets the gap; a second **Quiz me** does not repeat a question)
- [ ] External context is involved (trace shows search plus retrieval; badge shows live Nexla or clearly-mock)
