/**
 * Loads the built extension in a real Chromium and proves the reader path:
 * connect, save, recognise a duplicate, badge, undo, PDF refusal, and (with
 * the disposable reader) queue offline, survive a browser restart and send.
 *
 *   bun apps/chromium-extension/scripts/e2e.ts
 *   bun apps/chromium-extension/scripts/e2e.ts --reader=http://localhost:3107 \
 *     --email=reader@example.com --password='…' --shots=docs/capture-evidence/chromium
 *
 * The real-reader run needs a reader you can sign in to. It never touches the
 * owner's library; use a local or disposable one.
 */
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer-core";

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
const readerUrl = (flags.get("reader") ?? "http://127.0.0.1:4599").replace(
  /\/+$/,
  "",
);
const email = flags.get("email");
const password = flags.get("password");
const shots = flags.get("shots");
const knownToken = flags.get("token");
const disposable = readerUrl === "http://127.0.0.1:4599";
const chromium = process.env.CHROMIUM ?? "/usr/bin/chromium";
const articlePort = 4597;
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

type Stored = {
  id: string;
  title: string;
  url: string;
  readUrl: string;
  needsText?: boolean;
};
const saved = new Map<string, Stored>();
const highlights = new Map<
  string,
  { id: string; articleId: string; text: string }
>();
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
      port: 4599,
      async fetch(request) {
        const url = new URL(request.url);
        if (request.method === "OPTIONS") {
          return new Response(null, {
            status: 204,
            headers: {
              "access-control-allow-origin": "*",
              "access-control-allow-methods": "POST, GET, DELETE, OPTIONS",
              "access-control-allow-headers": "content-type, authorization",
            },
          });
        }
        if (url.pathname === "/api/reader/extension-token") {
          if (!supportsConnection) return new Response(null, { status: 404 });
          return Response.json({
            token: "mrg_e2eFixtureToken0000000000000000000000000",
          });
        }
        if (url.pathname === "/api/v1/saved") {
          const page = saved.get(url.searchParams.get("url") ?? "");
          return page
            ? Response.json({
                saved: true,
                articleId: page.id,
                title: page.title,
                readUrl: page.readUrl,
                notes: 0,
                marks: [...highlights.values()].filter(
                  (h) => h.articleId === page.id,
                ).length,
                ...(page.needsText ? { needsText: true } : {}),
              })
            : Response.json({ saved: false });
        }
        if (
          request.method === "POST" &&
          /^\/api\/v1\/articles\/[^/]+\/highlights$/.test(url.pathname)
        ) {
          const articleId = url.pathname.split("/")[4] ?? "";
          const body = (await request.json()) as { text: string };
          const page = [...saved.values()].find((p) => p.id === articleId);
          if (!page) return new Response("", { status: 404 });
          if (body.text.includes("Sidebar")) {
            return Response.json(
              {
                code: "passage_not_found",
                error: "That passage isn't in the saved article text.",
              },
              { status: 422 },
            );
          }
          const id = `hl-${highlights.size + 1}`;
          highlights.set(id, { id, articleId, text: body.text });
          return Response.json(
            {
              id,
              articleId,
              title: page.title,
              readUrl: page.readUrl,
              kind: "highlight",
              text: body.text,
              paragraphIndex: 0,
              occurrence: 0,
              created: true,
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

const work = await mkdtemp(join(tmpdir(), "marginalia-e2e-"));
const extensionDir = join(work, "extension");
const profile = join(work, "profile");
await cp(`${import.meta.dir}/../dist`, extensionDir, { recursive: true });
const manifest = JSON.parse(
  await readFile(join(extensionDir, "manifest.json"), "utf8"),
);
manifest.host_permissions = [`${readerUrl}/*`];
await writeFile(
  join(extensionDir, "manifest.json"),
  JSON.stringify(manifest, null, 2),
);
if (shots) await mkdir(shots, { recursive: true });

async function launch(): Promise<{
  browser: Browser;
  extension: LoadedExtension;
}> {
  const browser = await puppeteer.launch({
    executablePath: chromium,
    headless: true,
    userDataDir: profile,
    enableExtensions: [extensionDir],
    args: ["--no-first-run"],
  });
  let extension: LoadedExtension | undefined;
  for (let attempt = 0; attempt < 40 && !extension; attempt += 1) {
    await sleep(250);
    extension = [...(await browser.extensions()).values()].find(
      (value) => value.name === "Marginalia Capture",
    );
  }
  if (!extension) throw new Error("The extension did not load");
  return { browser, extension };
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

let { browser, extension } = await launch();

try {
  if (!disposable && !knownToken) {
    const signIn = await browser.newPage();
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
    await signIn.close();
  }

  const options = await browser.newPage();
  await options.goto(`chrome-extension://${extension.id}/options.html`);
  await waitFor("the setup form", () =>
    options.$eval("#setup", (node) => !(node as HTMLElement).hidden),
  );
  const editReader = (value: string) =>
    options.evaluate((address) => {
      const input = document.getElementById("origin") as HTMLInputElement;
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
      await waitFor("the reader upgrade instructions", () =>
        options.$eval("#message", (node) =>
          node.textContent.includes("update its web app"),
        ),
      );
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
  if (shots) await options.screenshot({ path: join(shots, "connected.png") });

  const page = await browser.newPage();
  await page.goto(`${articles}/join`);
  const articleUrl = `${articles}/article?run=${Date.now()}`;
  await page.goto(articleUrl);
  await sleep(300);
  await page.bringToFront();
  await extension.triggerAction(page);
  await waitFor("the save card", async () =>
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

  await page.bringToFront();
  await extension.triggerAction(page);
  await waitFor("the save card to come back", async () =>
    (await cardText(page)).includes("Saved"),
  );
  await extension.triggerAction(page);
  await waitFor("the already-saved card", async () =>
    (await cardText(page)).includes("In your library"),
  );
  check("a saved page is recognised", true);
  if (shots) {
    await sleep(300);
    await page.screenshot({ path: join(shots, "already.png") });
  }

  const badge = await options.evaluate(async (url) => {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find((value) => value.url === url);
    return tab?.id ? chrome.action.getBadgeText({ tabId: tab.id }) : "";
  }, articleUrl);
  check("the toolbar marks a saved page", badge === "✓");

  await page.evaluate(() => {
    const p = document.querySelectorAll("p")[1];
    if (!p?.firstChild) throw new Error("No paragraph to select");
    const range = document.createRange();
    range.setStart(p.firstChild, 0);
    range.setEnd(p.firstChild, 36);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
  });
  await page.bringToFront();
  await extension.triggerAction(page);
  await waitFor("the highlight button on an already-saved page", async () =>
    (await cardText(page)).includes("Highlight selection"),
  );
  await clickCard(page, "Highlight selection");
  await waitFor("the highlighted card", async () =>
    (await cardText(page)).includes("Highlighted"),
  );
  check("a selected passage becomes a highlight", true);
  if (shots) {
    await sleep(300);
    await page.screenshot({ path: join(shots, "highlighted.png") });
  }
  await clickCard(page, "Undo");
  await waitFor("highlight undo confirmation", async () =>
    (await cardText(page)).includes("Removed"),
  );
  check("undo removes a highlight created by the extension", true);

  const pdf = await browser.newPage();
  const pdfUrl = `${articles}/pdf?run=${Date.now()}`;
  await pdf.goto(pdfUrl);
  await sleep(500);
  await pdf.bringToFront();
  await extension.triggerAction(pdf);
  if (disposable) {
    await waitFor("the authenticated PDF save card", async () =>
      (await cardText(pdf)).includes("Saved"),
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
    const scanned = await browser.newPage();
    await scanned.goto(`${articles}/pdf-scanned`);
    await sleep(500);
    await scanned.bringToFront();
    await extension.triggerAction(scanned);
    await waitFor("the scanned PDF refusal", async () => {
      const text = await cardText(scanned);
      return text.includes("Not saved") && text.includes("scanned");
    });
    check("a scanned PDF is refused honestly", true);
    await scanned.close();
  } else {
    await waitFor("the terminal PDF result card", async () => {
      const text = await cardText(pdf);
      return (
        text.includes("Saved") ||
        text.includes("In your library") ||
        text.includes("Not saved")
      );
    });
    check("a PDF finishes through the browser PDF pipeline", true);
  }
  await pdf.close();

  if (disposable && disposableReader) {
    const linkOnlyUrl = `${articles}/article?paywall=1&run=${Date.now()}`;
    const linkReply = await options.evaluate(async (targetUrl) => {
      return (await chrome.runtime.sendMessage({
        type: "saveLink",
        url: targetUrl,
      })) as { ok: boolean; link?: { articleId: string; needsText: boolean } };
    }, linkOnlyUrl);
    check(
      "a link can be saved without opening it",
      Boolean(linkReply.ok && linkReply.link?.needsText),
    );
    const upgraded = await browser.newPage();
    await upgraded.goto(linkOnlyUrl);
    await sleep(300);
    await upgraded.bringToFront();
    await extension.triggerAction(upgraded);
    await waitFor("the upgraded article card", async () =>
      (await cardText(upgraded)).includes("Saved"),
    );
    const savedAfterUpgrade = (await lookup(token ?? "", linkOnlyUrl)) as {
      saved: boolean;
      needsText?: boolean;
    };
    check(
      "opening a link-only save upgrades it in place without duplicating",
      savedAfterUpgrade.saved && !savedAfterUpgrade.needsText,
    );
    await upgraded.close();
    const second = await browser.newPage();
    await second.goto(`${articles}/join`);
    const offlineUrl = `${articles}/article?offline=${Date.now()}`;
    await second.goto(offlineUrl);
    await fetch(`${readerUrl}/mode?value=offline`);
    await second.bringToFront();
    await extension.triggerAction(second);
    await waitFor("the queued card", async () =>
      (await cardText(second)).includes("Saved for later"),
    );
    check("an offline save waits on the device", true);
    if (shots) await second.screenshot({ path: join(shots, "queued.png") });

    await browser.close();
    ({ browser, extension } = await launch());
    const again = await browser.newPage();
    await again.goto(`chrome-extension://${extension.id}/options.html`);

    await waitFor("the waiting capture to survive", async () =>
      again.evaluate(async () => {
        const reply = (await chrome.runtime.sendMessage({
          type: "status",
        })) as {
          view?: { items?: { readUrl: string | null }[] };
        };
        return (reply.view?.items ?? []).some((item) => item.readUrl === null);
      }),
    );
    check("a queued save survives a browser restart", true);
    if (shots)
      await again.screenshot({ path: join(shots, "options-queue.png") });

    await fetch(`${readerUrl}/mode?value=ok`);
    await again.evaluate(async () => {
      const reply = (await chrome.runtime.sendMessage({ type: "status" })) as {
        view?: { items?: { id: string; readUrl: string | null }[] };
      };
      const pending = (reply.view?.items ?? []).find(
        (item) => item.readUrl === null,
      );
      if (pending) {
        await chrome.runtime.sendMessage({ type: "retry", id: pending.id });
        await chrome.runtime.sendMessage({ type: "pump" });
      }
    });
    await waitFor(
      "the queued save to reach the reader",
      async () => {
        const after = await tokenOf(again);
        return (await lookup(after ?? "", offlineUrl)).saved;
      },
      20_000,
    );
    check("a reconnected browser sends what it kept", true);
    await browser.close();
  }
} finally {
  await browser.close().catch(() => {});
  await rm(work, { recursive: true, force: true });
  disposableReader?.stop(true);
  articleServer.stop(true);
}

if (failures > 0) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("All checks passed");
