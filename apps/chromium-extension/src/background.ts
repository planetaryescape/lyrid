import {
  type Extracted,
  httpUrlSchema,
  strict,
} from "@marginalia/capture/contract";
import { CaptureDelivery } from "@marginalia/capture/delivery";
import { Layer, ManagedRuntime, Result, Schema } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { identityLayer, permissionLayer, storageLayer } from "./chromium";
import { Controller, execute } from "./controller";
import { type CardState, extractionMessage } from "./protocol";

const httpLayer = FetchHttpClient.layer.pipe(
  Layer.provide([
    Layer.succeed(FetchHttpClient.RequestInit, {
      redirect: "error",
      credentials: "omit",
      referrerPolicy: "no-referrer",
    }),
    Layer.succeed(HttpClient.TracerPropagationEnabled, false),
  ]),
);

const runtime = ManagedRuntime.make(
  Controller.layer.pipe(
    Layer.provide([
      storageLayer,
      permissionLayer,
      identityLayer,
      CaptureDelivery.layer.pipe(Layer.provide(httpLayer)),
    ]),
  ),
);

const run = (input: unknown) => runtime.runPromise(execute(input));

type Extraction =
  | { readonly ok: true; readonly page: Extracted }
  | { readonly ok: false; readonly reason: "pdf" | "short" };

const waiting = new Map<number, (value: Extraction) => void>();

/** The address a save and a lookup share: no fragment, no trailing spaces. */
function address(value: string): string {
  try {
    const url = new URL(value);
    url.hash = "";
    return url.href;
  } catch {
    return value;
  }
}

async function extract(tabId: number): Promise<Extraction> {
  const arrived = new Promise<Extraction>((resolve) => {
    const timer = setTimeout(() => {
      waiting.delete(tabId);
      resolve({ ok: false, reason: "short" });
    }, 15_000);
    waiting.set(tabId, (value) => {
      clearTimeout(timer);
      waiting.delete(tabId);
      resolve(value);
    });
  });
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["extract.js"],
    });
  } catch {
    waiting.get(tabId)?.({ ok: false, reason: "short" });
  }
  return arrived;
}

async function showCard(tabId: number, state: CardState) {
  const message = { type: "card", state };
  try {
    await chrome.tabs.sendMessage(tabId, message);
  } catch {
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ["card.js"],
      });
      await chrome.tabs.sendMessage(tabId, message);
    } catch {
      // The page may forbid injection; the save still happened.
    }
  }
}

function failedSave(
  reply: { message: string; view?: { authBlocked: boolean } },
  origin: string,
): CardState {
  if (reply.view?.authBlocked)
    return {
      kind: "error",
      message: "Marginalia needs you to sign in again.",
      readerUrl: origin,
    };
  return { kind: "error", message: reply.message };
}

async function saveTab(tabId: number, rawUrl: string) {
  const url = address(rawUrl);
  if (!Schema.is(httpUrlSchema)(url)) {
    await showCard(tabId, {
      kind: "unsupported",
      title: "This page can't be saved",
      detail: "Marginalia saves articles on the web, not browser pages.",
    });
    return;
  }
  const status = await run({ type: "status" });
  const origin = status.view?.origin ?? "";
  if (!origin) {
    await new Promise<void>((resolve) =>
      chrome.runtime.openOptionsPage(resolve),
    );
    return;
  }
  await showCard(tabId, { kind: "saving", title: "" });

  const lookup = await run({ type: "lookup", url });
  if (!lookup.ok) {
    await showCard(tabId, failedSave(lookup, origin));
    return;
  }
  if (lookup.saved) {
    await showCard(tabId, {
      kind: "already",
      title: lookup.saved.title,
      readUrl: lookup.saved.readUrl,
      notes: lookup.saved.notes,
      marks: lookup.saved.marks,
      latestNote: lookup.saved.latestNote?.text ?? null,
    });
    return;
  }

  const extracted = await extract(tabId);
  if (!extracted.ok) {
    await showCard(
      tabId,
      extracted.reason === "pdf"
        ? {
            kind: "unsupported",
            title: "PDFs aren't saved from the browser yet",
            detail:
              "Open it in Marginalia's add menu to keep its text and page numbers.",
            readerUrl: origin,
          }
        : {
            kind: "unsupported",
            title: "No article text here",
            detail:
              "Marginalia keeps the article itself, not feeds, apps or browser pages.",
            readerUrl: origin,
          },
    );
    return;
  }

  const binding = status.view?.binding ?? "";
  const page: Extracted = { ...extracted.page, url };
  const queued = await run({ type: "enqueue", page, binding });
  if (!queued.ok) {
    await showCard(tabId, { kind: "error", message: queued.message });
    return;
  }
  const added = queued.view?.items.at(-1);
  await run({ type: "pump" });
  const after = await run({ type: "status" });
  const item = added
    ? after.view?.items.find((value) => value.id === added.id)
    : undefined;
  if (item?.readUrl)
    await showCard(tabId, {
      kind: "saved",
      id: added?.id ?? "",
      title: item.title,
      readUrl: item.readUrl,
    });
  else
    await showCard(tabId, {
      kind: "queued",
      id: added?.id ?? "",
      title: added?.title ?? page.title,
      detail: after.view?.authBlocked
        ? "Marginalia needs you to sign in again before it can save this."
        : "No connection right now. It will save when you're back online.",
    });
  if (added) void refreshBadge(tabId, url);
}

async function undo(
  id: string,
  tabId: number,
  url: string,
): Promise<CardState> {
  const reply = await run({ type: "undo", id });
  if (reply.undo === "removed") {
    badgeCache.delete(address(url));
    setBadge(tabId, false);
    return { kind: "removed", message: reply.message };
  }
  return { kind: "error", message: reply.message };
}

async function retry(id: string): Promise<CardState> {
  await run({ type: "retry", id });
  await run({ type: "pump" });
  const reply = await run({ type: "status" });
  const item = reply.view?.items.find((value) => value.id === id);
  if (!item)
    return { kind: "removed", message: "This page is no longer queued." };
  if (item.readUrl)
    return {
      kind: "saved",
      id,
      title: item.title,
      readUrl: item.readUrl,
    };
  return {
    kind: "queued",
    id,
    title: item.title,
    detail: reply.view?.authBlocked
      ? "Marginalia needs you to sign in again."
      : "Still offline. It stays queued on this device.",
  };
}

const badgeCache = new Map<string, { saved: boolean; at: number }>();

function setBadge(tabId: number, saved: boolean) {
  void chrome.action.setBadgeText({ tabId, text: saved ? "✓" : "" });
  if (saved) {
    void chrome.action.setBadgeBackgroundColor({ tabId, color: "#201d1b" });
    void chrome.action.setBadgeTextColor({ tabId, color: "#faf8f5" });
  }
  void chrome.action.setTitle({
    tabId,
    title: saved ? "In your Marginalia library" : "Save to Marginalia",
  });
}

async function refreshBadge(tabId: number, rawUrl: string) {
  const url = address(rawUrl);
  if (!Schema.is(httpUrlSchema)(url)) return;
  const status = await run({ type: "status" });
  if (!status.view?.origin) return;
  const cached = badgeCache.get(url);
  if (cached && Date.now() - cached.at < 60_000) {
    setBadge(tabId, cached.saved);
    return;
  }
  const lookup = await run({ type: "lookup", url });
  if (!lookup.ok) return;
  const saved = Boolean(lookup.saved);
  badgeCache.set(url, { saved, at: Date.now() });
  setBadge(tabId, saved);
}

const pendingTab = new Map<number, number>();

function scheduleBadge(tabId: number, url: string) {
  const previous = pendingTab.get(tabId);
  if (previous !== undefined) clearTimeout(previous);
  pendingTab.set(
    tabId,
    setTimeout(() => {
      pendingTab.delete(tabId);
      refreshBadge(tabId, url).catch(() => {});
    }, 400) as unknown as number,
  );
}

chrome.tabs.onActivated.addListener(({ tabId }) => {
  chrome.tabs.get(tabId).then(
    (tab) => {
      if (tab.url) scheduleBadge(tabId, tab.url);
    },
    () => {},
  );
});

chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (tab.url && (change.url || change.status === "complete"))
    scheduleBadge(tabId, tab.url);
});

const saving = new Set<number>();

function save(tabId: number, url: string) {
  if (saving.has(tabId)) return;
  saving.add(tabId);
  saveTab(tabId, url)
    .catch(() =>
      showCard(tabId, {
        kind: "error",
        message: "Something went wrong. Nothing was saved.",
      }),
    )
    .finally(() => saving.delete(tabId));
}

chrome.action.onClicked.addListener((tab) => {
  if (tab.id === undefined) return;
  save(tab.id, tab.url ?? "");
});

type Arrival = { value: Extraction; url: string };

function extractionOf(input: unknown): Arrival | null {
  const message = Schema.decodeUnknownResult(extractionMessage)(input, strict);
  if (Result.isFailure(message)) return null;
  return message.success.type === "extracted"
    ? {
        url: message.success.url,
        value: { ok: true, page: message.success.page },
      }
    : {
        url: message.success.url,
        value: { ok: false, reason: message.success.reason },
      };
}

chrome.runtime.onMessage.addListener((input: unknown, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;
  const decoded = Schema.decodeUnknownResult(
    Schema.Struct({ type: Schema.String }),
  )(input);
  if (Result.isFailure(decoded)) return false;
  const type = decoded.success.type;
  if (sender.url === chrome.runtime.getURL("options.html")) {
    run(input).then(
      (reply) => sendResponse(reply),
      () => sendResponse({ ok: false, message: "The extension failed." }),
    );
    return true;
  }
  if (sender.tab?.id === undefined || sender.frameId !== 0) return false;
  const tabId = sender.tab.id;
  const arrival = extractionOf(input);
  if (arrival) {
    if (address(sender.url ?? "") === address(arrival.url))
      waiting.get(tabId)?.(arrival.value);
    return false;
  }
  if (type === "open") {
    const url = Schema.decodeUnknownResult(httpUrlSchema)(
      (input as { url?: unknown }).url,
    );
    if (Result.isSuccess(url)) void chrome.tabs.create({ url: url.success });
    sendResponse({ ok: true });
    return false;
  }
  if (type === "connect") {
    void chrome.runtime.openOptionsPage();
    sendResponse({ ok: true });
    return false;
  }
  if (type === "retry") {
    const id = (input as { id?: unknown }).id;
    if (typeof id !== "string") return false;
    retry(id).then(sendResponse, () =>
      sendResponse({ kind: "error", message: "Still offline." }),
    );
    return true;
  }
  if (type === "undo") {
    const id = (input as { id?: unknown }).id;
    if (typeof id !== "string") return false;
    undo(id, tabId, sender.url ?? "").then(sendResponse, () =>
      sendResponse({ kind: "error", message: "Undo didn't finish." }),
    );
    return true;
  }
  if (type === "save") {
    save(tabId, sender.url ?? "");
    sendResponse({ ok: true });
    return false;
  }
  return false;
});

const wake = () => {
  run({ type: "pump" }).catch(() => {});
};
chrome.alarms.create("outbox", { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "outbox") wake();
});
chrome.runtime.onStartup.addListener(wake);
chrome.runtime.onInstalled.addListener((details) => {
  wake();
  if (details.reason === "install") void chrome.runtime.openOptionsPage();
});
