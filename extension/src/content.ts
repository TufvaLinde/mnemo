import type { Article, Hello, PageCommand, PageMeta } from "./lib/contract";
import { autoBlocked, extractSections, looksLikeArticle, pickRoot, pickTitle, quizRanges, type TrackedSection } from "./page/extract";
import { Lookup } from "./page/lookup";
import { QuizBlocks } from "./page/quiz";
import { RecallBlocks } from "./page/recall";
import { Overlay, ask, h, send } from "./page/ui";
import { applyAccent } from "./lib/accent";
import { setBlurEnabled } from "./page/blur";
import type { Settings } from "./lib/store";

/**
 * Injected on every page, but idle until mnemo starts: automatically when the page reads like an article (and the
 * site isn't switched off), or when you click the toolbar button. In single-page apps such as Feedly it watches for
 * a new article in the reading pane and starts over on it.
 */

declare global {
  interface Window {
    __mnemo?: { stop: () => void };
    __mnemoBoot?: boolean;
  }
}

interface Running {
  url: string;
  stop: () => void;
  meta: (m: PageMeta) => void;
  scrollTo: (key: string) => void;
}

const stripHash = (url: string) => url.split("#")[0];

function run(root: Element, sections: TrackedSection[], auto: boolean): Running {
  const article: Article = { url: stripHash(location.href), title: pickTitle(root), sections: sections.map((s) => s.data) };
  const overlay = new Overlay();
  // The panel lists every recall and quiz block, in the order they sit on the page.
  let itemsTimer: number | undefined;
  const sendItems = () => {
    window.clearTimeout(itemsTimer);
    itemsTimer = window.setTimeout(() => {
      const items = [...recall.items(), ...quizzes.items()].sort((a, b) => {
        const x = hostOf(a.key);
        const y = hostOf(b.key);
        if (!x || !y) return 0;
        return x.compareDocumentPosition(y) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
      });
      send({ type: "mnemo:items", items });
    }, 50);
  };
  const recall = new RecallBlocks(sections, sendItems);
  const quizzes = new QuizBlocks(quizRanges(sections), sections);
  const hostOf = (key: string) => {
    const [kind, n] = key.split(":");
    return kind === "r" ? recall.host(Number(n)) : quizzes.host(Number(n));
  };
  const lookup = new Lookup(overlay, root);

  let lastProgressSent = 0;
  let lastSentIdx = -1;
  let scheduled = false;

  const measure = () => {
    scheduled = false;
    const now = performance.now();
    const vh = window.innerHeight;
    let idx = 0;
    let completedNow = false;
    sections.forEach((s, i) => {
      if (s.start.isConnected && s.start.getBoundingClientRect().top < vh * 0.45) idx = i;
    });
    const atBottom = window.scrollY + vh >= document.documentElement.scrollHeight - 4;
    sections.forEach((s, i) => {
      if (s.completed || !s.end.isConnected) return;
      const pastEnd = s.end.getBoundingClientRect().bottom < vh * 0.6 || (i === sections.length - 1 && atBottom);
      if (!pastEnd) return;
      s.completed = true;
      completedNow = true;
      recall.reveal(i);
      send({ type: "mnemo:section_complete", position: i });
    });
    const rootRect = root.getBoundingClientRect();
    const progress = Math.min(1, Math.max(0, -rootRect.top / Math.max(1, rootRect.height - vh)));
    if (idx !== lastSentIdx || completedNow || now - lastProgressSent > 1500) {
      lastSentIdx = idx;
      lastProgressSent = now;
      send({ type: "mnemo:progress", progress, completed: sections.flatMap((s, i) => (s.completed ? [i] : [])) });
    }
  };

  // Feedly and similar apps scroll an inner pane, not the window: listen on the capture phase to catch both.
  const onScroll = () => {
    if (!scheduled) {
      scheduled = true;
      requestAnimationFrame(measure);
    }
  };
  const ticker = window.setInterval(measure, 2000);
  document.addEventListener("scroll", onScroll, { passive: true, capture: true });

  send({ type: "mnemo:article", article, auto });
  sendItems();
  void showIntroOnce(overlay);
  measure();

  return {
    url: article.url,
    stop: () => {
      window.clearInterval(ticker);
      window.clearTimeout(itemsTimer);
      document.removeEventListener("scroll", onScroll, { capture: true });
      lookup.destroy();
      quizzes.destroy();
      recall.destroy();
      overlay.destroy();
    },
    meta: (m) => {
      for (const x of m.sections) {
        const s = sections[x.position];
        if (!s) continue;
        s.testworthy = x.testworthy;
        s.recalled = s.recalled || x.recalled;
      }
      recall.update();
      lookup.restore(m.lookups);
    },
    scrollTo: (key) => hostOf(key)?.scrollIntoView({ behavior: "smooth", block: "center" }),
  };
}

async function showIntroOnce(overlay: Overlay) {
  const { introSeen } = await browser.storage.local.get("introSeen");
  if (introSeen) return;
  await browser.storage.local.set({ introSeen: true });
  const toast = h(
    "div",
    { class: "toast", attrs: { role: "status" } },
    h("strong", {}, h("span", { class: "dot" }), "mnemo is reading along"),
    "After each section, a Recall block asks what you remember. Select any word to have it explained.",
  );
  toast.addEventListener("click", () => toast.remove());
  overlay.fixed.append(toast);
  window.setTimeout(() => toast.remove(), 12000);
}

/** Page-side settings. The accent colour lives on <html> as CSS variables, so every mnemo shadow root (and lookup marks) inherits it. */
function syncSettings() {
  const root = document.documentElement;
  const read = async () => {
    const { settings } = (await browser.storage.local.get("settings")) as { settings?: Partial<Settings> };
    applyAccent(root, settings?.accent);
    setBlurEnabled(settings?.blurWhileAsked ?? true);
  };
  void read();
  browser.storage.onChanged.addListener((changes) => {
    if ("settings" in changes) void read();
  });
}

function boot() {
  window.__mnemoBoot = true;
  syncSettings();
  let running: Running | null = null;
  let auto = false;
  let url = stripHash(location.href);
  let attempt = 0;
  let pending: number | undefined;

  const start = (manual: boolean): boolean => {
    const root = pickRoot();
    const sections = extractSections(root);
    if (!sections.length) return false;
    if (!manual && !looksLikeArticle(root, sections)) return false;
    running?.stop();
    running = run(root, sections, !manual);
    window.__mnemo = { stop };
    return true;
  };

  const stop = () => {
    running?.stop();
    running = null;
    delete window.__mnemo;
  };

  // Content in apps like Feedly arrives after load: try a few times before giving up on this URL.
  const tryAuto = () => {
    window.clearTimeout(pending);
    if (!auto || running) return;
    if (start(false) || ++attempt >= 4) return;
    pending = window.setTimeout(tryAuto, 1500);
  };

  browser.runtime.onMessage.addListener((raw: unknown) => {
    const msg = raw as PageCommand;
    switch (msg.type) {
      case "mnemo:ping":
        return Promise.resolve(running ? running.url : null);
      case "mnemo:start":
        return Promise.resolve(running ? true : start(true));
      case "mnemo:stop":
        stop();
        send({ type: "mnemo:stopped" });
        return Promise.resolve(true);
      case "mnemo:meta":
        running?.meta(msg);
        return undefined;
      case "mnemo:scroll_to":
        running?.scrollTo(msg.key);
        return undefined;
    }
    return undefined;
  });

  // Single-page apps change the URL without reloading: a new path means a new article.
  window.setInterval(() => {
    const now = stripHash(location.href);
    if (now === url) return;
    url = now;
    if (running) {
      stop();
      send({ type: "mnemo:stopped" });
    }
    attempt = 0;
    pending = window.setTimeout(tryAuto, 1200);
  }, 1000);

  window.addEventListener("pagehide", () => {
    if (running) send({ type: "mnemo:stopped" });
    stop();
  });

  if (window.top !== window) return; // never auto-start inside frames
  ask<Hello>({ type: "mnemo:hello", url: location.href })
    .then((hello) => {
      auto = hello.auto && !autoBlocked(location.hostname, []);
      if (auto) pending = window.setTimeout(tryAuto, 800);
    })
    .catch(() => undefined);
}

if (!window.__mnemoBoot) boot();
