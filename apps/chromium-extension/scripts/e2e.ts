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
    if (url.pathname === "/pdf")
      return new Response(
        "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/MediaBox[0 0 300 300]/Parent 2 0 R>>endobj\ntrailer<</Root 1 0 R>>",
        { headers: { "content-type": "application/pdf" } },
      );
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

type Stored = { id: string; title: string; url: string; readUrl: string };
const saved = new Map<string, Stored>();
let mode: "ok" | "offline" = "ok";

const disposableReader = disposable
  ? Bun.serve({
      hostname: "127.0.0.1",
      port: 4599,
      async fetch(request) {
        const url = new URL(request.url);
        if (url.pathname === "/api/reader/extension-token")
          return Response.json({
            token: "mrg_e2eFixtureToken0000000000000000000000000",
          });
        if (url.pathname === "/api/v1/saved") {
          const page = saved.get(url.searchParams.get("url") ?? "");
          return page
            ? Response.json({
                saved: true,
                articleId: page.id,
                title: page.title,
                readUrl: page.readUrl,
                notes: 0,
                marks: 0,
              })
            : Response.json({ saved: false });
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
          const page: Stored =
            existing ??
            ({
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

  const pdf = await browser.newPage();
  await pdf.goto(`${articles}/pdf`);
  await sleep(500);
  await pdf.bringToFront();
  await extension.triggerAction(pdf);
  await waitFor("the PDF refusal", async () =>
    (await cardText(pdf)).includes("PDF"),
  );
  check("a PDF says what to do instead", true);
  if (shots) await pdf.screenshot({ path: join(shots, "pdf.png") });
  await pdf.close();

  if (disposable && disposableReader) {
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
