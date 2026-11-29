# mnemo

A Firefox extension that reads along with you and makes sure you actually took it in.

- **After each section** a small magenta **?** appears beside its last line. Tap it and mnemo asks two to four recall
  questions whose answers are in the section you just read. You answer in your head; there is nothing to type.
- **At the end of long chapters and of the page** there is a *Quiz yourself* bar: a short multiple-choice quiz,
  then one longer question that makes you apply what you read (writing an answer is optional; if you do, it's graded).
- **Select any word** you don't understand and choose **Explain**: mnemo explains it in context, underlines it and adds
  it to your vocabulary.
- **The panel is optional.** The toolbar button opens it: reading progress per section, quiz score, vocabulary.

mnemo starts by itself on pages that read like articles or docs (never on mail, chat, search, feeds, shopping, docs
editors), works inside reader apps like Feedly, and can be switched off per site.

```
mnemo/
  extension/   the Firefox extension (TypeScript, React panel, esbuild). All reading logic runs here.
  worker/      the free-trial service: a Cloudflare Worker that forwards Claude calls and counts usage.
  hooks/       Claude Code capture hook (for Stick, a separate project)
  backend/     the earlier Python backend. No longer used by the extension; kept for reference.
  docs/        demo articles and earlier design notes
```

## How it works

Everything mnemo remembers (progress, recalled sections, quiz answers, vocabulary) lives in `browser.storage.local`.
Article text is never stored: it stays in memory while the tab is open.

Model calls happen in the extension's background script, one section at a time **after you've read it**, so the cost
follows what you actually read. Claude Haiku 5.5 handles analysis, recall questions, quizzes and lookups; Claude
Sonnet 5.5 writes the longer applied question and grades written answers.

Two ways to pay for those calls:

- **Your own Anthropic key** (Settings): calls go straight from the browser to Anthropic.
- **Free trial**: calls go to the Worker in `worker/`, which adds mnemo's key, forwards them to Claude (through Runware
  or Anthropic), and stops when the install's trial credit, the per-IP daily cap or the monthly budget is used up. It
  stores usage counters only: no text, no plain IP addresses.

A full article with a quiz and a graded answer costs about $0.02.

## Development

```sh
# Trial Worker, locally (needs RUNWARE_API_KEY or ANTHROPIC_API_KEY in worker/.dev.vars, plus IP_SALT)
cd worker && npm install && npm run db:local && npm run dev      # http://localhost:8787
npm test                                                          # Worker unit tests

# Extension
cd extension && npm install && npm run build && npm run firefox   # Firefox with mnemo loaded
npm run typecheck
```

To load it into your own Firefox instead: `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on…** →
`extension/dist/manifest.json` (removed again when Firefox restarts; see signing below).

## Deploying

1. **Worker** (once): `cd worker && npx wrangler d1 create mnemo-trial`, put the printed `database_id` into
   `wrangler.jsonc`, then `npm run db:remote`, `npx wrangler secret put RUNWARE_API_KEY` (or `ANTHROPIC_API_KEY` with
   `UPSTREAM` set to `anthropic`), `npx wrangler secret put IP_SALT` (any random string), `npm run deploy`.
   Trial size and budgets are the `vars` in `wrangler.jsonc`.
2. **Extension**: `MNEMO_WORKER_URL=https://mnemo-trial.<you>.workers.dev npm run build:prod`.
3. **Signing / Mozilla store**: create API credentials at addons.mozilla.org (Developer Hub → Manage API Keys), export
   them as `WEB_EXT_API_KEY` / `WEB_EXT_API_SECRET`, then `npm run sign` for a self-distributed signed `.xpi`. For the
   public listing, submit `dist/` plus `npm run source-zip` (reviewers rebuild from `README-build.md`).
