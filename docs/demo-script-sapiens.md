# mnemo live demo — first draft

**Target run time:** 4 minutes, with a 60-second fallback. Written for the current Firefox extension (0.1.4), not the retired backend demo. Use your own API key for a predictable run; the trial has usage limits. The event slot is not confirmed.

## Before people arrive

- Load the current build in Firefox and keep it open. If it is not already loaded, use `about:debugging` → **This Firefox** → **Load Temporary Add-on…** → `extension/dist/manifest.json`. Temporary add-ons are removed when Firefox restarts.
- Open a clean, long article in a normal (not private) Firefox window. Wikipedia’s **Consistent hashing** article is a suitable fallback. Confirm mnemo is on, the current build answers a prompt, and the quiz and Explain actions work.
- Set an API key in **Settings** or confirm the free trial is available. Keep the article and Firefox zoom at a comfortable size. Turn off notifications and close unrelated tabs.
- Have a second browser tab ready with a page you have already tested. Don't depend on Wi-Fi or a fresh install during the pitch.
- Do not present the old `docs/demo.md` sequence: it describes the retired Python backend, Nexla, Telegram and a UI that no longer exists.

## Live run

### 0:00–0:25 — Set up the problem

**Say:** “When I read something useful, I often reach the end with a vague sense of familiarity. Familiarity feels like learning, but it doesn't tell me what I can actually recall. mnemo is a small Firefox reading companion that gives me a chance to retrieve what I just read.”

**Show:** Keep the article visible. Point out that this is an ordinary web page in Firefox.

### 0:25–1:15 — Show a section check

**Do:** Scroll through a section until it is marked read. Point to the mnemo eye at the section boundary and open it. If the text blurs, mention that this helps you answer from memory.

**Say:** “After a section, mnemo offers a few questions grounded in that text. I answer in my head. There’s nothing to type and no separate chat to manage.”

**Do:** Read the questions and answer one aloud in your own words. Fold the block closed when done.

### 1:15–2:05 — Show the page quiz

**Do:** Scroll to the page-end quiz block and open it. Answer one multiple-choice question. If an applied question appears and time allows, answer it briefly in writing.

**Say:** “The page quiz checks the larger picture. Some quizzes also offer an applied question; if I write an answer, mnemo can give feedback.”

### 2:05–2:35 — Explain a word in context

**Do:** Select a word or phrase in the article and choose **Explain**. Show the explanation and underline, then open the **Vocabulary** tab in the side panel.

**Say:** “A word I look up is saved with its context, so it’s easy to find again.”

### 2:35–3:15 — Show the companion panel

**Do:** Open the toolbar sidebar if it is closed. Show **Reading**: progress, sections, recalled count and quiz result. Then show **Vocabulary**. Briefly point out **Settings** for the on/off switch and model key.

**Say:** “The page stays the focus. The panel gives me a light record of what I’ve read and looked up.”

### 3:15–3:45 — Explain what mnemo keeps

**Say:** “Progress and vocabulary stay in this browser. Article text is held in memory while the tab is open and isn’t saved. To generate questions, the section text is sent to the model provider I chose, or through the limited trial service. I can switch mnemo off in Settings or per site.”

### 3:45–4:00 — Close

**Say:** “mnemo makes reading a little more active: read a section, retrieve it, and keep track of what you want to remember. I’m building it as a Firefox add-on, and I’m looking for feedback on when a prompt feels helpful versus interruptive.”

## 60-second version

1. “mnemo is a Firefox reading companion that helps turn reading into recall.”
2. Show one section finishing; open the eye and answer one recall question.
3. Show one word explanation and the Vocabulary tab.
4. Close: “The questions are grounded in the page. Progress stays in this browser; section text is sent to the model provider for question generation. I’m looking for feedback on how to make the checks useful without interrupting reading.”

## Recovery plan

- **No network or model response:** use questions and a quiz you generated on the same tested build beforehand. Say clearly that this is a recorded/example output, not a live model response.
- **The page does not activate:** start mnemo with the toolbar button, or use the already-tested fallback article. Do not spend stage time debugging a site.
- **No slot or no display:** deliver the 60-second explanation conversationally and show the extension only if a suitable screen is available.

## Claims to keep precise

- Say “offers questions after a section” rather than “interrupts automatically”: the current flow reveals a recall block at the section boundary for the reader to open.
- Say “page progress, recalled sections, quiz results and vocabulary” rather than claiming a cross-article learner model or adaptive spaced repetition in the extension itself.
- Stick is optional and separate; mention it only if you have tested the connection and want to discuss it.
- Keep Mozilla publication status separate from the demo: 0.1.4 is built, but the public listing has not been submitted.
