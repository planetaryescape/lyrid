import { mkdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Reading } from "@lyrid/capture/reading";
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

function makeReading(mode: string): Reading {
  const base: Reading = {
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
      thesis:
        mode === "empty" || mode === "writing" || mode === "no-service"
          ? null
          : "Reading tools serve comprehension best when they preserve the original page and separate the author's print, Lyrid's quiet pencil notes, and the reader's own pen.",
      gist:
        mode === "empty" || mode === "writing" || mode === "no-service"
          ? null
          : "Instead of extracting articles into heavy sidebars, placing low-contrast notes beside their source lines keeps focus on the prose, exposes hidden assumptions, and adapts gracefully to narrow screens.",
      flow:
        mode === "empty" || mode === "writing" || mode === "no-service"
          ? null
          : "The essay contrasts stripped reader modes with paper marginalia, answers the distraction critique, and closes with typographic hierarchy as the foundation of durable reading.",
      ideas:
        mode === "empty" || mode === "writing" || mode === "no-service"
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
      links:
        mode === "empty" || mode === "writing" || mode === "no-service"
          ? []
          : [
              { from: "idea_1", to: "idea_4", relation: "supports" },
              { from: "idea_2", to: "idea_1", relation: "illustrates" },
              { from: "idea_3", to: "idea_1", relation: "contrasts" },
              { from: "idea_4", to: "idea_5", relation: "leads_to" },
            ],
    },
    margin: {
      status:
        mode === "empty" || mode === "no-service"
          ? "none"
          : mode === "writing"
            ? "writing"
            : "ready",
      notes:
        mode === "empty" || mode === "writing" || mode === "no-service"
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
                  readUrl: "https://reader.example.test/read/art_marginalia_memory",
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
                  "Earlier draft included a paragraph on print footnotes that the publisher removed before release.",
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
          ],
  };
  return base;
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
  window.chrome = {
    runtime: {
      async sendMessage(msg) {
        if (msg?.type === "readingSession") {
          if (scenario === "access-needed") {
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
      height: 460px;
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
    iframe.addEventListener("load", () => {
      const channel = new MessageChannel();
      const port = channel.port1;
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
              viewportHeight: window.innerHeight,
            },
          });
          if (scenario === "panel-ask") port.postMessage({ type: "showTab", tab: "ask" });
          if (scenario === "panel-notes") {
            port.postMessage({ type: "showTab", tab: "notes" });
            port.postMessage({ type: "placed", tops: { "margin:m_offpage": null } });
          }
          if (scenario === "access-needed") {
            setTimeout(() => { window.__galleryReady = true; }, 350);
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
          port.postMessage({ type: "placed", tops });
          setTimeout(() => {
            if (scenario === "margin-note-open" || scenario === "margin-popover") {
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
              scenario === "margin-answer-failure"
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
      if (scenario.startsWith("panel-")) {
        setTimeout(() => { window.__galleryReady = true; }, 550);
      }
    });
    iframe.src = "/reading.html?scenario=" + encodeURIComponent(scenario) + "#view=" + view + "&key=gallery-key-1";
  </script>
</body>
</html>`;
}

let activeScenario = "margin-rest";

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
        const mode =
          activeScenario === "panel-empty"
            ? "empty"
            : activeScenario === "panel-writing"
              ? "writing"
              : activeScenario === "panel-no-service"
                ? "no-service"
                : "full";
        return Response.json(makeReading(mode));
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
      if (route === "/summary" || route === "/margin") {
        return Response.json({ status: "writing" }, { status: 202 });
      }
      if (route === "/reading-notes" && req.method === "POST") {
        const body = (await req.json()) as { note: string; marginNoteId?: string };
        return Response.json(
          {
            id: `n_${Date.now()}`,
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
        return Response.json({
          id: noteId,
          body: body.note,
          formatted: false,
          anchor: null,
          markId: null,
          marginNoteId: null,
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
          question?: string;
          turns?: Reading["kept"][number]["turns"];
        };
        return Response.json(
          {
            id: `k_${Date.now()}`,
            answerId: body.answerId ?? null,
            mode: body.mode ?? "explain",
            question: body.question ?? null,
            anchor: null,
            marginNoteId: body.marginNoteId ?? null,
            turns: body.turns ?? [{ role: "assistant", content: "Kept note" }],
            keptAt: Date.now(),
          },
          { status: 201 },
        );
      }
      if (route.startsWith("/kept/") && req.method === "DELETE") {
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
  { name: "margin-note-open", viewport: { width: 1120, height: 960 }, scrollY: 160 },
  { name: "margin-own-note-edit", viewport: { width: 1120, height: 960 }, scrollY: 420 },
  { name: "margin-answer-streaming", viewport: { width: 1120, height: 900 }, scrollY: 220 },
  { name: "margin-answer-done", viewport: { width: 1120, height: 900 }, scrollY: 320 },
  { name: "margin-ask-box", viewport: { width: 1120, height: 900 }, scrollY: 220 },
  { name: "margin-answer-failure", viewport: { width: 1120, height: 900 }, scrollY: 260 },
  { name: "margin-popover", viewport: { width: 720, height: 760 } },
  { name: "panel-summary", viewport: { width: 1120, height: 900 } },
  { name: "panel-ask", viewport: { width: 1120, height: 900 } },
  { name: "panel-notes", viewport: { width: 1120, height: 900 } },
  { name: "panel-empty", viewport: { width: 1120, height: 900 } },
  { name: "panel-writing", viewport: { width: 1120, height: 900 } },
  { name: "panel-no-service", viewport: { width: 1120, height: 900 } },
  { name: "access-needed", viewport: { width: 1120, height: 640 } },
] as const;

await mkdir(OUT_DIR, { recursive: true });
const started = Date.now();
const browser = await puppeteer.launch({
  executablePath: "/usr/bin/chromium",
  headless: true,
  args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-gpu"],
});

const errors: string[] = [];
let count = 0;

try {
  const page = await browser.newPage();
  page.on("pageerror", (err) => errors.push(`pageerror: ${String(err)}`));
  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    if (
      activeScenario === "margin-answer-failure" &&
      msg.text().includes("ERR_CONNECTION_RESET")
    ) {
      return;
    }
    errors.push(`console.error: ${msg.text()}`);
  });

  for (const theme of ["light", "dark"] as const) {
    for (const item of SCENARIOS) {
      await page.setViewport(item.viewport);
      const url = `http://127.0.0.1:${PORT}/host.html?scenario=${item.name}&theme=${theme}`;
      await page.goto(url, { waitUntil: "load" });
      await page.waitForFunction("window.__galleryReady === true", {
        timeout: 8_000,
      });

      if (item.name === "margin-answer-done") {
        const frame = page
          .frames()
          .find((f) => f.url().includes("/reading.html"));
        if (frame) {
          await frame.waitForSelector(".md-prose", { timeout: 5_000 });
          await frame.type(".composer-input", "Does this hold on mobile too?");
        }
      }

      if (item.name === "panel-ask") {
        const frame = page
          .frames()
          .find((f) => f.url().includes("/reading.html"));
        if (frame) {
          await frame.waitForSelector(".starter-btn", { timeout: 5_000 });
          await frame.click(".starter-btn");
          await frame.waitForSelector(".ask-assistant-turn .md-prose", {
            timeout: 5_000,
          });
          await Bun.sleep(220);
        }
      }

      if ("scrollY" in item && item.scrollY) {
        await page.evaluate((y) => window.scrollTo(0, y), item.scrollY);
        await Bun.sleep(80);
      }

      const filePath = join(OUT_DIR, `${item.name}-${theme}.png`);
      await page.screenshot({ path: filePath });
      count++;
    }
  }
} finally {
  await browser.close();
  server.stop(true);
}

const elapsed = ((Date.now() - started) / 1000).toFixed(1);
console.log(`Captured ${count} screenshots in ${elapsed}s to ${OUT_DIR}`);
if (errors.length > 0) {
  console.error(`Console/page errors (${errors.length}):`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}
