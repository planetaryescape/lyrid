import { mkdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { KeptAnswer, Reading, ReadingNote } from "@lyrid/capture/reading";
import puppeteer from "puppeteer-core";

const PORT = Number(process.env.GALLERY_PORT ?? "4710");
const SERVE_ONLY = process.argv.includes("--serve");
const DIST_DIR = join(import.meta.dir, "..", "dist");
const OUT_DIR = join(
  homedir(),
  "code/planetaryescape/.orchestrate/lyrid-in-page-design-review/evidence/r1/frame",
);

const PARAGRAPHS = [
  "Most reading tools assume you want to leave the page behind. They pull an essay into a private room, strip its typography, and surround it with panels that compete for attention.",
  "A calmer pattern borrows from the paper margin. The author's column keeps its width and rhythm, while notes sit quietly to the right at the height of the line they belong to.",
  "Speed matters more than feature count when you are midway through a difficult paragraph. Waiting even two seconds for a sidebar to assemble breaks the chain of thought.",
  "Critics often argue that inline commentary distracts from sustained reading. Yet centuries of scholarly glosses suggest the opposite when the secondary voice stays visually lighter than the text.",
  "Every tool makes a silent claim about whose words count most. When automated summaries wear the same ink and weight as the author, readers lose track of who said what.",
  "In practice, most online articles mix sturdy evidence with hasty leaps. Having a quiet prompt beside an unstated premise helps you pause before accepting the conclusion.",
  "Good marginalia also remembers what you already know. A line that echoes a note you wrote last spring is more useful than a generic definition you could guess from context.",
  "When the viewport narrows, forcing a column of cards beside the text ruins both. Folding notes into small markers and opening only one card at a time respects the screen.",
  "Finally, a reader's own pen should never look like software chrome. Writing a sentence in your own hand turns passive agreement into something you can return to months later.",
  "The measure of a reading tool is not how many buttons it offers, but how much of the essay stays with you after you close the tab.",
];

const HASH = "a".repeat(64);

function makeReading(
  mode: string,
  extraNotes: ReadingNote[] = [],
  extraKept: KeptAnswer[] = [],
): Reading {
  const emptyish =
    mode === "empty" || mode === "writing" || mode === "no-service";
  return {
    articleId: "art_slow_interfaces",
    title: "The craft of slow interfaces and quiet margins",
    readUrl: "https://reader.example.test/read/art_slow_interfaces",
    minutes: 7,
    finished: false,
    answers: {
      available: mode !== "no-service",
      settingsUrl: "https://reader.example.test/account/services",
    },
    paragraphs: PARAGRAPHS,
    summary: {
      status:
        mode === "empty" || mode === "no-service"
          ? "none"
          : mode === "writing"
            ? "writing"
            : "ready",
      thesis: emptyish
        ? null
        : "Reading tools serve comprehension best when they preserve the original page and separate the author's print, Lyrid's quiet pencil notes, and the reader's own pen.",
      gist: emptyish
        ? null
        : "Instead of extracting articles into heavy sidebars, placing low-contrast notes beside their source lines keeps focus on the prose, exposes hidden assumptions, and adapts gracefully to narrow screens.",
      flow: emptyish
        ? null
        : "The essay contrasts stripped reader modes with paper marginalia, answers the distraction critique, and closes with typographic hierarchy as the foundation of durable reading.",
      ideas: emptyish
        ? []
        : [
            {
              id: "idea_1",
              label: "Margin placement preserves reading flow",
              detail:
                "Keeping notes beside their lines avoids context switches into disconnected panels.",
              role: "premise",
              paragraphs: [1, 2],
            },
            {
              id: "idea_2",
              label: "Latency breaks comprehension mid-sentence",
              detail:
                "Even a short wait disrupts working memory while parsing a dense argument.",
              role: "evidence",
              paragraphs: [3],
            },
            {
              id: "idea_3",
              label: "Inline commentary risks distraction",
              detail:
                "Critics worry extra voices interrupt deep attention unless kept visually subdued.",
              role: "counterpoint",
              paragraphs: [4],
            },
            {
              id: "idea_4",
              label: "Three distinct hands prevent voice confusion",
              detail:
                "Author print, quiet pencil notes, and personal pen marks make ownership obvious.",
              role: "claim",
              paragraphs: [5, 9],
            },
            {
              id: "idea_5",
              label: "Retention is the real metric of a reader",
              detail:
                "Success is what stays with the reader afterward, not toolbar density.",
              role: "conclusion",
              paragraphs: [10],
            },
          ],
      links: emptyish
        ? []
        : [
            { from: "idea_1", to: "idea_4", relation: "supports" },
            { from: "idea_2", to: "idea_1", relation: "illustrates" },
            { from: "idea_3", to: "idea_1", relation: "contrasts" },
            { from: "idea_4", to: "idea_5", relation: "leads_to" },
          ],
    },
    margin: {
      settling: false,
      status:
        mode === "empty" || mode === "no-service" || mode === "deferred-check"
          ? "none"
          : mode === "writing"
            ? "writing"
            : "ready",
      notes:
        emptyish || mode === "deferred-check"
          ? []
          : [
              {
                id: "m_1",
                kind: "assumption",
                fallacyName: null,
                content:
                  "Assumes the original site's typography is worth preserving. On cluttered news pages, stripping layout is often why readers leave in the first place ¶1.",
                source: null,
                anchor: {
                  text: "pull an essay into a private room, strip its typography",
                  paragraphIndex: 0,
                  occurrence: 0,
                  paragraphHash: HASH,
                },
                viewed: true,
              },
              {
                id: "m_2",
                kind: "strong_point",
                fallacyName: null,
                content:
                  "Anchoring commentary to the exact line height removes the visual search cost that makes sidebars feel detached from prose ¶2.",
                source: null,
                anchor: {
                  text: "sit quietly to the right at the height of the line",
                  paragraphIndex: 1,
                  occurrence: 0,
                  paragraphHash: HASH,
                },
                viewed: false,
              },
              {
                id: "m_3",
                kind: "unsupported",
                fallacyName: null,
                content:
                  "The two-second threshold is asserted without citing attention or response-time studies; Card et al.'s classic 1-second flow boundary is actually tighter ¶3.",
                source: null,
                anchor: {
                  text: "Waiting even two seconds for a sidebar to assemble",
                  paragraphIndex: 2,
                  occurrence: 0,
                  paragraphHash: HASH,
                },
                viewed: false,
              },
              {
                id: "m_4",
                kind: "tension",
                fallacyName: null,
                content:
                  "Historical glosses were written by scholars for repeat study, whereas casual web reading may be more vulnerable to visual interruption ¶4.",
                source: {
                  title: "Marginalia and active memory",
                  excerpt:
                    "Glossed editions worked because readers returned to the same page across months, not on a single hurried pass.",
                  readUrl:
                    "https://reader.example.test/read/art_marginalia_memory",
                },
                anchor: {
                  text: "centuries of scholarly glosses suggest the opposite",
                  paragraphIndex: 3,
                  occurrence: 0,
                  paragraphHash: HASH,
                },
                viewed: true,
              },
              {
                id: "m_5",
                kind: "crux",
                fallacyName: null,
                content:
                  "This visual separation of voices is the central design bet of the essay: without it, commentary blurs into the author's authority ¶5.",
                source: null,
                anchor: {
                  text: "When automated summaries wear the same ink and weight",
                  paragraphIndex: 4,
                  occurrence: 0,
                  paragraphHash: HASH,
                },
                viewed: false,
              },
              {
                id: "m_6",
                kind: "fallacy",
                fallacyName: "false dilemma",
                content:
                  "Frames the choice as either passive belief or margin prompts, overlooking readers who pause and question claims without tooling ¶6.",
                source: null,
                anchor: {
                  text: "helps you pause before accepting the conclusion",
                  paragraphIndex: 5,
                  occurrence: 0,
                  paragraphHash: HASH,
                },
                viewed: false,
              },
              {
                id: "m_7",
                kind: "cross_reference",
                fallacyName: null,
                content:
                  "Connects directly to your spring note on commonplace books: retrieval beats summary when an idea hooks onto an existing memory ¶7.",
                source: {
                  title: "Notes on commonplace books",
                  excerpt:
                    "A quote only sticks when it collides with a thought you already wrote down.",
                  readUrl: null,
                },
                anchor: {
                  text: "echoes a note you wrote last spring",
                  paragraphIndex: 6,
                  occurrence: 0,
                  paragraphHash: HASH,
                },
                viewed: false,
              },
              {
                id: "m_8",
                kind: "question",
                fallacyName: null,
                content:
                  "Which articles from the past month stayed with you longest, and did you mark them while reading? ¶10",
                source: null,
                anchor: {
                  text: "how much of the essay stays with you after you close the tab",
                  paragraphIndex: 9,
                  occurrence: 0,
                  paragraphHash: HASH,
                },
                viewed: false,
              },
              {
                id: "m_offpage",
                kind: "context",
                fallacyName: null,
                content:
                  "Earlier draft included a paragraph on print footnotes that the publisher removed before release. Readers comparing editions can still read this note in full ¶8.",
                source: null,
                anchor: {
                  text: "paragraph removed from live edition",
                  paragraphIndex: 8,
                  occurrence: 0,
                  paragraphHash: HASH,
                },
                viewed: false,
              },
            ],
    },
    marks:
      mode === "empty"
        ? []
        : [
            {
              id: "mk_1",
              kind: "highlight",
              color: "yellow",
              anchor: {
                text: "a reader's own pen should never look like software chrome",
                paragraphIndex: 8,
                occurrence: 0,
                paragraphHash: HASH,
              },
              createdAt: Date.now() - 3_600_000,
            },
          ],
    notes:
      mode === "empty"
        ? []
        : [
            ...extraNotes,
            {
              id: "n_1",
              body: "This is why italic serif works so well for personal notes: it immediately feels handwritten rather than generated.",
              formatted: false,
              anchor: {
                text: "a reader's own pen should never look like software chrome",
                paragraphIndex: 8,
                occurrence: 0,
                paragraphHash: HASH,
              },
              markId: "mk_1",
              marginNoteId: null,
              prompt: null,
              createdAt: Date.now() - 1_800_000,
              updatedAt: Date.now() - 1_800_000,
            },
            {
              id: "n_reply_1",
              body: "Fair counterpoint — on messy news sites I still prefer reading in Lyrid directly, but on well-set blogs staying on the page is much nicer.",
              formatted: false,
              anchor: null,
              markId: null,
              marginNoteId: "m_4",
              prompt: null,
              createdAt: Date.now() - 900_000,
              updatedAt: Date.now() - 900_000,
            },
            {
              id: "n_whole",
              body: "Revisit the three-hand hierarchy before designing the mobile reading sheet.",
              formatted: false,
              anchor: null,
              markId: null,
              marginNoteId: null,
              prompt: null,
              createdAt: Date.now() - 600_000,
              updatedAt: Date.now() - 600_000,
            },
          ],
    kept:
      mode === "empty"
        ? []
        : [
            ...extraKept,
            {
              id: "k_1",
              answerId: "ans_kept_1",
              mode: "explain",
              question: null,
              anchor: {
                text: "Folding notes into small markers and opening only one card at a time",
                paragraphIndex: 7,
                occurrence: 0,
                paragraphHash: HASH,
              },
              marginNoteId: null,
              turns: [
                {
                  role: "assistant",
                  content:
                    "On narrow screens, a fixed margin squeezes line length below a comfortable measure. Using subtle line-end markers keeps the prose intact while still showing where notes live ¶8.",
                },
              ],
              keptAt: Date.now() - 2_400_000,
            },
            {
              id: "k_article",
              answerId: "ans_article_1",
              mode: "article",
              question: "What is the essay's main architectural claim?",
              anchor: null,
              marginNoteId: null,
              turns: [
                {
                  role: "user",
                  content: "What is the essay's main architectural claim?",
                },
                {
                  role: "assistant",
                  content:
                    "Keep the original article's typography intact and assign **distinct visual voices** to author print, Lyrid's quiet pencil notes, and the reader's personal pen ¶2, ¶5.\n\nWhen the viewport narrows, replace the gutter with line-end markers and one card at a time ¶8.",
                },
              ],
              keptAt: Date.now() - 1_200_000,
            },
          ],
  };
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
};

function stubScript(): string {
  return `
(() => {
  const params = new URLSearchParams(location.search);
  const scenario = params.get("scenario") || "margin-rest";
  const sessionStore = new Map();
  let accessRestored = false;
  window.chrome = {
    runtime: {
      async sendMessage(msg) {
        if (msg?.type === "readingSession") {
          if ((scenario === "access-needed" || scenario === "access-needed-mid") && !accessRestored) {
            return {
              ok: false,
              reason: "needs_access",
              message: "Lyrid needs your permission to show notes and answers here.",
            };
          }
          if (scenario === "inactive") {
            return {
              ok: false,
              reason: "inactive",
              message: "Click Lyrid to work on this page again.",
            };
          }
          return {
            ok: true,
            session: {
              articleId: "art_slow_interfaces",
              origin: location.origin,
              readUrl: "https://reader.example.test/read/art_slow_interfaces",
              token: "mrg_gallery_synthetic_token",
              title: "The craft of slow interfaces and quiet margins",
            },
          };
        }
        if (msg?.type === "restoreReadingAccess") {
          if (scenario === "access-needed-mid") {
            accessRestored = true;
            return { ok: true };
          }
          return {
            ok: false,
            message: "Sign in to Lyrid in another tab, then click Allow access again.",
            accountUrl: "https://reader.example.test/account",
          };
        }
        return undefined;
      },
    },
    storage: {
      session: {
        async get(key) {
          return sessionStore.has(key) ? { [key]: sessionStore.get(key) } : {};
        },
        async set(items) {
          for (const [k, v] of Object.entries(items)) sessionStore.set(k, v);
        },
        async remove(key) {
          sessionStore.delete(key);
        },
      },
    },
  };
})();
`;
}

function hostHtml(scenario: string, theme: "light" | "dark"): string {
  const isPanel = scenario.startsWith("panel-");
  const isPopover = scenario === "margin-popover";
  const view = isPanel ? "panel" : "margin";
  const bg = theme === "dark" ? "#181614" : "#faf8f5";
  const fg = theme === "dark" ? "#e9e5e0" : "#201d1b";
  const muted = theme === "dark" ? "#9e948b" : "#6f675f";
  const border =
    theme === "dark" ? "rgba(255,255,255,0.1)" : "rgba(32,29,27,0.1)";

  const paragraphsHtml = PARAGRAPHS.map(
    (p, i) => `<p data-para="${i}">${p}</p>`,
  ).join("\n");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="color-scheme" content="${theme}" />
  <title>Gallery · ${scenario} (${theme})</title>
  <style>
    @font-face { font-family: "Newsreader"; src: url("/newsreader.woff2") format("woff2"); }
    @font-face { font-family: "DM Sans"; src: url("/dm-sans.woff2") format("woff2"); }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      background: ${bg};
      color: ${fg};
      font: 400 19px / 1.72 "Newsreader", Georgia, serif;
    }
    .page {
      position: relative;
      max-width: 1120px;
      margin: 0 auto;
      padding: 40px 32px 120px;
    }
    article {
      width: 620px;
      margin-left: ${isPanel ? "64px" : "48px"};
    }
    h1 {
      font: 400 34px / 1.18 "Newsreader", Georgia, serif;
      margin: 0 0 8px;
      letter-spacing: -0.02em;
    }
    .meta {
      font: 400 13px / 1.4 "DM Sans", system-ui, sans-serif;
      color: ${muted};
      margin: 0 0 28px;
      padding-bottom: 18px;
      border-bottom: 1px solid ${border};
    }
    p { margin: 0 0 22px; }
    iframe.margin-frame {
      position: absolute;
      top: 0;
      left: 700px;
      width: 340px;
      height: 1500px;
      border: 0;
      background: transparent;
    }
    iframe.popover-frame {
      position: fixed;
      top: 168px;
      left: 140px;
      width: 380px;
      height: 480px;
      border: 0;
      background: transparent;
    }
    iframe.panel-frame {
      position: fixed;
      top: 0;
      right: 0;
      width: 380px;
      height: 100vh;
      border: 0;
    }
  </style>
</head>
<body>
  <div class="page">
    <article>
      <h1>The craft of slow interfaces and quiet margins</h1>
      <div class="meta">example.test · 7 min read</div>
      ${paragraphsHtml}
    </article>
    <iframe
      id="frame"
      title="Lyrid reading tools"
      class="${isPanel ? "panel-frame" : isPopover ? "popover-frame" : "margin-frame"}"
    ></iframe>
  </div>
  <script>
    const scenario = ${JSON.stringify(scenario)};
    const theme = ${JSON.stringify(theme)};
    const isPopover = ${JSON.stringify(isPopover)};
    const view = ${JSON.stringify(view)};
    const iframe = document.getElementById("frame");
    window.__galleryReady = false;
    window.__lastCards = null;
    window.__port = null;
    window.__tops = {};
    iframe.addEventListener("load", () => {
      const channel = new MessageChannel();
      const port = channel.port1;
      window.__port = port;
      port.onmessage = (event) => {
        const msg = event.data;
        if (!msg) return;
        if (msg.type === "ready") {
          const article = document.querySelector("article");
          const bottom = Math.ceil(article.getBoundingClientRect().bottom + window.scrollY);
          port.postMessage({
            type: "surface",
            surface: {
              theme,
              layout: isPopover ? "popover" : "gutter",
              width: isPopover ? 380 : 340,
              contentBottom: bottom,
              blocked: [],
              plate: false,
              viewportHeight: window.innerHeight,
            },
          });
          if (scenario === "panel-ask") port.postMessage({ type: "showTab", tab: "ask" });
          if (
            scenario === "panel-notes" ||
            scenario === "panel-note-edit" ||
            scenario === "panel-kept-open"
          ) {
            port.postMessage({ type: "showTab", tab: "notes" });
            port.postMessage({ type: "placed", tops: { "margin:m_offpage": null } });
          }
          if (scenario === "access-needed") {
            setTimeout(() => { window.__galleryReady = true; }, 350);
          }
          if (scenario === "access-needed-mid") {
            const p5 = document.querySelector('p[data-para="5"]');
            const top = p5 ? Math.round(p5.getBoundingClientRect().top + window.scrollY) : 640;
            port.postMessage({
              type: "start",
              action: "ask",
              live: {
                passage: { text: "Having a quiet prompt beside an unstated premise helps you pause" },
                sentence: "Having a quiet prompt beside an unstated premise helps you pause before accepting the conclusion.",
                top,
              },
            });
            setTimeout(() => { window.__galleryReady = true; }, 380);
          }
        } else if (msg.type === "anchors") {
          const tops = {};
          const paras = document.querySelectorAll("p[data-para]");
          for (const item of msg.items) {
            if (item.id === "margin:m_offpage") {
              tops[item.id] = null;
              continue;
            }
            const idx = item.anchor.paragraphIndex ?? 0;
            const p = paras[idx];
            tops[item.id] = p ? Math.round(p.getBoundingClientRect().top + window.scrollY) : null;
          }
          window.__tops = tops;
          port.postMessage({ type: "placed", tops });
          if (window.__didInitialOpen) return;
          window.__didInitialOpen = true;
          setTimeout(() => {
            if (
              scenario === "margin-note-open" ||
              scenario === "margin-popover" ||
              scenario === "margin-undo"
            ) {
              port.postMessage({ type: "open", id: "margin:m_4" });
            } else if (scenario === "margin-own-note-edit") {
              port.postMessage({ type: "open", id: "note:n_1" });
            } else if (scenario === "margin-ask-box") {
              port.postMessage({
                type: "start",
                action: "ask",
                live: {
                  passage: { text: "Every tool makes a silent claim about whose words count most." },
                  sentence: "Every tool makes a silent claim about whose words count most.",
                  top: tops["margin:m_5"] || 420,
                },
              });
            } else if (
              scenario === "margin-answer-streaming" ||
              scenario === "margin-answer-done" ||
              scenario === "margin-answer-failure" ||
              scenario === "margin-kept-closed"
            ) {
              port.postMessage({
                type: "start",
                action: "explain",
                live: {
                  passage: { text: "When automated summaries wear the same ink and weight as the author, readers lose track of who said what." },
                  sentence: "When automated summaries wear the same ink and weight as the author, readers lose track of who said what.",
                  top: tops["margin:m_5"] || 420,
                },
              });
            }
            setTimeout(() => { window.__galleryReady = true; }, 450);
          }, 120);
        } else if (msg.type === "cards") {
          window.__lastCards = msg;
        }
      };
      port.start();
      iframe.contentWindow.postMessage(
        { type: "lyrid-reading", key: "gallery-key-1" },
        location.origin,
        [channel.port2],
      );
      if (scenario.startsWith("panel-") || scenario === "deferred-check") {
        setTimeout(() => { window.__galleryReady = true; }, 550);
      }
    });
    iframe.src = "/reading.html?scenario=" + encodeURIComponent(scenario) + "#view=" + view + "&key=gallery-key-1";
  </script>
</body>
</html>`;
}

let activeScenario = "margin-rest";

const serverLog = {
  notesPosts: [] as Array<{ note: string; clientKey: string; text: string }>,
  readingNotePosts: [] as Array<{
    note: string;
    clientKey: string;
    marginNoteId?: string;
  }>,
  readingNotePatches: [] as Array<{ noteId: string; note: string }>,
  keptPosts: [] as Array<{
    answerId?: string;
    marginNoteId?: string;
    turns?: readonly unknown[];
  }>,
  marginPosts: [] as Array<unknown>,
  pollCount: 0,
  failNextNotePost: false,
  failNextReplyPost: false,
  failNextPollOnce: false,
  pollReadyAfterFail: false,
  extraNotes: [] as ReadingNote[],
  extraKept: [] as KeptAnswer[],
};

function resetServerState() {
  serverLog.notesPosts = [];
  serverLog.readingNotePosts = [];
  serverLog.readingNotePatches = [];
  serverLog.keptPosts = [];
  serverLog.marginPosts = [];
  serverLog.pollCount = 0;
  serverLog.failNextNotePost = false;
  serverLog.failNextReplyPost = false;
  serverLog.failNextPollOnce = false;
  serverLog.pollReadyAfterFail = false;
  serverLog.extraNotes = [];
  serverLog.extraKept = [];
}

const server = Bun.serve({
  port: PORT,
  hostname: "127.0.0.1",
  async fetch(req) {
    const url = new URL(req.url);
    const scenario = url.searchParams.get("scenario") ?? activeScenario;
    const theme = url.searchParams.get("theme") === "dark" ? "dark" : "light";

    if (url.pathname === "/" || url.pathname === "/host.html") {
      activeScenario = scenario;
      return new Response(hostHtml(scenario, theme), {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    if (url.pathname === "/favicon.ico") {
      return new Response(null, { status: 204 });
    }

    if (url.pathname === "/stub.js") {
      return new Response(stubScript(), {
        headers: { "Content-Type": "text/javascript; charset=utf-8" },
      });
    }

    if (url.pathname === "/reading.html") {
      const html = await readFile(join(DIST_DIR, "reading.html"), "utf8");
      const injected = html.replace(
        '<script type="module" src="reading.js"></script>',
        '<script src="/stub.js"></script><script type="module" src="/reading.js"></script>',
      );
      return new Response(injected, {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    if (url.pathname.startsWith("/api/v1/articles/")) {
      const rest = url.pathname.slice("/api/v1/articles/".length);
      const slash = rest.indexOf("/");
      const route = slash === -1 ? "" : rest.slice(slash);

      if (route === "/reading" && req.method === "GET") {
        serverLog.pollCount++;
        if (serverLog.failNextPollOnce && serverLog.pollCount === 2) {
          serverLog.failNextPollOnce = false;
          return Response.json(
            { code: "temporary_error", error: "Temporary server failure" },
            { status: 500 },
          );
        }
        const mode =
          serverLog.pollReadyAfterFail && serverLog.pollCount >= 3
            ? "full"
            : activeScenario === "panel-empty"
              ? "empty"
              : activeScenario === "panel-writing"
                ? "writing"
                : activeScenario === "panel-no-service"
                  ? "no-service"
                  : activeScenario === "deferred-check"
                    ? "deferred-check"
                    : "full";
        return Response.json(
          makeReading(mode, serverLog.extraNotes, serverLog.extraKept),
        );
      }

      if (route === "/ask" && req.method === "POST") {
        const encoder = new TextEncoder();
        if (activeScenario === "margin-answer-streaming") {
          const stream = new ReadableStream({
            async start(controller) {
              controller.enqueue(
                encoder.encode(
                  "The author is warning against **typographic flattening** ¶5.\n\n",
                ),
              );
              await Bun.sleep(60);
              controller.enqueue(
                encoder.encode(
                  "When Lyrid's notes match the weight and ink of the original prose, the reader's eye stops distinguishing commentary from source text",
                ),
              );
              await Bun.sleep(15_000);
              controller.close();
            },
          });
          return new Response(stream, {
            headers: { "Content-Type": "text/plain; charset=utf-8" },
          });
        }

        if (activeScenario === "margin-answer-failure") {
          const stream = new ReadableStream({
            async start(controller) {
              controller.enqueue(
                encoder.encode(
                  "This passage argues that visual weight signals authority ¶5. When a generated summary looks identical to the article's own prose, the reader absorbs both at the same level of trust—",
                ),
              );
              await Bun.sleep(80);
              controller.error(new Error("Connection interrupted"));
            },
          });
          return new Response(stream, {
            headers: { "Content-Type": "text/plain; charset=utf-8" },
          });
        }

        const body = (await req.json().catch(() => ({}))) as {
          question?: string;
          mode?: string;
        };
        const text =
          body.mode === "article"
            ? "The essay builds on one premise: **commentary should stay beside the prose without competing with it** ¶1–2.\n\n- Margin notes keep line height aligned so your eye never hunts for context ¶2.\n- Separating author print, pencil notes, and personal pen marks prevents voice blur ¶5.\n- Narrow screens drop the gutter and open a single card on demand ¶8."
            : "This passage makes a point about **attribution through typography** ¶5. If notes wear the same ink and size as the essay, readers unconsciously grant them the author's authority.\n\nKeeping Lyrid in a lighter sans preserves a clear boundary between what the writer claimed and what Lyrid added ¶9.";

        const stream = new ReadableStream({
          async start(controller) {
            const parts = text.match(/[\s\S]{1,48}/g) ?? [text];
            for (const part of parts) {
              controller.enqueue(encoder.encode(part));
              await Bun.sleep(8);
            }
            controller.close();
          },
        });
        return new Response(stream, {
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        });
      }

      if (route.startsWith("/margin/") && req.method === "PATCH") {
        return Response.json({ ok: true });
      }
      if (route === "/summary" && req.method === "POST") {
        return Response.json({ status: "writing" }, { status: 202 });
      }
      if (route === "/margin" && req.method === "POST") {
        const body = await req.json().catch(() => null);
        serverLog.marginPosts.push(body);
        return Response.json({ status: "writing" }, { status: 202 });
      }
      if (route === "/notes" && req.method === "POST") {
        const body = (await req.json()) as {
          text: string;
          note: string;
          clientKey: string;
        };
        serverLog.notesPosts.push(body);
        if (serverLog.failNextNotePost) {
          serverLog.failNextNotePost = false;
          return Response.json(
            { code: "save_failed", error: "Temporary save failure." },
            { status: 500 },
          );
        }
        const noteId = `n_created_${serverLog.notesPosts.length}`;
        serverLog.extraNotes.push({
          id: noteId,
          body: body.note,
          formatted: false,
          anchor: {
            text: body.text,
            paragraphIndex: 4,
            occurrence: 0,
            paragraphHash: HASH,
          },
          markId: `mk_created_${serverLog.notesPosts.length}`,
          marginNoteId: null,
          prompt: null,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        });
        return Response.json(
          {
            id: `mk_created_${serverLog.notesPosts.length}`,
            noteId,
            readUrl: "https://reader.example.test/read/art_slow_interfaces",
            created: true,
          },
          { status: 201 },
        );
      }
      if (route === "/reading-notes" && req.method === "POST") {
        const body = (await req.json()) as {
          note: string;
          clientKey: string;
          marginNoteId?: string;
        };
        serverLog.readingNotePosts.push(body);
        if (serverLog.failNextReplyPost) {
          serverLog.failNextReplyPost = false;
          return Response.json(
            { code: "save_failed", error: "Could not reach Lyrid." },
            { status: 500 },
          );
        }
        return Response.json(
          {
            id: `n_rn_${serverLog.readingNotePosts.length}`,
            body: body.note,
            formatted: false,
            anchor: null,
            markId: null,
            marginNoteId: body.marginNoteId ?? null,
            prompt: null,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          },
          { status: 201 },
        );
      }
      if (route.startsWith("/reading-notes/") && req.method === "PATCH") {
        const noteId = route.slice("/reading-notes/".length);
        const body = (await req.json()) as { note: string };
        serverLog.readingNotePatches.push({ noteId, note: body.note });
        return Response.json({
          id: noteId,
          body: body.note,
          formatted: false,
          anchor: null,
          markId: null,
          marginNoteId: noteId === "n_reply_1" ? "m_4" : null,
          prompt: null,
          createdAt: Date.now() - 1000,
          updatedAt: Date.now(),
        });
      }
      if (route.startsWith("/reading-notes/") && req.method === "DELETE") {
        return Response.json({ deleted: true });
      }
      if (route === "/kept" && req.method === "POST") {
        const body = (await req.json()) as {
          marginNoteId?: string;
          answerId?: string;
          mode?: Reading["kept"][number]["mode"];
          passage?: { text: string };
          question?: string;
          turns?: Reading["kept"][number]["turns"];
        };
        serverLog.keptPosts.push(body);
        const keptItem: KeptAnswer = {
          id: `k_saved_${body.answerId ?? serverLog.keptPosts.length}`,
          answerId: body.answerId ?? null,
          mode: body.mode ?? "explain",
          question: body.question ?? null,
          anchor: body.passage
            ? {
                text: body.passage.text,
                paragraphIndex: 4,
                occurrence: 0,
                paragraphHash: HASH,
              }
            : null,
          marginNoteId: body.marginNoteId ?? null,
          turns: body.turns ?? [{ role: "assistant", content: "Kept note" }],
          keptAt: Date.now(),
        };
        serverLog.extraKept = [
          keptItem,
          ...serverLog.extraKept.filter((k) => k.id !== keptItem.id),
        ];
        return Response.json(keptItem, { status: 201 });
      }
      if (route.startsWith("/kept/") && req.method === "DELETE") {
        const keptId = route.slice("/kept/".length);
        serverLog.extraKept = serverLog.extraKept.filter(
          (k) => k.id !== keptId,
        );
        return Response.json({ deleted: true });
      }
      if (route === "/lookups" && req.method === "POST") {
        return Response.json({ ok: true });
      }
    }

    const fileName = url.pathname.slice(1);
    if (fileName && !fileName.includes("..")) {
      try {
        const data = await readFile(join(DIST_DIR, fileName));
        const ext = fileName.slice(fileName.lastIndexOf("."));
        return new Response(new Uint8Array(data), {
          headers: { "Content-Type": MIME[ext] ?? "application/octet-stream" },
        });
      } catch {
        return new Response("Not found", { status: 404 });
      }
    }

    return new Response("Not found", { status: 404 });
  },
});

if (SERVE_ONLY) {
  console.log(`Gallery serving on http://127.0.0.1:${PORT}/host.html`);
  await new Promise(() => {});
}

const SCENARIOS = [
  { name: "margin-rest", viewport: { width: 1120, height: 1150 } },
  {
    name: "margin-note-open",
    viewport: { width: 1120, height: 960 },
    scrollY: 160,
  },
  { name: "margin-undo", viewport: { width: 1120, height: 960 }, scrollY: 160 },
  {
    name: "margin-own-note-edit",
    viewport: { width: 1120, height: 960 },
    scrollY: 420,
  },
  {
    name: "margin-answer-streaming",
    viewport: { width: 1120, height: 900 },
    scrollY: 220,
  },
  {
    name: "margin-answer-done",
    viewport: { width: 1120, height: 900 },
    scrollY: 320,
  },
  {
    name: "margin-kept-closed",
    viewport: { width: 1120, height: 900 },
    scrollY: 260,
  },
  {
    name: "margin-ask-box",
    viewport: { width: 1120, height: 900 },
    scrollY: 220,
  },
  {
    name: "margin-answer-failure",
    viewport: { width: 1120, height: 900 },
    scrollY: 260,
  },
  { name: "margin-popover", viewport: { width: 720, height: 760 } },
  { name: "panel-summary", viewport: { width: 1120, height: 900 } },
  { name: "panel-ask", viewport: { width: 1120, height: 900 } },
  { name: "panel-notes", viewport: { width: 1120, height: 900 } },
  { name: "panel-note-edit", viewport: { width: 1120, height: 900 } },
  { name: "panel-kept-open", viewport: { width: 1120, height: 900 } },
  { name: "panel-empty", viewport: { width: 1120, height: 900 } },
  { name: "panel-writing", viewport: { width: 1120, height: 900 } },
  { name: "panel-no-service", viewport: { width: 1120, height: 900 } },
  { name: "access-needed", viewport: { width: 1120, height: 640 } },
  {
    name: "access-needed-mid",
    viewport: { width: 1120, height: 900 },
    scrollY: 380,
  },
] as const;

function assert(cond: unknown, msg: string) {
  if (!cond) throw new Error(`Gallery assertion failed: ${msg}`);
}

async function waitUntil(cond: () => boolean, timeoutMs = 2_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (cond()) return true;
    await Bun.sleep(40);
  }
  return cond();
}

await mkdir(OUT_DIR, { recursive: true });
const started = Date.now();
const browser = await puppeteer.launch({
  executablePath: "/usr/bin/chromium",
  headless: true,
  args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-gpu"],
});

const errors: string[] = [];
const checks: string[] = [];
let count = 0;
let suppressNetworkErrors = false;

const assertionsOnly = process.argv.includes("--assertions-only");

try {
  const page = await browser.newPage();
  page.on("pageerror", (err) => errors.push(`pageerror: ${String(err)}`));
  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    if (
      suppressNetworkErrors ||
      (activeScenario === "margin-answer-failure" &&
        msg.text().includes("ERR_CONNECTION_RESET"))
    ) {
      return;
    }
    errors.push(`console.error: ${msg.text()}`);
  });

  if (!assertionsOnly)
    for (const theme of ["light", "dark"] as const) {
      for (const item of SCENARIOS) {
        resetServerState();
        await page.setViewport(item.viewport);
        const url = `http://127.0.0.1:${PORT}/host.html?scenario=${item.name}&theme=${theme}`;
        await page.goto(url, { waitUntil: "load" });
        await page.waitForFunction("window.__galleryReady === true", {
          timeout: 8_000,
        });

        const frame = page
          .frames()
          .find((f) => f.url().includes("/reading.html"));

        if (item.name === "margin-undo" && frame) {
          await frame.waitForSelector(
            'button[aria-label="Dismiss margin note"]',
            {
              timeout: 5_000,
            },
          );
          await frame.click('button[aria-label="Dismiss margin note"]');
          await frame.waitForSelector(".undo-banner-margin", {
            timeout: 5_000,
          });
          if (theme === "light") {
            const undoTop = await frame.$eval(".undo-banner-margin", (el) =>
              Math.round(el.getBoundingClientRect().top),
            );
            const m4Top = await page.evaluate(
              () =>
                (window as unknown as { __tops: Record<string, number> })
                  .__tops["margin:m_4"],
            );
            assert(
              typeof m4Top === "number" && Math.abs(undoTop - m4Top) < 80,
              `Undo banner top ${undoTop} should be near dismissed card top ${m4Top}`,
            );
            checks.push(`B1 undo-in-margin top=${undoTop} near m4=${m4Top}`);
          }
        }

        if (item.name === "margin-answer-done" && frame) {
          await frame.waitForSelector(".md-prose", { timeout: 5_000 });
          await frame.type(".composer-input", "Does this hold on mobile too?");
        }

        if (item.name === "margin-kept-closed" && frame) {
          await frame.waitForSelector(".md-prose", { timeout: 5_000 });
          await frame.click('button[title="Keep this answer"]');
          await frame.waitForSelector('button[aria-pressed="true"]', {
            timeout: 5_000,
          });
          if (theme === "light") {
            const keptWhileOpen = await frame.$$eval(
              ".resting-kind-name",
              (els) =>
                els.filter((el) => el.textContent?.includes("Explain · kept"))
                  .length,
            );
            assert(
              keptWhileOpen === 1,
              `Expected only pre-existing k_1 resting while new kept answer is open, got ${keptWhileOpen}`,
            );
          }
          await frame.click('button[aria-label="Close answer"]');
          await Bun.sleep(160);
          if (theme === "light") {
            const keptAfterClose = await frame.$$eval(
              ".resting-kind-name",
              (els) =>
                els.filter((el) => el.textContent?.includes("Explain · kept"))
                  .length,
            );
            assert(
              keptAfterClose === 2,
              `Expected exactly 2 kept resting entries (k_1 + newly kept), got ${keptAfterClose}`,
            );
            checks.push(
              `B4 kept-answer no-duplicate (open=1 resting, closed=2 resting)`,
            );
          }
        }

        if (item.name === "panel-ask" && frame) {
          await frame.waitForSelector(".starter-btn", { timeout: 5_000 });
          await frame.click(".starter-btn");
          await frame.waitForSelector(".ask-assistant-turn .md-prose", {
            timeout: 5_000,
          });
          await Bun.sleep(220);
        }

        if (item.name === "panel-note-edit" && frame) {
          await frame.waitForSelector(".note-row-pen .note-row-btn", {
            timeout: 5_000,
          });
          await frame.click(".note-row-pen .note-row-btn");
          await frame.waitForSelector(".panel-inline-card textarea", {
            timeout: 5_000,
          });
        }

        if (item.name === "panel-kept-open" && frame) {
          await frame.waitForSelector("button.filter-pill", { timeout: 5_000 });
          const buttons = await frame.$$("button.filter-pill");
          if (buttons[3]) await buttons[3].click();
          await Bun.sleep(100);
          const rows = await frame.$$(".note-row-btn");
          if (rows[0]) await rows[0].click();
          await frame.waitForSelector(".panel-kept-expanded", {
            timeout: 5_000,
          });
        }

        if ("scrollY" in item && item.scrollY) {
          await page.evaluate((y) => window.scrollTo(0, y), item.scrollY);
          await Bun.sleep(80);
        }

        const filePath = join(OUT_DIR, `${item.name}-${theme}.png`);
        await page.screenshot({ path: filePath });
        count++;

        if (item.name === "access-needed-mid" && theme === "light" && frame) {
          const cards = await page.evaluate(
            () =>
              (window as unknown as { __lastCards: { openTop: number } | null })
                .__lastCards,
          );
          assert(
            cards && cards.openTop > 400,
            `Expected access card openTop > 400, got ${cards?.openTop}`,
          );
          await frame.click(".primary-btn");
          await frame.waitForSelector(".card-answer .composer-input", {
            timeout: 5_000,
          });
          checks.push(
            `B2 access-card at openTop=${cards!.openTop} and replayed pending start`,
          );
        }
      }
    }

  suppressNetworkErrors = true;

  resetServerState();
  await page.setViewport({ width: 1120, height: 900 });
  await page.goto(
    `http://127.0.0.1:${PORT}/host.html?scenario=margin-rest&theme=light`,
    {
      waitUntil: "load",
    },
  );
  await page.waitForFunction("window.__galleryReady === true", {
    timeout: 8_000,
  });
  let frame = page.frames().find((f) => f.url().includes("/reading.html"))!;

  await page.evaluate(() => {
    const port = (window as unknown as { __port: MessagePort }).__port;
    port.postMessage({
      type: "start",
      action: "note",
      live: {
        passage: {
          text: "Speed matters more than feature count",
          prefix: "A ",
        },
        sentence:
          "Speed matters more than feature count when you are midway through a difficult paragraph.",
        top: 320,
      },
    });
  });
  await frame.waitForSelector(".note-editor-area", { timeout: 5_000 });
  await frame.type(".note-editor-area", "Flush before Escape");
  await page.keyboard.press("Escape");
  await Bun.sleep(250);
  assert(
    serverLog.notesPosts.some((p) => p.note === "Flush before Escape"),
    "Escape did not flush unsaved note",
  );

  serverLog.failNextNotePost = true;
  await page.evaluate(() => {
    const port = (window as unknown as { __port: MessagePort }).__port;
    port.postMessage({
      type: "start",
      action: "note",
      live: {
        passage: {
          text: "Good marginalia also remembers what you already know",
          prefix: "B ",
        },
        sentence: "Good marginalia also remembers what you already know.",
        top: 520,
      },
    });
  });
  await frame.waitForSelector(".note-editor-area", { timeout: 5_000 });
  await frame.type(".note-editor-area", "Keep words after failure");
  await page.keyboard.press("Escape");
  await frame.waitForSelector(".card-pen .inline-error", { timeout: 5_000 });
  const recoveredVal = await frame.$eval(
    ".card-pen .note-editor-area",
    (el) => (el as HTMLTextAreaElement).value,
  );
  assert(
    recoveredVal === "Keep words after failure",
    `Expected reopened card draft to survive failure, got ${JSON.stringify(recoveredVal)}`,
  );
  await frame.click(".card-pen .inline-error-action");
  await Bun.sleep(300);
  const matchingNotesWhileOpen = await frame.$$eval(
    ".card-pen, .resting-text-pen",
    (els) =>
      els.filter((el) =>
        (el.textContent ?? (el as HTMLTextAreaElement).value ?? "").includes(
          "Keep words after failure",
        ),
      ).length,
  );
  assert(
    matchingNotesWhileOpen === 0 || (await frame.$$(".card-pen")).length === 1,
    "New saved passage note should not render twice while open",
  );
  const restingSameNewNote = await frame.$$eval(
    ".resting-text-pen",
    (els) =>
      els.filter((el) => el.textContent?.includes("Keep words after failure"))
        .length,
  );
  assert(
    restingSameNewNote === 0,
    `Expected 0 resting duplicates of open saved new note, got ${restingSameNewNote}`,
  );
  await frame.click('button[aria-label="Close note"]');
  await Bun.sleep(150);
  const restingAfterClose = await frame.$$eval(
    ".resting-text-pen",
    (els) =>
      els.filter((el) => el.textContent?.includes("Keep words after failure"))
        .length,
  );
  assert(
    restingAfterClose === 1,
    `Expected 1 resting note after closing new note card, got ${restingAfterClose}`,
  );
  checks.push(
    "B3 escape-flush + reopen-on-failed-save + B4 new-note no-duplicate",
  );

  await page.evaluate(() => {
    const port = (window as unknown as { __port: MessagePort }).__port;
    port.postMessage({ type: "open", id: "margin:m_4" });
  });
  await frame.waitForSelector(".card-margin .composer-input", {
    timeout: 5_000,
  });
  serverLog.failNextReplyPost = true;
  await frame.type(".card-margin .composer-input", "Retry safe reply");
  await frame.click('button[aria-label="Save reply"]');
  await frame.waitForSelector(".card-margin .inline-error-action", {
    timeout: 5_000,
  });
  await frame.click(".card-margin .inline-error-action");
  await Bun.sleep(250);
  assert(
    serverLog.readingNotePosts.length === 2,
    `Expected 2 reply POST attempts, got ${serverLog.readingNotePosts.length}`,
  );
  assert(
    serverLog.readingNotePosts[0]!.clientKey ===
      serverLog.readingNotePosts[1]!.clientKey,
    "Retry used a different clientKey",
  );
  await frame.click(".reply-body-btn");
  await frame.waitForSelector(".reply-item textarea", { timeout: 5_000 });
  await frame.type(".reply-item textarea", " edited");
  await page.keyboard.press("Escape");
  await Bun.sleep(250);
  assert(
    serverLog.readingNotePatches.some(
      (p) =>
        (p.noteId === "n_reply_1" || p.noteId.startsWith("n_rn_")) &&
        p.note.includes("edited"),
    ),
    "Editing a margin note reply did not PATCH",
  );
  checks.push(
    `B5 retry-same-clientKey (${serverLog.readingNotePosts[0]!.clientKey}) + B7 reply-edit PATCH`,
  );

  resetServerState();
  await page.goto(
    `http://127.0.0.1:${PORT}/host.html?scenario=panel-notes&theme=light`,
    {
      waitUntil: "load",
    },
  );
  await page.waitForFunction("window.__galleryReady === true", {
    timeout: 8_000,
  });
  frame = page.frames().find((f) => f.url().includes("/reading.html"))!;
  await frame.click(".note-row-pen .note-row-btn");
  await frame.waitForSelector(".panel-inline-card textarea", {
    timeout: 5_000,
  });
  await frame.type(".panel-inline-card textarea", " updated");
  const typedPanelValue = await frame.$eval(
    ".panel-inline-card textarea",
    (el) => (el as HTMLTextAreaElement).value,
  );
  await frame.click(".panel-inline-footer .text-btn");
  await waitUntil(() =>
    serverLog.readingNotePatches.some(
      (p) => p.noteId === "n_whole" && p.note.includes("updated"),
    ),
  );
  assert(
    serverLog.readingNotePatches.some(
      (p) => p.noteId === "n_whole" && p.note.includes("updated"),
    ),
    `Whole-article note edit in panel did not PATCH (typed=${JSON.stringify(typedPanelValue)}, patches=${JSON.stringify(serverLog.readingNotePatches)})`,
  );
  const filterBtns = await frame.$$("button.filter-pill");
  await filterBtns[3]!.click();
  await Bun.sleep(100);
  await frame.click(".note-row-btn");
  await frame.waitForSelector(".panel-kept-expanded .md-prose", {
    timeout: 5_000,
  });
  await filterBtns[0]!.click();
  await Bun.sleep(100);
  await frame.click(".note-row-offpage .note-row-btn");
  await frame.waitForSelector(
    ".note-row-offpage .panel-kept-expanded .md-prose",
    {
      timeout: 5_000,
    },
  );
  checks.push(
    "B7 panel whole-article note edit + kept article answer expand + off-page full read",
  );

  resetServerState();
  serverLog.failNextPollOnce = true;
  serverLog.pollReadyAfterFail = true;
  await page.goto(
    `http://127.0.0.1:${PORT}/host.html?scenario=panel-writing&theme=light`,
    {
      waitUntil: "load",
    },
  );
  await page.waitForFunction("window.__galleryReady === true", {
    timeout: 8_000,
  });
  frame = page.frames().find((f) => f.url().includes("/reading.html"))!;
  await frame.waitForSelector(".summary-thesis", { timeout: 10_000 });
  assert(
    serverLog.pollCount >= 3,
    `Expected polling to recover after failed poll (count=${serverLog.pollCount})`,
  );
  checks.push(`B6 polling-recovers-after-500 (polls=${serverLog.pollCount})`);

  resetServerState();
  await page.goto(
    `http://127.0.0.1:${PORT}/host.html?scenario=deferred-check&theme=light`,
    {
      waitUntil: "load",
    },
  );
  await page.waitForFunction("window.__galleryReady === true", {
    timeout: 8_000,
  });
  assert(
    serverLog.marginPosts.length === 1 &&
      (serverLog.marginPosts[0] as { ifDeferred?: boolean } | null)
        ?.ifDeferred === true,
    `Expected single POST /margin with {ifDeferred:true}, got ${JSON.stringify(serverLog.marginPosts)}`,
  );
  checks.push("Item19 margin auto-trigger POST /margin {ifDeferred:true} once");
} finally {
  await browser.close();
  server.stop(true);
}

const elapsed = ((Date.now() - started) / 1000).toFixed(1);
console.log(`Captured ${count} screenshots in ${elapsed}s to ${OUT_DIR}`);
for (const c of checks) console.log(`PASS ${c}`);
if (errors.length > 0) {
  console.error(`Console/page errors (${errors.length}):`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}
