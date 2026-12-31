import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { highlightInputSchema } from "@lyrid/capture/contract";
import { Schema } from "effect";
import { fixture } from "../fixtures/pages";
import { observeBridge, pageChecks, readingChecks } from "./reading-checks";
import {
  readingRoute,
  type SavedHighlight,
  type SavedNote,
  type Stored,
} from "./reading-server";

declare global {
  interface Window {
    publisherEvents?: string[];
  }
}

import puppeteer, {
  type Browser,
  type Page,
  type WebWorker,
} from "puppeteer-core";

interface LoadedExtension {
  id: string;
  triggerAction(page: Page): Promise<void>;
}

const flags = new Map(
  process.argv.slice(2).map((argument) => {
    const [key, ...rest] = argument.replace(/^--/, "").split("=");
    return [key, rest.join("=") || "true"] as const;
  }),
);
const group = flags.get("group") ?? "all";
if (!["all", "save", "marks", "reading", "pages"].includes(group))
  throw new Error("Unknown test group");
const readerPort = Number(
  flags.get("reader-port") ?? process.env.READER_PORT ?? 4599,
);
const local = `http://127.0.0.1:${readerPort}`;
const readerUrl = (flags.get("reader") ?? local).replace(/\/+$/, "");
const email = flags.get("email");
const password = flags.get("password");
const shots = flags.get("shots");
const knownToken = flags.get("token");
const disposable = readerUrl === local;
if (!disposable && (group === "reading" || group === "pages"))
  throw new Error(
    "The reading and pages checks need the disposable reader. Omit --reader.",
  );
const chromium = process.env.CHROMIUM ?? "/usr/bin/chromium";
const articlePort = Number(
  flags.get("article-port") ?? process.env.ARTICLE_PORT ?? 4597,
);
const articles = `http://127.0.0.1:${articlePort}`;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let failures = 0;
function check(name: string, condition: boolean) {
  console.log(`${condition ? "ok" : "FAIL"} ${name}`);
  if (!condition) failures += 1;
}

async function waitFor(
  what: string,
  predicate: () => Promise<boolean>,
  timeout = 15_000,
) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await sleep(200);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

async function triggerActionFor(
  extension: LoadedExtension,
  page: Page,
  what: string,
  predicate: () => Promise<boolean>,
  timeout = 15_000,
) {
  await page.bringToFront();
  await waitFor(
    `page visibility before ${what}`,
    () => page.evaluate(() => document.visibilityState === "visible"),
    5_000,
  );
  const deadline = Date.now() + timeout;
  const before = await cardText(page);
  let lastTrigger = 0;
  let attempts = 0;
  while (Date.now() < deadline) {
    if (attempts === 0 || (Date.now() - lastTrigger >= 2_500 && attempts < 3)) {
      const current = await cardText(page);
      if (attempts === 0 || current === before) {
        await page.bringToFront();
        await extension.triggerAction(page);
        lastTrigger = Date.now();
        attempts += 1;
      }
    }
    if (await predicate()) return;
    await sleep(150);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const words = Array.from(
  { length: 40 },
  (_, index) =>
    `Paragraph ${index + 1} argues that a reader keeps what a page says when the page is kept whole, with its argument, its evidence and the shape of its reasoning intact.`,
).join(" ");

const article = `<!doctype html><html><head><meta charset="utf-8"><title>The quiet case for keeping what you read</title></head><body><main><h1>The quiet case for keeping what you read</h1><p class="byline">By A Reader</p>${words
  .split(/(?<=\.)\s+/)
  .map((text) => `<p>${text}</p>`)
  .join("")}</main></body></html>`;

const articleServer = Bun.serve({
  hostname: "127.0.0.1",
  port: articlePort,
  fetch(request) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/pages/"))
      return (
        fixture(url.pathname.slice(7)) ?? new Response(null, { status: 404 })
      );
    if (url.pathname === "/join")
      return new Response("joined", {
        headers: { "set-cookie": "member=1; Path=/; SameSite=Lax" },
      });
    if (url.pathname === "/pdf") {
      if (!request.headers.get("cookie")?.includes("member=1")) {
        return new Response("Members only", { status: 403 });
      }
      return new Response(
        "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/MediaBox[0 0 300 300]/Parent 2 0 R>>endobj\ntrailer<</Root 1 0 R>>",
        { headers: { "content-type": "application/pdf" } },
      );
    }
    if (url.pathname === "/pdf-scanned") {
      return new Response(
        "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/MediaBox[0 0 300 300]/Parent 2 0 R>>endobj\ntrailer<</Root 1 0 R>>",
        { headers: { "content-type": "application/pdf" } },
      );
    }
    if (url.pathname === "/short")
      return new Response("<h1>Sign in</h1><p>Nothing to read.</p>", {
        headers: { "content-type": "text/html" },
      });
    const member = request.headers.get("cookie")?.includes("member=1");
    const body = member ? article : "<h1>Members only</h1><form>Sign in</form>";
    return new Response(body, {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  },
});

const saved = new Map<string, Stored>();
const highlights = new Map<string, SavedHighlight>();
const notes = new Map<string, SavedNote>();
let highlightDelay = 0;
let rejectHighlight = false;
let sequence = 0;
let revoked = false;
let disconnected = false;
let oldToken = false;
let signedIn = true;
let dropNoteReply = false;
let noteAttempts = 0;
const uploads = new Map<string, Uint8Array>();
const pdfImports = new Map<
  string,
  {
    status: "reading" | "ready" | "failed";
    articleId?: string;
    title?: string;
    failure?: string;
    error?: string;
  }
>();
let mode: "ok" | "offline" = "ok";
let supportsConnection = false;

const disposableReader = disposable
  ? Bun.serve({
      hostname: "127.0.0.1",
      port: readerPort,
      async fetch(request) {
        const url = new URL(request.url);
        if (request.method === "OPTIONS") {
          return new Response(null, {
            status: 204,
            headers: {
              "access-control-allow-origin": "*",
              "access-control-allow-methods":
                "POST, GET, DELETE, PATCH, OPTIONS",
              "access-control-allow-headers": "content-type, authorization",
            },
          });
        }
        if (url.pathname === "/api/reader/extension-token") {
          if (!signedIn) return new Response(null, { status: 401 });
          if (!supportsConnection) return new Response(null, { status: 404 });
          return Response.json({
            token: oldToken
              ? "mrg_UpgradedFixture"
              : "mrg_e2eFixtureToken0000000000000000000000000",
          });
        }
        if (url.pathname === "/api/v1/token" && request.method === "DELETE") {
          if (
            request.headers.get("authorization") ===
            "Bearer mrg_UpgradedFixture"
          )
            disconnected = true;
          if (request.headers.get("authorization")?.includes("e2eFixture"))
            revoked = true;
          return Response.json({ deleted: true });
        }
        if (
          oldToken &&
          url.pathname.endsWith("/reading") &&
          request.headers.get("authorization")?.includes("e2eFixture")
        )
          return Response.json(
            { code: "reading_access_needed", error: "Reading access needed." },
            { status: 403 },
          );
        const reading = await readingRoute(request, saved, highlights, notes);
        if (reading) return reading;
        if (url.pathname === "/api/v1/saved") {
          const requested = url.searchParams.get("url");
          const page =
            saved.get(requested ?? "") ??
            [...saved.values()].find((entry) => entry.readUrl === requested);
          return page
            ? Response.json({
                saved: true,
                articleId: page.id,
                title: page.title,
                readUrl: page.readUrl,
                notes: [...notes.values()].filter(
                  (n) => n.articleId === page.id,
                ).length,
                marks: [...highlights.values()].filter(
                  (h) => h.articleId === page.id,
                ).length,
                needsText: page.needsText || undefined,
              })
            : Response.json({ saved: false });
        }
        if (
          request.method === "GET" &&
          /^\/api\/v1\/articles\/[^/]+\/highlights$/.test(url.pathname)
        ) {
          const articleId = url.pathname.split("/")[4] ?? "";
          const page = [...saved.values()].find((p) => p.id === articleId);
          if (!page) return new Response("", { status: 404 });
          return Response.json({
            articleId,
            title: page.title,
            highlights: [...highlights.values()]
              .filter((h) => h.articleId === articleId)
              .map((h) => ({
                id: h.id,
                kind: h.kind,
                color: h.color,
                text: h.text,
                paragraphIndex: 0,
                occurrence: 0,
                createdAt: 100,
              })),
          });
        }
        if (
          request.method === "POST" &&
          /^\/api\/v1\/articles\/[^/]+\/(highlights|notes)$/.test(url.pathname)
        ) {
          const articleId = url.pathname.split("/")[4] ?? "";
          const body = Schema.decodeUnknownSync(highlightInputSchema)(
            await request.json(),
          );
          if (!body.clientKey) return new Response(null, { status: 400 });
          const page = [...saved.values()].find((p) => p.id === articleId);
          if (!page) return new Response("", { status: 404 });
          if (highlightDelay) await sleep(highlightDelay);
          if (rejectHighlight || body.text.includes("Sidebar")) {
            return Response.json(
              {
                code: "passage_not_found",
                error: "That passage isn't in the saved article text.",
              },
              { status: 422 },
            );
          }
          const previous = notes.get(body.clientKey);
          if (body.note && !url.pathname.endsWith("/notes"))
            return new Response("", { status: 400 });
          const id =
            previous?.highlightId ?? body.highlightId ?? `hl-${++sequence}`;
          const created = !highlights.has(id);
          const kind = highlights.get(id)?.kind ?? body.kind ?? "highlight";
          const color =
            highlights.get(id)?.color ??
            body.color ??
            (kind === "highlight" ? "yellow" : "cobalt");
          highlights.set(id, { id, articleId, text: body.text, kind, color });
          if (body.note) {
            noteAttempts++;
            if (!previous)
              notes.set(body.clientKey, {
                id: `note-${notes.size + 1}`,
                articleId,
                text: body.text,
                note: body.note,
                highlightId: id,
              });
            if (dropNoteReply) {
              dropNoteReply = false;
              return Response.json(
                { code: "offline", error: "Connection interrupted." },
                { status: 503 },
              );
            }
          }
          return Response.json(
            {
              id,
              articleId,
              title: page.title,
              readUrl: page.readUrl,
              kind,
              color,
              text: body.text,
              paragraphIndex: 0,
              occurrence: 0,
              created,
              noteId: body.note ? notes.get(body.clientKey)?.id : undefined,
            },
            { status: 201 },
          );
        }
        if (
          request.method === "DELETE" &&
          /^\/api\/v1\/articles\/[^/]+\/highlights\/[^/]+$/.test(url.pathname)
        ) {
          const hlId = url.pathname.split("/")[6] ?? "";
          if (!highlights.delete(hlId))
            return new Response("", { status: 404 });
          return Response.json({ deleted: true });
        }
        if (request.method === "POST" && url.pathname === "/api/v1/links") {
          const body = (await request.json()) as {
            externalId: string;
            url: string;
          };
          const existing = saved.get(body.url);
          if (existing && !existing.needsText) {
            return Response.json({
              articleId: existing.id,
              title: existing.title,
              readUrl: existing.readUrl,
              created: false,
              needsText: false,
              notes: 0,
              marks: 0,
            });
          }
          const needsText = body.url.includes("paywall");
          const id = existing?.id ?? `read-${saved.size + 1}`;
          const page: Stored = {
            id,
            title: needsText ? "paywall.example" : "Linked Essay",
            url: body.url,
            readUrl: `${readerUrl}/read/${id}`,
            needsText,
          };
          saved.set(body.url, page);
          return Response.json(
            {
              articleId: page.id,
              title: page.title,
              readUrl: page.readUrl,
              created: true,
              needsText,
            },
            { status: 201 },
          );
        }
        if (
          request.method === "POST" &&
          url.pathname === "/api/v1/pdfs/upload-url"
        ) {
          return Response.json({
            uploadUrl: `${readerUrl}/upload/pdf`,
          });
        }
        if (request.method === "POST" && url.pathname === "/upload/pdf") {
          const bytes = new Uint8Array(await request.arrayBuffer());
          const storageId = `st-${uploads.size + 1}`;
          uploads.set(storageId, bytes);
          return Response.json(
            { storageId },
            {
              headers: {
                "access-control-allow-origin": "*",
              },
            },
          );
        }
        if (request.method === "POST" && url.pathname === "/api/v1/pdfs") {
          const body = (await request.json()) as {
            storageId: string;
            fileName: string;
            url?: string;
          };
          if (!uploads.has(body.storageId)) {
            return Response.json(
              { code: "invalid_request", error: "Upload missing." },
              { status: 400 },
            );
          }
          const importId = `imp-${pdfImports.size + 1}`;
          if (body.url?.includes("pdf-scanned")) {
            pdfImports.set(importId, {
              status: "failed",
              failure: "scanned",
              error:
                "This PDF looks like scanned images without selectable text.",
            });
          } else {
            const id = `read-${saved.size + 1}`;
            const page: Stored = {
              id,
              title: body.fileName,
              url: body.url ?? "",
              readUrl: `${readerUrl}/read/${id}`,
            };
            if (body.url) saved.set(body.url, page);
            pdfImports.set(importId, {
              status: "ready",
              articleId: id,
              title: body.fileName,
            });
          }
          return Response.json(
            { status: "reading", importId },
            { status: 202 },
          );
        }
        if (
          request.method === "GET" &&
          url.pathname.startsWith("/api/v1/pdfs/")
        ) {
          const importId = url.pathname.split("/").at(-1) ?? "";
          const row = pdfImports.get(importId);
          if (!row) return new Response("", { status: 404 });
          return Response.json({
            importId,
            status: row.status,
            step: "point",
            ...(row.articleId
              ? {
                  articleId: row.articleId,
                  readUrl: `${readerUrl}/read/${row.articleId}`,
                  title: row.title,
                }
              : {}),
            ...(row.failure ? { failure: row.failure, error: row.error } : {}),
          });
        }
        if (request.method === "DELETE") {
          const id = url.pathname.split("/").at(-1);
          for (const [key, value] of saved)
            if (value.id === id) saved.delete(key);
          return Response.json({ deleted: true });
        }
        if (url.pathname === "/api/v1/articles") {
          if (mode === "offline") return new Response("", { status: 503 });
          const body = (await request.json()) as {
            externalId: string;
            title: string;
            url?: string;
          };
          const key = body.url ?? body.externalId;
          const existing = saved.get(key);
          const page: Stored = existing
            ? { ...existing, title: body.title, needsText: false }
            : ({
                id: `read-${saved.size + 1}`,
                title: body.title,
                url: body.url ?? "",
                readUrl: `${readerUrl}/read/read-${saved.size + 1}`,
              } satisfies Stored);
          saved.set(key, page);
          return Response.json(
            { articleId: page.id, readUrl: page.readUrl, created: !existing },
            { status: existing ? 200 : 201 },
          );
        }
        if (url.pathname.startsWith("/read/"))
          return new Response(article, {
            headers: { "content-type": "text/html;charset=utf-8" },
          });
        if (url.pathname === "/state")
          return Response.json({ saved: [...saved.values()] });
        if (url.pathname === "/mode") {
          mode = url.searchParams.get("value") === "offline" ? "offline" : "ok";
          return Response.json({ mode });
        }
        return new Response("Not found", { status: 404 });
      },
    })
  : null;

let otherServerReady = false;
let receivedAuthorization = false;
const otherReader = disposable
  ? Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        if (request.headers.has("authorization")) receivedAuthorization = true;
        if (
          new URL(request.url).pathname === "/api/reader/extension-token" &&
          otherServerReady
        ) {
          return Response.json({ token: "mrg_switchReaderFixture" });
        }
        return new Response(null, { status: 404 });
      },
    })
  : null;
otherReader?.unref();

const work = await mkdtemp(join(import.meta.dir, "../node_modules/.test-"));
const extensionDir = join(work, "extension");
const profile = join(work, "profile");
await cp(`${import.meta.dir}/../dist`, extensionDir, { recursive: true });
const frameScript = join(extensionDir, "reading.js");
if (disposable)
  await writeFile(
    frameScript,
    "(" +
      observeBridge.toString() +
      ")();\n" +
      (await readFile(frameScript, "utf8")),
  );
const manifest = JSON.parse(
  await readFile(join(extensionDir, "manifest.json"), "utf8"),
);
manifest.host_permissions = [`${readerUrl}/*`];
if (otherReader) manifest.host_permissions.push(`${otherReader.url.origin}/*`);
await writeFile(
  join(extensionDir, "manifest.json"),
  JSON.stringify(manifest, null, 2),
);
if (shots) await mkdir(shots, { recursive: true });

async function launch(install: boolean) {
  const browser = await puppeteer.launch({
    executablePath: chromium,
    headless: true,
    userDataDir: profile,
    enableExtensions: [extensionDir],
    args: ["--no-first-run", `${articles}/join`],
  });
  try {
    let extension: LoadedExtension | undefined;
    for (let attempt = 0; attempt < 40 && !extension; attempt += 1) {
      await sleep(250);
      extension = [...(await browser.extensions()).values()].find(
        (value) => value.name === manifest.name,
      );
    }
    if (!extension) throw new Error("The extension did not load");
    const settings = `chrome-extension://${extension.id}/options.html`;
    if (install)
      await browser.waitForTarget((target) => target.url() === settings);
    const tabs = await browser.pages();
    const page = tabs.find((tab) => tab.url() === settings) ?? tabs[0];
    if (!page) throw new Error("No test page");
    for (const tab of tabs) if (tab !== page) await tab.close();
    return { browser, extension, page };
  } catch (error) {
    await browser.close();
    throw error;
  }
}

async function cardText(page: Page) {
  return page.evaluate(
    () =>
      document.getElementById("marginalia-capture-card")?.shadowRoot
        ?.textContent ?? "",
  );
}

async function clickCard(page: Page, label: string) {
  const box = await page.evaluate((wanted) => {
    const root = document.getElementById("marginalia-capture-card")?.shadowRoot;
    const button = [...(root?.querySelectorAll("button") ?? [])].find(
      (value) => value.textContent === wanted,
    );
    if (!(button instanceof HTMLElement))
      throw new Error(`No ${wanted} button`);
    const rect = button.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  }, label);
  await page.mouse.click(box.x, box.y);
}

async function selectPassage(page: Page, index = 1) {
  return page.evaluate((paragraph) => {
    const node = document.querySelectorAll("p")[paragraph]?.firstChild;
    if (!node) throw new Error("No passage to select");
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    return range.toString();
  }, index);
}

async function onPageMarks(page: Page, extension: LoadedExtension) {
  return page.evaluate((id) => {
    const marks = CSS.highlights.get(`marginalia-${id}`);
    return marks ? Array.from(marks, (range) => range.toString()) : [];
  }, extension.id);
}

async function inspectTools(page: Page, worker: WebWorker, label = "") {
  return worker.evaluate(
    async ({ url, label }) => {
      const tab = (await chrome.tabs.query({})).find((tab) => tab.url === url);
      if (!tab?.id) return null;
      const [inspected] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: (name: string) => {
          const host = document.getElementById("marginalia-reading-tools");
          if (!host) return null;
          const root = chrome.dom.openOrClosedShadowRoot(host);
          const button = [...(root?.querySelectorAll("button") ?? [])].find(
            (b) =>
              b.textContent === name || b.getAttribute("aria-label") === name,
          );
          const rect = button?.getBoundingClientRect();
          const pos = host.getBoundingClientRect();
          return {
            text: root?.querySelector(".card")?.textContent ?? "",
            fits:
              pos.left >= 0 &&
              pos.right <= innerWidth &&
              pos.top >= 0 &&
              pos.bottom <= innerHeight,
            point: rect
              ? { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
              : null,
            frame: !!root?.querySelector("iframe"),
          };
        },
        args: [label],
      });
      return inspected?.result ?? null;
    },
    { url: page.url(), label },
  );
}

async function clickTool(page: Page, worker: WebWorker, label: string) {
  await waitFor(
    `${label} in the selection menu`,
    async () => !!(await inspectTools(page, worker, label))?.point,
  );
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  const button = (await inspectTools(page, worker, label))?.point;
  if (!button) throw new Error(`Missing button ${label}`);
  await page.mouse.click(button.x, button.y);
}

async function editorIn(page: Page, extension: LoadedExtension) {
  const url = `chrome-extension://${extension.id}/reading.html`;
  const editor = await page.waitForFrame(
    (frame) => frame.url().split("#")[0] === url,
    { timeout: 7500 },
  );
  await editor.waitForSelector("#note,.note-editor-area", {
    visible: true,
    timeout: 7500,
  });
  return editor;
}

async function tokenOf(options: Page) {
  return options.evaluate(async () => {
    const stored = await chrome.storage.local.get("outbox");
    const outbox = stored.outbox as { config?: { token?: string } } | undefined;
    return outbox?.config?.token ?? null;
  });
}

async function lookup(token: string, url: string) {
  const response = await fetch(
    `${readerUrl}/api/v1/saved?url=${encodeURIComponent(url)}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  return (await response.json()) as { saved: boolean };
}

let active: Browser | undefined;
try {
  const { browser, extension, page } = await launch(true);
  active = browser;
  if (!disposable && !knownToken) {
    const signIn = page;
    await signIn.goto(`${readerUrl}/`);
    const status = await signIn.evaluate(
      async ({ email, password }) => {
        const response = await fetch("/api/auth/sign-in/email", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email, password }),
          credentials: "include",
        });
        return response.status;
      },
      { email: email ?? "", password: password ?? "" },
    );
    console.log("sign-in status", status);
    check("the test reader accepts the sign-in", status === 200);
  }

  const options = page;
  const settings = `chrome-extension://${extension.id}/options.html`;
  if (page.url() !== settings) await options.goto(settings);
  await waitFor("the setup form", () =>
    options.$eval("#setup", (node) => !node.hasAttribute("hidden")),
  );
  if (shots)
    await options.screenshot({
      path: join(shots, "setup.png"),
      fullPage: true,
    });
  const editReader = (value: string, tab = options) =>
    tab.evaluate((address) => {
      const input = document.getElementById("origin");
      if (!(input instanceof HTMLInputElement))
        throw new Error("No reader address field");
      input.value = address;
      input.dispatchEvent(new Event("input"));
      return document.querySelector("#privacy")?.getAttribute("href");
    }, value);
  check(
    "an invalid reader has no privacy link",
    (await editReader("https://example.org/path")) === null,
  );
  check(
    "the privacy link follows the reader before connection",
    (await editReader(readerUrl)) === `${readerUrl}/privacy`,
  );
  if (knownToken) {
    await options.evaluate(
      async ({ origin, token }) => {
        const reply = (await chrome.runtime.sendMessage({
          type: "configure",
          origin,
          token,
        })) as { ok: boolean; message: string };
        if (!reply.ok) throw new Error(reply.message);
      },
      { origin: readerUrl, token: knownToken },
    );
  } else {
    if (disposable) {
      await options.click("#connect");
      await waitFor("the reader upgrade instructions", async () => {
        const message = await options.$eval(
          "#message",
          (node) => node.textContent,
        );
        if (
          message &&
          !message.includes("Connecting") &&
          !message.includes("update its web app")
        )
          throw new Error(message);
        return message.includes("update its web app");
      });
      check(
        "an older reader leaves setup open for retry",
        await options.$eval(
          "#connect",
          (button) => button.matches(":enabled") && button.checkVisibility(),
        ),
      );
      supportsConnection = true;
    }
    await options.click("#connect");
  }
  await waitFor(
    "the reader to connect",
    () => options.$eval("#connected", (node) => !(node as HTMLElement).hidden),
    20_000,
  );
  check("the reader is connected", true);
  const token = await tokenOf(options);
  check(
    "a reader token is stored",
    typeof token === "string" && token.startsWith("mrg_"),
  );
  if (shots)
    await options.screenshot({
      path: join(shots, "connected.png"),
      fullPage: true,
    });

  await page.goto(`${articles}/join`);
  const worker = await (
    await browser.waitForTarget(
      (target) =>
        target.type() === "service_worker" &&
        target.url().startsWith(`chrome-extension://${extension.id}/`),
    )
  ).worker();
  if (!worker) throw new Error("The extension worker is unavailable");
  const test = {
    page,
    worker,
    id: extension.id,
    articles,
    shots,
    check,
    wait: waitFor,
    activate: () =>
      triggerActionFor(extension, page, "the save card", async () =>
        /Saved|In your library/.test(await cardText(page)),
      ),
    select: (index: number) => selectPassage(page, index),
    click: (label: string) => clickTool(page, worker, label),
  };
  if (disposable && (group === "pages" || group === "all"))
    await pageChecks(test);
  if (disposable && group === "all") {
    await page.goto(settings);
    await page.evaluate(() => chrome.runtime.sendMessage({ type: "clear" }));
  }
  if (disposable && (group === "reading" || group === "all")) {
    await readingChecks(test, {
      token: token!,
      marks: highlights,
      delay: (milliseconds, fail = false) => {
        highlightDelay = milliseconds;
        rejectHighlight = fail;
      },
      upgrade: (value) => {
        oldToken = true;
        signedIn = value;
      },
      revoked: () => revoked,
      settings,
    });
    check("disconnect revokes the current token", disconnected);
    if (group === "all") {
      oldToken = false;
      await options.evaluate(() =>
        chrome.runtime.sendMessage({ type: "clear" }),
      );
      await options.evaluate(
        ({ token, origin }) =>
          chrome.runtime.sendMessage({ type: "configure", origin, token }),
        { token, origin: readerUrl },
      );
      highlights.clear();
    }
  }
  if (group !== "pages" && group !== "reading") {
    const articleUrl = `${articles}/article?run=${Date.now()}`;
    await page.goto(articleUrl);
    await page.emulateMediaFeatures([
      { name: "prefers-color-scheme", value: "light" },
    ]);
    await triggerActionFor(extension, page, "the save card", async () =>
      (await cardText(page)).includes("Saved"),
    );
    check(
      "one action saves the page",
      (await lookup(token ?? "", articleUrl)).saved,
    );
    if (shots) {
      await sleep(300);
      await page.screenshot({ path: join(shots, "saved.png") });
    }

    await clickCard(page, "Undo");
    await waitFor("the undo receipt", async () =>
      (await cardText(page)).includes("Removed"),
    );
    check(
      "undo removes the article it saved",
      !(await lookup(token ?? "", articleUrl)).saved,
    );
    if (shots) {
      await sleep(300);
      await page.screenshot({ path: join(shots, "undone.png") });
    }

    await page.keyboard.press("Escape");
    check("Escape dismisses the receipt", !(await cardText(page)));
    await page.bringToFront();
    if (group === "save") {
      await triggerActionFor(extension, page, "the second save", async () =>
        (await cardText(page)).includes("Saved"),
      );
    }
    if (group === "all" || group === "marks") {
      const selection = await selectPassage(page);
      await triggerActionFor(
        extension,
        page,
        "the save card to come back",
        async () => (await cardText(page)).includes("Saved"),
      );
      check(
        "a first save offers to highlight the selection or add a note",
        (await cardText(page)).includes("Highlight selection") &&
          (await cardText(page)).includes("Add note"),
      );
      if (disposable) {
        await page.evaluate(() => getSelection()?.removeAllRanges());
        await clickCard(page, "Add note");
        const draft = await editorIn(page, extension);
        check(
          "the save receipt carries the selected passage into a note",
          (await draft.$eval("#quote,.card-quote", (el) => el.textContent)) ===
            selection,
        );
        if (await draft.$("#note")) {
          await draft.type(
            "#note,.note-editor-area",
            "Keep this draft until I decide.",
          );
          await page.keyboard.press("Escape");
          await waitFor(
            "confirmation before dropping a draft",
            async () =>
              (await draft.$eval("#cancel", (el) => el.textContent)) ===
              "Discard",
          );
          check(
            "Escape protects an unfinished note",
            (await draft.$eval("#note,.note-editor-area", (el) =>
              el instanceof HTMLTextAreaElement ? el.value : "",
            )) !== "",
          );
          await page.keyboard.press("Escape");
          await waitFor(
            "the draft to close",
            () =>
              draft.evaluate(() => !!document.querySelector("form[hidden]")),
            3000,
          );
        } else {
          await draft.waitForFunction(() =>
            document.activeElement?.matches(".note-editor-area"),
          );
          await page.keyboard.press("Escape");
          await draft.waitForSelector(".note-editor-area", { hidden: true });
        }
        check(
          "discarding leaves the library unchanged",
          notes.size === 0 && highlights.size === 0,
        );
        await selectPassage(page);
        await triggerActionFor(
          extension,
          page,
          "the highlight action to return",
          async () => (await cardText(page)).includes("Highlight selection"),
        );
      }
      await clickCard(page, "Highlight selection");
      await waitFor("the first selection to be marked", async () =>
        (await cardText(page)).includes("Highlighted"),
      );
      check(
        "the highlight keeps the exact selection",
        await page.evaluate(
          (text) =>
            document
              .getElementById("marginalia-capture-card")
              ?.shadowRoot?.querySelector("blockquote")?.textContent === text,
          selection,
        ),
      );
      await page.evaluate(() => window.getSelection()?.removeAllRanges());
      await page.mouse.click(4, 4);
      check("clicking the page dismisses the card", !(await cardText(page)));
      check(
        "a mark stays on the exact passage when the card closes",
        (await onPageMarks(page, extension)).at(0) === selection,
      );
      await triggerActionFor(
        extension,
        page,
        "the already-saved card",
        async () => (await cardText(page)).includes("In your library"),
      );
      check(
        "a saved page shows its mark count",
        (await cardText(page)).includes("1 mark"),
      );
      if (shots) {
        await sleep(300);
        await page.screenshot({ path: join(shots, "already.png") });
      }

      const badge = await worker.evaluate(async (url) => {
        const tabs = await chrome.tabs.query({});
        const tab = tabs.find((value) => value.url === url);
        return tab?.id ? chrome.action.getBadgeText({ tabId: tab.id }) : "";
      }, articleUrl);
      check("the toolbar marks a saved page", badge === "✓");

      await selectPassage(page, 2);
      await triggerActionFor(
        extension,
        page,
        "the highlight button on an already-saved page",
        async () => (await cardText(page)).includes("Highlight selection"),
      );
      await clickCard(page, "Highlight selection");
      await waitFor("the highlighted card", async () =>
        (await cardText(page)).includes("Highlighted"),
      );
      await page.evaluate(() => window.getSelection()?.removeAllRanges());
      check(
        "two passages stay marked in this tab",
        (await onPageMarks(page, extension)).length === 2,
      );
      if (shots) {
        await sleep(300);
        await page.screenshot({ path: join(shots, "highlighted.png") });
        await page.emulateMediaFeatures([
          { name: "prefers-color-scheme", value: "dark" },
          { name: "prefers-reduced-motion", value: "reduce" },
        ]);
        await page.setViewport({ width: 320, height: 428 });
        await page.screenshot({ path: join(shots, "dark-narrow.png") });
        check(
          "the narrow card fits without horizontal scrolling",
          await page.evaluate(() => {
            const card = document
              .getElementById("marginalia-capture-card")
              ?.shadowRoot?.querySelector(".card");
            return (
              !!card &&
              card.scrollWidth <= card.clientWidth &&
              card.getBoundingClientRect().right <= innerWidth
            );
          }),
        );
        await page.setViewport({ width: 800, height: 600 });
      }
      await clickCard(page, "Undo");
      await waitFor("highlight undo confirmation", async () =>
        (await cardText(page)).includes("Removed"),
      );
      const remaining = await onPageMarks(page, extension);
      check(
        "undo removes only the most recent mark",
        remaining.length === 1 && remaining[0] === selection,
      );
      if (disposable) {
        await page.keyboard.press("Escape");
        const previousCount = highlights.size;
        const markedText = await selectPassage(page, 3);
        await waitFor(
          "the selection menu",
          async () => !!(await inspectTools(page, worker, "Note"))?.point,
        );
        const menu = await inspectTools(page, worker, "Highlight");
        check(
          "selecting alone leaves the library unchanged",
          !!menu?.point &&
            menu.fits &&
            highlights.size === previousCount &&
            notes.size === 0,
        );
        if (shots) await page.screenshot({ path: join(shots, "tools.png") });
        await clickTool(page, worker, "Highlight");
        await waitFor(
          "a new inline highlight",
          async () =>
            highlights.size === previousCount + 1 &&
            (await onPageMarks(page, extension)).includes(markedText),
        );
        check(
          "highlighting on the page keeps the article in view",
          page.url() === articleUrl &&
            highlights.size === previousCount + 1 &&
            !(await cardText(page)),
        );
        await clickTool(page, worker, "Undo");
        await waitFor(
          "inline undo",
          async () => (await onPageMarks(page, extension)).length === 1,
        );
        check(
          "inline undo keeps the earlier highlight",
          highlights.size === previousCount,
        );
        await page.evaluate(() => {
          const log: string[] = [];
          document.addEventListener("keydown", (event) => log.push(event.key));
          document.addEventListener("input", (event) =>
            log.push(
              event.target instanceof HTMLTextAreaElement
                ? event.target.value
                : "",
            ),
          );
          window.addEventListener("message", (event) =>
            log.push(JSON.stringify(event.data)),
          );
          window.publisherEvents = log;
        });
        const forNote = await selectPassage(page, 2);
        await clickTool(page, worker, "Note");
        const editor = await editorIn(page, extension);
        const thought = "Come back to this before Friday.";
        await editor.type("#note,.note-editor-area", thought);
        check(
          "the note editor belongs to the extension and quotes the passage",
          (await editor.$eval("#quote,.card-quote", (q) => q.textContent)) ===
            forNote,
        );
        check(
          "the publisher cannot read note input or keystrokes",
          await page.evaluate((thought) => {
            const events = window.publisherEvents;
            return (
              !!events &&
              !events.join("").includes(thought) &&
              !document.documentElement.innerHTML.includes(thought) &&
              !document.getElementById("marginalia-reading-tools")?.shadowRoot
            );
          }, thought),
        );
        const editorFrame = await editor.frameElement();
        const canReachEditor = async () => {
          const bounds = await editorFrame?.boundingBox();
          if (!bounds) return false;
          const right = await editor.$eval(
            "#save,.note-editor-area",
            (node) => {
              const box = node.getBoundingClientRect();
              return { x: box.right - 4, y: box.top + box.height / 2 };
            },
          );
          return page.evaluate(
            ({ x, y }) =>
              document.elementFromPoint(x, y)?.id ===
              "marginalia-reading-margin",
            { x: bounds.x + right.x, y: bounds.y + right.y },
          );
        };
        await waitFor(
          "the full editor to be clickable after resize",
          canReachEditor,
          3000,
        );
        check(
          "the editor fits the viewport and its right edge is clickable after resize",
          (await editor.evaluate(
            () => document.body.scrollWidth <= innerWidth,
          )) && (await canReachEditor()),
        );
        if (shots) await page.screenshot({ path: join(shots, "note.png") });
        dropNoteReply = true;
        await page.keyboard.down("Control");
        await page.keyboard.press("Enter");
        await page.keyboard.up("Control");
        await editor.waitForFunction(
          () =>
            document.querySelector("#save,.inline-error-action")
              ?.textContent === "Try again",
          { timeout: 8000 },
        );
        check(
          "a lost response keeps the private draft",
          (await editor.$eval("#note,.note-editor-area", (node) =>
            node instanceof HTMLTextAreaElement ? node.value : "",
          )) === thought,
        );
        await editor.locator("#save,.inline-error-action").click();
        await waitFor(
          "the note receipt",
          async () =>
            notes.size === 1 &&
            noteAttempts === 2 &&
            (await editor.evaluate(
              () =>
                !!document.querySelector("form[hidden]") ||
                document
                  .querySelector(".save-status")
                  ?.textContent?.includes("Saved") === true,
            )),
        );
        const written = [...notes.values()][0];
        check(
          "a retry keeps one note and one matching highlight",
          noteAttempts === 2 &&
            notes.size === 1 &&
            written?.text === forNote &&
            written.note === thought &&
            written.articleId === saved.get(articleUrl)?.id &&
            highlights.get(written.highlightId)?.text === forNote,
        );
        check(
          "receipt and browser storage omit the private note",
          !(await inspectTools(page, worker))?.text.includes(thought) &&
            (await worker.evaluate(
              async (text) =>
                !JSON.stringify([
                  await chrome.storage.local.get(null),
                  await chrome.storage.session.get(null),
                ]).includes(text),
              thought,
            )),
        );
        await page.reload();
        await waitFor(
          "saved marks on reload",
          async () => (await onPageMarks(page, extension)).length === 2,
        );
        check(
          "reloading restores the marks without another toolbar click",
          (await onPageMarks(page, extension)).includes(forNote),
        );
        await page.setViewport({ width: 1280, height: 800 });
        await page.evaluate(() => {
          document.body.style.maxWidth = "600px";
        });
        const margin = await page.waitForFrame((frame) =>
          frame.url().startsWith(`chrome-extension://${extension.id}/reading`),
        );
        await margin.waitForSelector(".resting-hit", { timeout: 7500 });
        const card = async () => {
          const box = await (await margin.$(".resting-hit"))?.boundingBox();
          return box
            ? { x: box.x + box.width / 2, y: box.y + box.height / 2 }
            : null;
        };
        await waitFor("the saved note to show beside its line", async () => {
          const at = await card();
          return (
            !!at &&
            (await page.evaluate(
              ({ x, y }) => document.elementFromPoint(x, y)?.id,
              at,
            )) === "marginalia-reading-margin"
          );
        });
        await margin.locator(".resting-hit").click();
        const reopened = await editorIn(page, extension);
        check(
          "a saved note returns beside its line and opens there",
          (await reopened.$eval(".note-editor-area", (node) =>
            node instanceof HTMLTextAreaElement ? node.value : "",
          )) === thought,
        );
        await page.keyboard.press("Escape");
        await page.setViewport({ width: 800, height: 600 });
        const point = await page.evaluate((id) => {
          const range = Array.from(
            CSS.highlights.get(`marginalia-${id}`) ?? [],
          )[0];
          const rect =
            range instanceof Range ? range.getClientRects()[0] : undefined;
          return rect
            ? { x: rect.left + 8, y: rect.top + rect.height / 2 }
            : null;
        }, extension.id);
        if (!point) throw new Error("No first highlight to click");
        await page.mouse.click(point.x, point.y);
        await clickTool(page, worker, "Note");
        const onExisting = await editorIn(page, extension);
        await onExisting.type("#note,.note-editor-area", "Keep the argument.");
        if (await onExisting.$("#save"))
          await onExisting.locator("#save").click();
        await waitFor(
          "the note on an existing highlight",
          async () => notes.size === 2,
        );
        check(
          "clicking a highlight adds a note without duplicating it",
          highlights.size === 2 && [...notes.values()][1]?.text === selection,
        );
        await page.keyboard.press("Escape");
        await page.evaluate(() => {
          const box = document.createElement("div");
          box.contentEditable = "true";
          box.textContent = "A private draft.";
          document.body.prepend(box);
          box.focus();
          window.getSelection()?.selectAllChildren(box);
        });
        await sleep(300);
        check(
          "no annotation tools in an editable field",
          !(await inspectTools(page, worker)),
        );
        await page.evaluate(() => {
          document.querySelector("[contenteditable]")?.remove();
          window.getSelection()?.removeAllRanges();
        });
        await page.evaluate(() => history.pushState({}, "", "/next"));
        await waitFor(
          "navigation to clear the old marks",
          async () => (await onPageMarks(page, extension)).length === 0,
        );
        check(
          "marks clear when the site switches articles",
          !(await cardText(page)),
        );
      }
    }
    if (group === "all" || group === "save") {
      const pdf = page;
      const pdfUrl = `${articles}/pdf?run=${Date.now()}`;
      await pdf.goto(pdfUrl);
      if (disposable) {
        await triggerActionFor(
          extension,
          pdf,
          "the authenticated PDF save card",
          async () => (await cardText(pdf)).includes("Saved"),
        );
        check(
          "a PDF behind sign-in saves with the page's cookies",
          (await lookup(token ?? "", pdfUrl)).saved,
        );
        if (shots) await pdf.screenshot({ path: join(shots, "pdf.png") });
        await clickCard(pdf, "Undo");
        await waitFor("PDF undo confirmation", async () =>
          (await cardText(pdf)).includes("Removed"),
        );
        check(
          "undo removes a PDF saved from the browser",
          !(await lookup(token ?? "", pdfUrl)).saved,
        );
        const scanned = page;
        await scanned.goto(`${articles}/pdf-scanned`);
        await triggerActionFor(
          extension,
          scanned,
          "the scanned PDF refusal",
          async () => {
            const text = await cardText(scanned);
            return text.includes("Not saved") && text.includes("scanned");
          },
        );
        check("a scanned PDF is refused honestly", true);
      } else {
        await triggerActionFor(
          extension,
          pdf,
          "the terminal PDF result card",
          async () => {
            const text = await cardText(pdf);
            return (
              text.includes("Saved") ||
              text.includes("In your library") ||
              text.includes("Not saved")
            );
          },
        );
        check("a PDF finishes through the browser PDF pipeline", true);
      }

      if (disposable && disposableReader) {
        await page.goto(settings);
        const linkOnlyUrl = `${articles}/article?paywall=1&run=${Date.now()}`;
        const linkReply = await options.evaluate(async (targetUrl) => {
          return (await chrome.runtime.sendMessage({
            type: "saveLink",
            url: targetUrl,
          })) as {
            ok: boolean;
            link?: { articleId: string; needsText: boolean };
          };
        }, linkOnlyUrl);
        check(
          "a link can be saved without opening it",
          Boolean(linkReply.ok && linkReply.link?.needsText),
        );
        const upgraded = page;
        await upgraded.goto(linkOnlyUrl);
        await triggerActionFor(
          extension,
          upgraded,
          "the upgraded article card",
          async () => (await cardText(upgraded)).includes("Saved"),
        );
        const savedAfterUpgrade = (await lookup(token ?? "", linkOnlyUrl)) as {
          saved: boolean;
          needsText?: boolean;
        };
        check(
          "opening a link-only save upgrades it in place without duplicating",
          savedAfterUpgrade.saved && !savedAfterUpgrade.needsText,
        );
        const readUrl = saved.get(articleUrl)?.readUrl;
        if (!readUrl) throw new Error("The article has no reading link");
        await page.goto(readUrl);
        await triggerActionFor(
          extension,
          page,
          "the reader's own copy",
          async () => (await cardText(page)).includes("In your library"),
        );
        await clickCard(page, "Open");
        await waitFor("the card to close", async () => !(await cardText(page)));
        check(
          "Open reuses the same reading tab",
          (await browser.pages()).length === 1 && page.url() === readUrl,
        );
        const second = page;
        await second.goto(`${articles}/join`);
        const offlineUrl = `${articles}/article?offline=${Date.now()}`;
        await second.goto(offlineUrl);
        await fetch(`${readerUrl}/mode?value=offline`);
        await triggerActionFor(extension, second, "the queued card", async () =>
          (await cardText(second)).includes("Waiting to send"),
        );
        check("an offline save waits on the device", true);
        if (shots) {
          await sleep(300);
          await second.screenshot({ path: join(shots, "queued.png") });
        }
        await second.keyboard.press("Escape");
        await triggerActionFor(
          extension,
          second,
          "a repeated offline save",
          async () => (await cardText(second)).includes("Waiting to send"),
        );
        await clickCard(second, "Cancel send");
        await waitFor("cancel confirmation", async () =>
          (await cardText(second)).includes("Canceled in this browser"),
        );
        check("cancel works without a connection", !saved.has(offlineUrl));
        await triggerActionFor(
          extension,
          second,
          "the requeued article",
          async () => (await cardText(second)).includes("Waiting to send"),
        );

        check("the run reused one tab", (await browser.pages()).length === 1);
        await browser.close();
        const restart = await launch(false);
        active = restart.browser;
        const again = restart.page;
        await again.goto(
          `chrome-extension://${restart.extension.id}/options.html`,
        );

        await waitFor("the waiting capture to survive", async () =>
          again.evaluate(async () => {
            const reply = (await chrome.runtime.sendMessage({
              type: "status",
            })) as {
              view?: { items?: { readUrl: string | null }[] };
            };
            return (reply.view?.items ?? []).some(
              (item) => item.readUrl === null,
            );
          }),
        );
        check("a queued save survives a browser restart", true);
        await again.waitForSelector("#waiting li");
        const count = await again.$$eval("#items li", (rows) => rows.length);
        check(
          "pending and completed saves are separate",
          count > 0 &&
            (await again.$$eval("#waiting li", (rows) => rows.length)) === 1,
        );
        check(
          "a browser receipt reopens the right article",
          await again.$$eval(
            "#items a",
            (links, url) => links.some((a) => a.href === url),
            saved.get(articleUrl)?.readUrl,
          ),
        );
        if (shots)
          await again.screenshot({
            path: join(shots, "options-queue.png"),
            fullPage: true,
          });
        await again.click("#clear");
        await again.keyboard.press("Escape");
        check(
          "canceling keeps the receipts",
          (await again.$$eval("#items li", (rows) => rows.length)) === count,
        );
        await again.click("#clear");
        await again.click("#accept");
        await again.waitForSelector("#history", { hidden: true });
        check(
          "clearing receipts leaves waiting articles and the library intact",
          saved.has(articleUrl) &&
            (await again.$$eval("#waiting li", (rows) => rows.length)) === 1,
        );

        await fetch(`${readerUrl}/mode?value=ok`);
        await again.click("#waiting li button");
        await waitFor(
          "the queued save to reach the reader",
          async () => {
            const after = await tokenOf(again);
            return (await lookup(after ?? "", offlineUrl)).saved;
          },
          20_000,
        );
        check("a reconnected browser sends what it kept", true);
        if (otherReader) {
          const original = await tokenOf(again);
          const otherOrigin = otherReader.url.origin;
          await again.click("#change");
          await editReader(`${otherOrigin}/feed`, again);
          await again.click("#connect");
          await waitFor(
            "a path to be refused",
            async () =>
              (await again.$eval("#message", (el) => el.textContent))?.includes(
                "without a page path",
              ) ?? false,
          );
          await again.click("#back");
          check(
            "cancelling a switch keeps the original reader",
            (await tokenOf(again)) === original &&
              (await again.$eval("#library", (el) =>
                el.getAttribute("href"),
              )) === readerUrl,
          );
          await again.click("#change");
          await editReader(otherOrigin, again);
          await again.click("#connect");
          await waitFor(
            "the other server to refuse the connection",
            async () =>
              (await again.$eval("#message", (el) => el.textContent))?.includes(
                "update its web app",
              ) ?? false,
          );
          check(
            "failed switching keeps the connected reader",
            (await tokenOf(again)) === original,
          );
          otherServerReady = true;
          await again.waitForSelector("#connect:enabled");
          await again.click("#connect");
          await waitFor(
            "the other reader to connect",
            async () =>
              (await tokenOf(again)) === "mrg_switchReaderFixture" &&
              (await again.$eval("#reader", (el) => el.textContent)) ===
                otherReader.url.host,
          );
          check(
            "the alternate server receives no previous token",
            !receivedAuthorization,
          );
          check(
            "a switch hides the old title and article link",
            await again.$eval(
              "#items",
              (node) =>
                node.textContent?.includes(
                  "Article from a previous connection",
                ) === true && !node.querySelector("a"),
            ),
          );
        }
        const finalTabs = await active.pages();
        check("restart reused one tab", finalTabs.length === 1);
        if (finalTabs.length !== 1)
          console.error(
            "Unexpected tabs",
            finalTabs.map((tab) => new URL(tab.url()).protocol),
          );
      }
    }
  }
} finally {
  await active?.close();
  await rm(work, { recursive: true, force: true });
  otherReader?.stop(true);
  disposableReader?.stop(true);
  articleServer.stop(true);
}

if (failures > 0) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("All checks passed");
