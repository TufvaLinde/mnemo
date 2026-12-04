# mnemo

**A Firefox reading companion that helps you remember what you read.** mnemo puts short recall prompts, quizzes and word explanations inside the page, so you can keep reading instead of switching to a separate study app.

## Install

mnemo is submitted to Firefox Add-ons and awaiting review. Once it's approved it will be at
[addons.mozilla.org/firefox/addon/mnemo](https://addons.mozilla.org/firefox/addon/mnemo/). It needs Firefox 142 or newer
on desktop.

## How it works

When you finish an eligible section, an eye-shaped recall mark appears below it. Open the eye to see a few questions grounded in that section; the text can blur while you try to remember. Answer in your head, then close the questions and carry on. There is no typing and no separate chat.

Long chapters and pages can also have a quiz block. It asks multiple-choice questions and, in some cases, a longer question you can answer in writing for feedback. Select a word or phrase and choose **Explain** to get an explanation in context and save it to **Vocabulary**.

mnemo starts automatically on article-like pages by default. You can switch automatic start off, disable mnemo for a particular site, or start it manually from the toolbar. It does not run in private windows.

The browser side panel has three views:

- **Reading** — page progress, section outline, recalled sections and quiz results.
- **Vocabulary** — concepts and words from your reading, with their descriptions and any saved explanation.
- **Settings** — accent colour, automatic start, text blur, AI provider, optional Stick connection and data controls.

The eye is mnemo's visual cue, not a question mark. Its default accent is bright magenta; choose another neon preset or any custom colour in Settings.

## Screenshots

<p align="center">
  <img src="docs/amo/screenshot-4.png" alt="mnemo's Reading panel beside recall questions in an article" width="49%">
  <img src="docs/amo/screenshot-1.png" alt="Three section recall questions with controls to save selected questions" width="49%">
</p>
<p align="center"><sub>Recall in the page, with progress and section context in the Reading panel.</sub></p>

<p align="center">
  <img src="docs/amo/screenshot-2.png" alt="A multiple-choice quiz opened in the page" width="49%">
  <img src="docs/amo/screenshot-3.png" alt="mnemo's learning and vocabulary views" width="49%">
</p>
<p align="center"><sub>Page quizzes and mnemo's Reading and Vocabulary views.</sub></p>

## What mnemo remembers

Reading progress, section summaries and concepts, recall questions, quiz results, vocabulary and settings are kept in Firefox's local extension storage. Article text is held in memory while its tab is open; it is not saved.

To generate questions and explanations, mnemo sends the relevant section text and request details to the AI provider you choose. With your own Anthropic or Runware key, the request goes directly from the browser to that provider. With the free trial, it goes through mnemo's Worker service. Page URLs are not sent with these model requests. See the [privacy policy](docs/privacy.md) for the full details.

The optional Stick connection is off until you connect it. It can send selected recall questions, quiz results and other learning activity to your Stick space. mnemo works without Stick.

## AI access

- **Free trial:** requests go through the Cloudflare Worker in `worker/`. The trial has per-install, per-IP and monthly limits.
- **Your own key:** add an Anthropic or Runware API key in **Settings**; that provider bills you directly.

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
