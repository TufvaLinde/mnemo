# Nexla integration

Nexla is mnemo's context-access layer: the agent reaches reference documentation, saved notes and other learning material in
whatever systems the learner connects to Nexla (S3, Google Drive, databases, APIs), without mnemo needing a connector for each.

## What was investigated

| Mechanism | Status | Notes |
|---|---|---|
| REST API (`docs.nexla.com/reference/nexla-api`) | **Implemented** | Documented auth, Nexset listing and sample retrieval |
| Service-key auth (`docs.nexla.com/dev-guides/authentication/service-keys`) | **Implemented** | `POST /token` with `Basic base64(service_key)`, Bearer token cached until `expires_in`, refreshed once on 401 |
| Session token (`dataops.nexla.io/token`) | **Supported** | `NEXLA_ACCESS_TOKEN`, used as is (no refresh) |
| MCP tools / toolsets (`docs.nexla.com/dev-guides/mcp-tools`, `api-genai.nexla.io`) | Not implemented | Tool names are generated from your own Nexsets, so they can't be coded against blind. A natural next step (below) |
| Python SDK (`nexla_sdk`) | Not used | The REST surface needed is three endpoints; `httpx` avoids an extra dependency |

**No Nexla credentials were available during development.** The client is tested against a mocked HTTP transport that follows
the documented contract (`backend/tests/test_nexla.py`); it has not yet been run against a live tenant.

## How mnemo maps its tools to Nexla

| Agent tool | Nexla calls | Returns |
|---|---|---|
| `search_external_knowledge(query)` | `GET /data_sets` (cached 5 min, filtered by `NEXLA_NEXSET_IDS`), then `GET /data_sets/{id}/samples?count=N` per Nexset (cached 5 min) | Top 4 records ranked locally with BM25: ref, title, snippet, source name, live flag |
| `retrieve_reference_material(ref)` | samples of that Nexset (cached) | Full record text with provenance |
| `get_source_context(source_ref)` | `GET /data_sets/{id}`, then `GET /data_sources/{data_source_id}` | Nexset name and description, data source name and connector type |

Nexla's API has no full-text search over Nexset contents, so **search is retrieval plus local ranking**. This is stated in the
code and here rather than presented as a Nexla search feature.

Records are normalised from `rawMessage` / `data` wrappers. Title comes from `title|name|heading|topic|subject|concept`, body
from `content|body|text|summary|description|definition|notes|excerpt` (otherwise all fields as `key: value`), and URL from
`url|link|source_url|href|uri`.

Provenance attached to every result and stored on every question that uses it:

```json
{ "provider": "nexla", "live": true, "source_ref": "nexla:nexset:11", "source_name": "Reference notes",
  "nexset_id": 11, "data_source_id": 5, "data_source_name": "S3 notes", "record_index": 0,
  "url": "https://…", "retrieved_at": "…" }
```

## When the agent uses it

Nexla is never called on every interaction. The tools are available to the planner, and the system prompt tells it to use them
when a section builds on, or can be confused with, something the learner met earlier. The planner context surfaces exactly
those connections from memory. Only refs the agent actually **retrieved** in that run can be cited; anything else is dropped
before the question is stored. Auth errors, timeouts and rate limits come back to the model as tool errors ("continue without
it") and appear in the trace; they never fail the intervention.

## Mock provider

`NEXLA_MODE=auto` (the default) uses the REST provider when `NEXLA_SERVICE_KEY` or `NEXLA_ACCESS_TOKEN` is set, otherwise a
local corpus (`backend/fixtures/reference_corpus.json`). Mock results carry `provider: "mock", live: false`, the UI badges
them **“Mock source · not Nexla”**, and the trace says "mock knowledge sources (not live Nexla)". `NEXLA_MODE=disabled` turns
external knowledge off.

## Going live: remaining steps

1. In Nexla, create a service key (Settings → Authentication → Create Service Key).
2. Create a source holding reference material. The quickest route is to upload `backend/fixtures/reference_corpus.json`'s
   records (or your own notes, one record per entry with `title` and `content` fields) as a file source, or connect a
   Drive/S3 folder or database table. Let Nexla detect the Nexset.
3. Set in `.env`:
   ```
   NEXLA_SERVICE_KEY=…
   NEXLA_API_URL=https://dataops.nexla.io/nexla-api   # or your tenant's API host; some docs use https://api.nexla.io
   NEXLA_NEXSET_IDS=1234                              # optional: restrict to these Nexsets
   ```
4. Run `uv run python scripts/nexla_check.py "consistent hashing replication"`. It prints the discovered Nexsets and ranked
   records with provenance. If records come back with odd titles, the sample payload shape differs from the defensive parser;
   adjust `NexlaRestProvider._unwrap_record` / `record_to_text`.
5. Restart the backend. `GET /knowledge/status` and the sidebar's Settings show **Nexla · live**.

## Next step: MCP toolsets

Nexla can generate an MCP toolset from Nexsets (`POST https://api-genai.nexla.io/v1/toolsets:from_nexsets`) and serve it over
Streamable HTTP. Once a tenant has that toolset, `KnowledgeProvider` can gain an MCP-backed implementation, or the toolset
can be passed straight to the Anthropic MCP connector, giving the planner Nexla-native query tools in place of
sample-and-rank. It was left out because the tool names and schemas only exist once the toolset is created.
