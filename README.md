# mnemo

**A Firefox reading companion that gets you to recall what you read.** mnemo puts short recall prompts and word explanations inside the page. It keeps nothing for you: remembering happens in your head, not in a list.

## Install

Get mnemo from Firefox Add-ons:
[addons.mozilla.org/firefox/addon/mnemo](https://addons.mozilla.org/firefox/addon/mnemo/). It needs Firefox 142 or newer
on desktop.

## How it works

When you finish an eligible section, an eye-shaped recall mark appears below it. Open the eye to see a few questions grounded in that section; the text can blur while you try to remember. Answer in your head, then close the questions and carry on. There is no typing and no separate chat.

Select a word or phrase and press the eye under it to get an explanation in context. The word stays underlined while the tab is open.

mnemo starts automatically on article-like pages by default. You can switch automatic start off, disable mnemo for a particular site, or start it manually from the toolbar. It does not run in private windows.

The browser side panel has three views:

- **Reading** — a vertical line down the article's main headings that fills as you scroll. Each recall you've passed shows as an eye with its section's title: open while it waits, closed once you've recalled it, with the questions underneath.
- **Vocabulary** — the words you looked up on this page, above its ten most central terms.
- **Settings** — accent colour, automatic start, text blur, AI provider and data controls.

The eye is mnemo's visual cue, not a question mark. Its default accent is turquoise; choose another neon preset or any custom colour in Settings.

## Screenshots

<p align="center">
  <img src="docs/amo/screenshot-2.png" alt="mnemo's reading line beside recall questions under a blurred section" width="49%">
  <img src="docs/amo/screenshot-1.png" alt="Three recall questions under a blurred section" width="49%">
</p>
<p align="center"><sub>Recall in the page, next to the reading line.</sub></p>
<p align="center">
  <img src="docs/amo/screenshot-3.png" alt="A word explained in context, in a card under it" width="49%">
  <img src="docs/amo/screenshot-4.png" alt="The same recall on Wikipedia's dark theme, with the panel in dark mode" width="49%">
</p>
<p align="center"><sub>A word explained in context, and the same page in dark mode.</sub></p>

## What mnemo remembers

Only your settings are stored. Everything mnemo works out about a page (recall questions, central terms, words you looked up) is held in memory while the tab is open and forgotten when you close it or stop mnemo. Article text is never saved.

To generate questions and explanations, mnemo sends the relevant section text and request details to the AI provider you choose. With your own account, the request goes directly from the browser to that provider (or to your own computer, with a local model). With the free trial, it goes through mnemo's Worker service. Page URLs are not sent with these model requests. See the [privacy policy](docs/privacy.md) for the full details.

## AI access

- **Free trial:** requests go through the Cloudflare Worker in `worker/`. The trial has per-install, per-IP and monthly limits.
- **Your own account:** in **Settings**, pick Anthropic, OpenAI, Google Gemini, OpenRouter, Runware or a local server (Ollama, LM Studio) and connect it. mnemo picks that provider's fast model, which you can change from your account's model list. The provider bills you directly; a local model is free.

## Repository layout

```text
mnemo/
  extension/   Firefox extension (TypeScript, React panel, esbuild)
  worker/      Cloudflare Worker for the limited free trial
  hooks/       Optional Stick-related capture hook (Stick is a separate project)
  backend/     Earlier Python backend, retained for reference; not used by the extension
  docs/        Product notes, privacy policy, screenshots and release materials
```

## Development

Run the trial Worker locally (requires `RUNWARE_API_KEY` or `ANTHROPIC_API_KEY`, plus `IP_SALT`, in `worker/.dev.vars`):

```sh
cd worker
npm install
npm run db:local
npm run dev                 # http://localhost:8787
npm test
```

Build and run the extension against that local Worker:

```sh
cd extension
npm install
MNEMO_WORKER_URL=http://localhost:8787 npm run build
npm run firefox
npm run typecheck
```

Plain `npm run build` uses the deployed Worker URL configured in `extension/build.mjs`. To load the build manually, open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on…**, and select `extension/dist/manifest.json`. Firefox removes temporary add-ons when it restarts.

## Deploying

1. **Worker (once):** create the D1 database with `npx wrangler d1 create mnemo-trial`, put the printed `database_id` in `wrangler.jsonc`, then run `npm run db:remote`. Add `RUNWARE_API_KEY` (or `ANTHROPIC_API_KEY` with `UPSTREAM` set to `anthropic`) and `IP_SALT` as Wrangler secrets, then run `npm run deploy`. Trial limits and budgets are set in `wrangler.jsonc`.
2. **Extension:** run `npm run build`. The default Worker URL is in `extension/build.mjs`; change it there if you deploy your own Worker.
3. **Signing / Mozilla Add-ons:** create API credentials in the Add-ons Developer Hub and export them as `WEB_EXT_API_KEY` and `WEB_EXT_API_SECRET`, then run `npm run sign` for a signed, self-distributed `.xpi`. For a public listing, submit `dist/` and the source package from `npm run source-zip`; reviewers rebuild from `README-build.md`.

## License

MIT, see [LICENSE](LICENSE).
