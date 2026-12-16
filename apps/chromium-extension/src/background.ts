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
import {
  type CardState,
  extractionMessage,
  type SelectionQuote,
} from "./protocol";

const MENU_HIGHLIGHT = "marginalia-highlight";
const MENU_SAVE_LINK = "marginalia-save-link";
const PDF_POLL_INTERVAL_MS = 750;
const PDF_POLL_TIMEOUT_MS = 25_000;
const MAX_HIGHLIGHT_BYTES = 32_000;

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
  | {
      readonly ok: true;
      readonly kind: "article";
      readonly page: Extracted;
      readonly selection?: SelectionQuote;
      readonly selectionTooLarge?: boolean;
    }
  | {
      readonly ok: true;
      readonly kind: "pdf";
      readonly fileName: string;
      readonly storageId: string;
    }
  | {
      readonly ok: false;
      readonly reason:
        | "pdf_large"
        | "pdf_failed"
        | "short"
        | "large"
        | "changed";
      readonly detail?: string;
      readonly selection?: SelectionQuote;
      readonly selectionTooLarge?: boolean;
    };

type Waiter = {
  opId: string;
  binding: string;
  resolve: (arrival: Arrival) => void;
  extend: (ms: number) => void;
};

const waiting = new Map<number, Waiter>();
const grantedUploadUrls = new Map<
  number,
  { opId: string; url: string; uploadUrl: string }
>();

function address(value: string): string {
  try {
    const url = new URL(value);
    url.hash = "";
    return url.href;
  } catch {
    return value;
  }
}

function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

function decodeBase64(data: string): Uint8Array {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function extract(
  tabId: number,
  expected: string,
  binding: string,
): Promise<Extraction> {
  const opId = crypto.randomUUID();
  const arrived = new Promise<Extraction>((resolve) => {
    let timer = setTimeout(() => {
      if (waiting.get(tabId)?.opId === opId) waiting.delete(tabId);
      if (grantedUploadUrls.get(tabId)?.opId === opId)
        grantedUploadUrls.delete(tabId);
      resolve({ ok: false, reason: "short" });
    }, 15_000);
    const finish = (arrival: Arrival) => {
      clearTimeout(timer);
      if (waiting.get(tabId)?.opId === opId) waiting.delete(tabId);
      if (grantedUploadUrls.get(tabId)?.opId === opId)
        grantedUploadUrls.delete(tabId);
      resolve(
        address(arrival.url) === address(expected)
          ? arrival.value
          : { ok: false, reason: "changed" },
      );
    };
    waiting.set(tabId, {
      opId,
      binding,
      resolve: finish,
      extend: (ms: number) => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          if (waiting.get(tabId)?.opId === opId) waiting.delete(tabId);
          if (grantedUploadUrls.get(tabId)?.opId === opId)
            grantedUploadUrls.delete(tabId);
          resolve({
            ok: false,
            reason: "pdf_failed",
            detail: "Uploading this PDF timed out.",
          });
        }, ms);
      },
    });
  });
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: (id: string) => {
        (globalThis as { __mrgCaptureOpId?: string }).__mrgCaptureOpId = id;
      },
      args: [opId],
    });
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["extract.js"],
    });
  } catch {
    if (waiting.get(tabId)?.opId === opId) {
      waiting.get(tabId)?.resolve({
        opId,
        url: expected,
        value: { ok: false, reason: "short" },
      });
    }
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
    } catch {}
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

async function pollPdfImport(
  tabId: number,
  params: {
    importId: string;
    externalId: string;
    binding: string;
    origin: string;
    url: string;
    fileName: string;
  },
) {
  const { importId, externalId, binding, origin, url, fileName } = params;
  const deadline = Date.now() + PDF_POLL_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await sleep(PDF_POLL_INTERVAL_MS);
    const polled = await run({
      type: "pdfStatus",
      importId,
      ...(externalId ? { externalId } : {}),
      binding,
    });
    if (!polled.ok || !polled.pdfStatus) {
      await showCard(tabId, failedSave(polled, origin));
      return;
    }
    const status = polled.pdfStatus;
    if (status.status === "ready" && status.readUrl) {
      badgeCache.set(`${binding}\n${url}`, { saved: true, at: Date.now() });
      setBadge(tabId, true);
      await showCard(tabId, {
        kind: "saved",
        id: polled.itemId ?? "",
        title: status.title || fileName,
        readUrl: status.readUrl,
      });
      return;
    }
    if (status.status === "failed") {
      await showCard(tabId, {
        kind: "unsupported",
        title: "This PDF couldn't be saved",
        detail:
          status.error || "Open it in Marginalia's add menu to check the file.",
        readerUrl: origin,
      });
      return;
    }
  }

  await showCard(tabId, {
    kind: "pdfReading",
    importId,
    externalId,
    binding,
    url,
    fileName,
    readerUrl: origin,
  });
}

async function finishPdfImport(
  tabId: number,
  url: string,
  binding: string,
  origin: string,
  fileName: string,
  storageId: string,
) {
  await showCard(tabId, {
    kind: "saving",
    title: fileName,
    detail: "Reading PDF in Marginalia…",
  });
  const started = await run({
    type: "startPdf",
    storageId,
    fileName,
    url,
    binding,
  });
  if (!started.ok || !started.pdfStart) {
    await showCard(tabId, failedSave(started, origin));
    return;
  }
  if (started.pdfStart.status === "ready") {
    badgeCache.set(`${binding}\n${url}`, { saved: true, at: Date.now() });
    setBadge(tabId, true);
    await showCard(tabId, {
      kind: "saved",
      id: "",
      title: started.pdfStart.title,
      readUrl: started.pdfStart.readUrl,
    });
    return;
  }

  await pollPdfImport(tabId, {
    importId: started.pdfStart.importId,
    externalId: started.itemId ?? "",
    binding,
    origin,
    url,
    fileName,
  });
}

async function ensureConnected(tabId: number) {
  const status = await run({ type: "status" });
  if (!status.ok) {
    await showCard(tabId, {
      kind: "error",
      message:
        status.message ||
        "The extension's storage could not be read. Nothing was saved.",
    });
    return null;
  }
  const origin = status.view?.origin ?? "";
  if (!origin) {
    await new Promise<void>((resolve) =>
      chrome.runtime.openOptionsPage(resolve),
    );
    return null;
  }
  return { origin, binding: status.view?.binding ?? "" };
}

function refusalCard(
  extracted: Extract<Extraction, { ok: false }>,
  origin: string,
): CardState {
  if (extracted.reason === "pdf_large" || extracted.reason === "pdf_failed") {
    return {
      kind: "unsupported",
      title: "This PDF couldn't be saved",
      detail:
        extracted.detail ||
        "Open it in Marginalia's add menu to keep its text and page numbers.",
      readerUrl: origin,
    };
  }
  if (extracted.reason === "changed") {
    return {
      kind: "unsupported",
      title: "The page changed before it saved",
      detail: "Nothing was saved. Open the article again and save it.",
      readerUrl: origin,
    };
  }
  if (extracted.reason === "large") {
    return {
      kind: "unsupported",
      title: "This article is too large to save",
      detail: "Extracted article exceeds the 2 MB request limit.",
      readerUrl: origin,
    };
  }
  return {
    kind: "unsupported",
    title: "No article text here",
    detail:
      "Marginalia keeps the article itself, not feeds, apps or browser pages.",
    readerUrl: origin,
  };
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
  const reader = await ensureConnected(tabId);
  if (!reader) return;
  const { origin, binding } = reader;

  await showCard(tabId, { kind: "saving", title: "" });

  const lookup = await run({ type: "lookup", url });
  if (!lookup.ok) {
    await showCard(tabId, failedSave(lookup, origin));
    return;
  }
  if (lookup.saved && !lookup.saved.needsText) {
    let hasSelection = false;
    try {
      const results = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => Boolean(window.getSelection()?.toString().trim()),
      });
      hasSelection = Boolean(results[0]?.result);
    } catch {
      hasSelection = false;
    }
    await showCard(tabId, {
      kind: "already",
      title: lookup.saved.title,
      readUrl: lookup.saved.readUrl,
      notes: lookup.saved.notes,
      marks: lookup.saved.marks,
      ...(hasSelection ? { hasSelection: true } : {}),
    });
    return;
  }

  const extracted = await extract(tabId, url, binding);
  if (!extracted.ok) {
    await showCard(tabId, refusalCard(extracted, origin));
    return;
  }
  if (extracted.kind === "pdf") {
    await finishPdfImport(
      tabId,
      url,
      binding,
      origin,
      extracted.fileName,
      extracted.storageId,
    );
    return;
  }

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
  if (item?.readUrl) {
    badgeCache.set(`${binding}\n${url}`, { saved: true, at: Date.now() });
    setBadge(tabId, true);
    await showCard(tabId, {
      kind: "saved",
      id: added?.id ?? "",
      title: item.title,
      readUrl: item.readUrl,
    });
  } else
    await showCard(tabId, {
      kind: "queued",
      id: added?.id ?? "",
      title: added?.title ?? page.title,
      detail: item?.status ?? "No connection right now.",
    });
}

async function highlightTabSelection(
  tabId: number,
  rawUrl: string,
  menuSelectionText?: string,
) {
  const url = address(rawUrl);
  if (!Schema.is(httpUrlSchema)(url)) {
    await showCard(tabId, {
      kind: "unsupported",
      title: "This page can't be highlighted",
      detail: "Marginalia highlights passages in web articles.",
    });
    return;
  }
  const clickText = menuSelectionText?.replace(/\s+/g, " ").trim() ?? "";
  if (
    clickText &&
    new TextEncoder().encode(clickText).byteLength > MAX_HIGHLIGHT_BYTES
  ) {
    await showCard(tabId, {
      kind: "unsupported",
      title: "Selection is too long",
      detail: "Select a shorter passage (under 32 KB) to highlight.",
    });
    return;
  }

  const reader = await ensureConnected(tabId);
  if (!reader) return;
  const { origin, binding } = reader;

  await showCard(tabId, {
    kind: "saving",
    title: "Highlighting passage…",
  });

  const lookup = await run({ type: "lookup", url });
  if (!lookup.ok) {
    await showCard(tabId, failedSave(lookup, origin));
    return;
  }

  const extracted = await extract(tabId, url, binding);
  const liveSelection =
    extracted.ok && extracted.kind === "article"
      ? extracted.selection
      : !extracted.ok
        ? extracted.selection
        : undefined;
  const selectionTooLarge =
    (extracted.ok && extracted.kind === "article"
      ? extracted.selectionTooLarge
      : !extracted.ok
        ? extracted.selectionTooLarge
        : false) ?? false;

  let selectedText = "";
  let prefix: string | undefined;
  let suffix: string | undefined;

  if (clickText) {
    selectedText = clickText;
    if (liveSelection?.text === clickText) {
      prefix = liveSelection.prefix;
      suffix = liveSelection.suffix;
    }
  } else {
    if (selectionTooLarge) {
      await showCard(tabId, {
        kind: "unsupported",
        title: "Selection is too long",
        detail: "Select a shorter passage (under 32 KB) to highlight.",
      });
      return;
    }
    selectedText = liveSelection?.text ?? "";
    prefix = liveSelection?.prefix;
    suffix = liveSelection?.suffix;
  }

  if (!selectedText) {
    await showCard(tabId, {
      kind: "unsupported",
      title: "No passage selected",
      detail: "Select a passage in the article before highlighting.",
    });
    return;
  }

  let articleId =
    lookup.saved && !lookup.saved.needsText
      ? lookup.saved.articleId
      : undefined;
  let readUrl =
    lookup.saved && !lookup.saved.needsText ? lookup.saved.readUrl : undefined;

  if (!articleId) {
    if (!extracted.ok) {
      await showCard(tabId, refusalCard(extracted, origin));
      return;
    }
    if (extracted.kind === "pdf") {
      await finishPdfImport(
        tabId,
        url,
        binding,
        origin,
        extracted.fileName,
        extracted.storageId,
      );
      return;
    }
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
    if (!item?.readUrl) {
      await showCard(tabId, {
        kind: "queued",
        id: added?.id ?? "",
        title: added?.title ?? page.title,
        detail:
          "Saved for later. Highlight this passage in Marginalia once it finishes sending.",
      });
      return;
    }
    readUrl = item.readUrl;
    articleId = new URL(item.readUrl).pathname.split("/").pop();
    badgeCache.set(`${binding}\n${url}`, { saved: true, at: Date.now() });
    setBadge(tabId, true);
  }

  if (!articleId) {
    await showCard(tabId, {
      kind: "error",
      message: "Couldn't locate the saved article for this highlight.",
      readerUrl: origin,
    });
    return;
  }

  const marked = await run({
    type: "highlight",
    articleId,
    text: selectedText,
    ...(prefix ? { prefix } : {}),
    ...(suffix ? { suffix } : {}),
    binding,
  });
  if (!marked.ok || !marked.highlight) {
    if (marked.reason === "passage_not_found") {
      await showCard(tabId, {
        kind: "unsupported",
        title: "Passage not in saved article",
        detail:
          "That text isn't part of the saved article body. Open it in Marginalia to mark inside the article.",
        readerUrl: readUrl ?? origin,
      });
      return;
    }
    await showCard(tabId, failedSave(marked, origin));
    return;
  }

  badgeCache.set(`${binding}\n${url}`, { saved: true, at: Date.now() });
  setBadge(tabId, true);
  await showCard(tabId, {
    kind: "highlighted",
    articleId: marked.highlight.articleId,
    highlightId: marked.highlight.id,
    binding,
    title: marked.highlight.title,
    quote: marked.highlight.text,
    readUrl: marked.highlight.readUrl,
  });
}

async function saveLinkFromTab(tabId: number, rawLinkUrl: string) {
  const linkUrl = address(rawLinkUrl);
  if (!Schema.is(httpUrlSchema)(linkUrl)) {
    await showCard(tabId, {
      kind: "unsupported",
      title: "This link can't be saved",
      detail: "Marginalia saves public web links.",
    });
    return;
  }
  const reader = await ensureConnected(tabId);
  if (!reader) return;
  const { origin, binding } = reader;

  await showCard(tabId, {
    kind: "saving",
    title: "Saving link…",
    detail: "Reading the linked page in Marginalia…",
  });

  const saved = await run({ type: "saveLink", url: linkUrl, binding });
  if (!saved.ok || !saved.link) {
    if (saved.reason === "invalid") {
      await showCard(tabId, {
        kind: "unsupported",
        title: "This link can't be saved directly",
        detail: saved.message,
        readerUrl: origin,
      });
      return;
    }
    await showCard(tabId, failedSave(saved, origin));
    return;
  }

  const receipt = saved.link;
  if (!receipt.created && !receipt.needsText) {
    await showCard(tabId, {
      kind: "already",
      title: receipt.title,
      readUrl: receipt.readUrl,
      notes: receipt.notes ?? 0,
      marks: receipt.marks ?? 0,
    });
    return;
  }

  badgeCache.set(`${binding}\n${linkUrl}`, {
    saved: !receipt.needsText,
    at: Date.now(),
  });
  if (receipt.needsText) {
    await showCard(tabId, {
      kind: "savedLink",
      id: saved.itemId ?? "",
      title: receipt.title,
      detail:
        "Marginalia couldn't read that page directly. Open it and click Marginalia to save the full text.",
      readUrl: receipt.readUrl,
    });
    return;
  }
  await showCard(tabId, {
    kind: "saved",
    id: saved.itemId ?? "",
    title: receipt.title,
    readUrl: receipt.readUrl,
  });
}

async function undo(
  id: string,
  tabId: number,
  url: string,
): Promise<CardState> {
  const reply = await run({ type: "undo", id });
  if (reply.undo === "removed") {
    const status = await run({ type: "status" });
    badgeCache.delete(`${status.view?.binding ?? ""}\n${address(url)}`);
    setBadge(tabId, false);
    return { kind: "removed", message: reply.message };
  }
  return { kind: "error", message: reply.message };
}

async function undoHighlight(input: {
  articleId: string;
  highlightId: string;
  binding: string;
  title: string;
  quote: string;
  readUrl: string;
}): Promise<CardState> {
  const reply = await run({
    type: "undoHighlight",
    articleId: input.articleId,
    highlightId: input.highlightId,
    binding: input.binding,
  });
  if (reply.undo === "removed") {
    return { kind: "removed", message: reply.message };
  }
  return {
    kind: "highlighted",
    articleId: input.articleId,
    highlightId: input.highlightId,
    binding: input.binding,
    title: input.title,
    quote: input.quote,
    readUrl: input.readUrl,
    error: reply.message || "Couldn't remove that highlight. Try again.",
  };
}

async function retry(id: string): Promise<CardState> {
  await run({ type: "retry", id });
  await run({ type: "pump", id });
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
  return { kind: "queued", id, title: item.title, detail: item.status };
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
  const binding = status.ok ? (status.view?.binding ?? "") : "";
  if (!binding) {
    setBadge(tabId, false);
    return;
  }
  const key = `${binding}\n${url}`;
  const cached = badgeCache.get(key);
  if (cached && Date.now() - cached.at < 60_000) {
    setBadge(tabId, cached.saved);
    return;
  }
  const lookup = await run({ type: "lookup", url });
  if (!lookup.ok) return;
  const after = await run({ type: "status" });
  if ((after.view?.binding ?? "") !== binding) return;
  const saved = Boolean(lookup.saved && !lookup.saved.needsText);
  badgeCache.set(key, { saved, at: Date.now() });
  setBadge(tabId, saved);
}

async function clearBadges() {
  badgeCache.clear();
  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) if (tab.id !== undefined) setBadge(tab.id, false);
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
      else setBadge(tabId, false);
    },
    () => {},
  );
});

chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (!change.url && change.status !== "complete") return;
  if (tab.url) scheduleBadge(tabId, tab.url);
  else setBadge(tabId, false);
});

const saving = new Set<number>();

function withTabLock(tabId: number, work: () => Promise<void>) {
  if (saving.has(tabId)) return;
  saving.add(tabId);
  work()
    .catch(() =>
      showCard(tabId, {
        kind: "error",
        message: "Something went wrong. Nothing was saved.",
      }),
    )
    .finally(() => saving.delete(tabId));
}

function save(tabId: number, url: string) {
  withTabLock(tabId, () => saveTab(tabId, url));
}

chrome.action.onClicked.addListener((tab) => {
  if (tab.id === undefined) return;
  save(tab.id, tab.url ?? "");
});

chrome.commands?.onCommand.addListener((command, tab) => {
  if (command !== "highlight-selection" || tab?.id === undefined) return;
  const tabId = tab.id;
  withTabLock(tabId, () => highlightTabSelection(tabId, tab.url ?? ""));
});

function setupContextMenus() {
  if (!chrome.contextMenus) return;
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_HIGHLIGHT,
      title: "Highlight in Marginalia",
      contexts: ["selection"],
    });
    chrome.contextMenus.create({
      id: MENU_SAVE_LINK,
      title: "Save link to Marginalia",
      contexts: ["link"],
    });
  });
}

chrome.contextMenus?.onClicked.addListener((info, tab) => {
  if (tab?.id === undefined) return;
  const tabId = tab.id;
  if (info.menuItemId === MENU_HIGHLIGHT) {
    withTabLock(tabId, () =>
      highlightTabSelection(tabId, tab.url ?? "", info.selectionText),
    );
  } else if (info.menuItemId === MENU_SAVE_LINK && info.linkUrl) {
    withTabLock(tabId, () => saveLinkFromTab(tabId, info.linkUrl ?? ""));
  }
});

type Arrival = { opId: string; value: Extraction; url: string };

function extractionOf(input: unknown): Arrival | null {
  const message = Schema.decodeUnknownResult(extractionMessage)(input, strict);
  if (Result.isFailure(message)) return null;
  if (message.success.type === "extracted") {
    return {
      opId: message.success.opId,
      url: message.success.url,
      value: {
        ok: true,
        kind: "article",
        page: message.success.page,
        ...(message.success.selection
          ? { selection: message.success.selection }
          : {}),
        ...(message.success.selectionTooLarge
          ? { selectionTooLarge: true }
          : {}),
      },
    };
  }
  if (message.success.type === "pdfUploaded") {
    return {
      opId: message.success.opId,
      url: message.success.url,
      value: {
        ok: true,
        kind: "pdf",
        fileName: message.success.fileName,
        storageId: message.success.storageId,
      },
    };
  }
  return {
    opId: message.success.opId,
    url: message.success.url,
    value: {
      ok: false,
      reason: message.success.reason,
      ...(message.success.detail ? { detail: message.success.detail } : {}),
      ...(message.success.selection
        ? { selection: message.success.selection }
        : {}),
      ...(message.success.selectionTooLarge ? { selectionTooLarge: true } : {}),
    },
  };
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "pdf-upload") return;
  const sender = port.sender;
  if (
    sender?.id !== chrome.runtime.id ||
    sender.tab?.id === undefined ||
    sender.frameId !== 0
  ) {
    port.disconnect();
    return;
  }
  const tabId = sender.tab.id;
  let opId = "";
  let uploadUrl = "";
  let totalBytes = 0;
  let received = 0;
  const chunks: Uint8Array[] = [];

  port.onMessage.addListener((msg: unknown) => {
    if (typeof msg !== "object" || msg === null || !("type" in msg)) return;
    const event = msg as {
      type: string;
      opId?: string;
      url?: string;
      uploadUrl?: string;
      totalBytes?: number;
      data?: string;
    };
    if (event.type === "start") {
      const granted = grantedUploadUrls.get(tabId);
      const active = waiting.get(tabId);
      if (
        !granted ||
        !active ||
        !event.opId ||
        !event.uploadUrl ||
        granted.opId !== event.opId ||
        active.opId !== event.opId ||
        granted.uploadUrl !== event.uploadUrl ||
        address(sender.url ?? "") !== address(granted.url)
      ) {
        port.postMessage({ error: "Upload target wasn't authorized." });
        port.disconnect();
        return;
      }
      opId = granted.opId;
      uploadUrl = granted.uploadUrl;
      totalBytes = typeof event.totalBytes === "number" ? event.totalBytes : 0;
      return;
    }
    if (event.type === "chunk" && typeof event.data === "string") {
      const bytes = decodeBase64(event.data);
      received += bytes.byteLength;
      if (received > 25 * 1024 * 1024) {
        port.postMessage({ error: "Upload exceeded fallback size limit." });
        port.disconnect();
        return;
      }
      chunks.push(bytes);
      return;
    }
    if (event.type === "finish") {
      if (grantedUploadUrls.get(tabId)?.opId === opId)
        grantedUploadUrls.delete(tabId);
      if (
        !uploadUrl ||
        waiting.get(tabId)?.opId !== opId ||
        (totalBytes > 0 && received !== totalBytes)
      ) {
        port.postMessage({ error: "Incomplete PDF upload." });
        return;
      }
      const combined = new Uint8Array(received);
      let offset = 0;
      for (const chunk of chunks) {
        combined.set(chunk, offset);
        offset += chunk.byteLength;
      }
      fetch(uploadUrl, {
        method: "POST",
        headers: { "Content-Type": "application/pdf" },
        body: new Blob([combined], { type: "application/pdf" }),
      })
        .then(async (response) => {
          if (!response.ok) {
            port.postMessage({ error: "Couldn't upload this PDF." });
            return;
          }
          const payload = (await response.json()) as { storageId?: unknown };
          if (typeof payload.storageId === "string") {
            port.postMessage({ storageId: payload.storageId });
          } else {
            port.postMessage({ error: "Unexpected upload response." });
          }
        })
        .catch(() => {
          port.postMessage({ error: "Couldn't upload this PDF." });
        });
    }
  });
});

chrome.runtime.onMessage.addListener((input: unknown, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;
  const decoded = Schema.decodeUnknownResult(
    Schema.Struct({ type: Schema.String }),
  )(input);
  if (Result.isFailure(decoded)) return false;
  const type = decoded.success.type;
  if (sender.url === chrome.runtime.getURL("options.html")) {
    run(input).then(
      (reply) => {
        if (reply.ok && (type === "configure" || type === "disconnect"))
          void clearBadges();
        sendResponse(reply);
      },
      () => sendResponse({ ok: false, message: "The extension failed." }),
    );
    return true;
  }
  if (sender.tab?.id === undefined || sender.frameId !== 0) return false;
  const tabId = sender.tab.id;
  if (type === "pdfGrant") {
    const payload = input as {
      opId?: unknown;
      url?: unknown;
      sha256?: unknown;
      size?: unknown;
    };
    const active = waiting.get(tabId);
    if (
      !active ||
      typeof payload.opId !== "string" ||
      payload.opId !== active.opId ||
      typeof payload.url !== "string" ||
      typeof payload.sha256 !== "string" ||
      typeof payload.size !== "number" ||
      address(sender.url ?? "") !== address(payload.url)
    ) {
      sendResponse({ ok: false, message: "Invalid PDF upload request." });
      return false;
    }
    active.extend(120_000);
    run({
      type: "pdfUploadUrl",
      sha256: payload.sha256,
      size: payload.size,
      binding: active.binding,
    }).then(
      (reply) => {
        if (waiting.get(tabId)?.opId !== active.opId) {
          sendResponse({ ok: false, message: "PDF capture was replaced." });
          return;
        }
        if (reply.ok && reply.uploadUrl) {
          grantedUploadUrls.set(tabId, {
            opId: active.opId,
            url: payload.url as string,
            uploadUrl: reply.uploadUrl,
          });
          sendResponse({ ok: true, uploadUrl: reply.uploadUrl });
        } else {
          sendResponse({ ok: false, message: reply.message });
        }
      },
      () =>
        sendResponse({ ok: false, message: "Couldn't start the PDF upload." }),
    );
    return true;
  }
  const arrival = extractionOf(input);
  if (arrival) {
    const active = waiting.get(tabId);
    if (
      active &&
      active.opId === arrival.opId &&
      address(sender.url ?? "") === address(arrival.url)
    ) {
      active.resolve(arrival);
    }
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
  if (type === "undoHighlight") {
    const payload = input as {
      articleId?: unknown;
      highlightId?: unknown;
      binding?: unknown;
      title?: unknown;
      quote?: unknown;
      readUrl?: unknown;
    };
    if (
      typeof payload.articleId !== "string" ||
      typeof payload.highlightId !== "string" ||
      typeof payload.binding !== "string" ||
      typeof payload.title !== "string" ||
      typeof payload.quote !== "string" ||
      typeof payload.readUrl !== "string"
    )
      return false;
    undoHighlight({
      articleId: payload.articleId,
      highlightId: payload.highlightId,
      binding: payload.binding,
      title: payload.title,
      quote: payload.quote,
      readUrl: payload.readUrl,
    }).then(sendResponse, () =>
      sendResponse({
        kind: "highlighted",
        articleId: payload.articleId as string,
        highlightId: payload.highlightId as string,
        binding: payload.binding as string,
        title: payload.title as string,
        quote: payload.quote as string,
        readUrl: payload.readUrl as string,
        error: "Undo didn't finish. Try again.",
      }),
    );
    return true;
  }
  if (type === "checkPdf") {
    const payload = input as {
      importId?: unknown;
      externalId?: unknown;
      binding?: unknown;
      url?: unknown;
      fileName?: unknown;
    };
    if (
      typeof payload.importId !== "string" ||
      typeof payload.externalId !== "string" ||
      typeof payload.binding !== "string" ||
      typeof payload.url !== "string" ||
      typeof payload.fileName !== "string"
    )
      return false;
    withTabLock(tabId, async () => {
      const reader = await ensureConnected(tabId);
      if (!reader) return;
      await showCard(tabId, {
        kind: "saving",
        title: payload.fileName as string,
        detail: "Checking PDF status…",
      });
      await pollPdfImport(tabId, {
        importId: payload.importId as string,
        externalId: payload.externalId as string,
        binding: payload.binding as string,
        origin: reader.origin,
        url: payload.url as string,
        fileName: payload.fileName as string,
      });
    });
    sendResponse({ ok: true });
    return false;
  }
  if (type === "save") {
    save(tabId, sender.url ?? "");
    sendResponse({ ok: true });
    return false;
  }
  if (type === "highlightSelection") {
    withTabLock(tabId, () => highlightTabSelection(tabId, sender.url ?? ""));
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
chrome.runtime.onStartup.addListener(() => {
  setupContextMenus();
  wake();
});
chrome.runtime.onInstalled.addListener((details) => {
  setupContextMenus();
  wake();
  if (details.reason === "install") void chrome.runtime.openOptionsPage();
});
