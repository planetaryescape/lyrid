import { address } from "./address";

export { address } from "./address";

import { httpUrlSchema, safeReadUrl } from "@lyrid/capture/contract";
import { Schema } from "effect";
import {
  type PageCommand,
  type PageMessage,
  type Reply,
  type SavedDocument,
  savedDocumentSchema,
} from "./protocol";

const sessionPrefix = "marginalia-page-";
const slot = (id: number) => sessionPrefix + id;

export async function session(
  tabId: number,
): Promise<SavedDocument | undefined> {
  const value = (await chrome.storage.session.get(slot(tabId)))[slot(tabId)];
  if (Schema.is(savedDocumentSchema)(value)) return value;
}

const deliveries = new Map<number, Promise<void>>();
export function sendToPage(tabId: number, message: PageMessage) {
  const earlier = deliveries.get(tabId) ?? Promise.resolve();
  const delivery = earlier
    .catch(() => {})
    .then(() => deliver(tabId, message))
    .finally(() => {
      if (deliveries.get(tabId) === delivery) deliveries.delete(tabId);
    });
  deliveries.set(tabId, delivery);
  return delivery;
}

async function deliver(tabId: number, message: PageMessage) {
  try {
    await chrome.tabs.sendMessage(tabId, message, { frameId: 0 });
  } catch {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["card.js"],
    });
    await chrome.tabs.sendMessage(tabId, message, { frameId: 0 });
  }
}

export async function forgetPage(tabId: number) {
  await chrome.storage.session.remove(slot(tabId));
  const keys = Object.keys(await chrome.storage.session.get(null)).filter(
    (key) => key.startsWith(`reading-access-${tabId}-`),
  );
  if (keys.length) await chrome.storage.session.remove(keys);
}

export async function forgetAllPages() {
  const data = await chrome.storage.session.get(null);
  const keys = Object.keys(data).filter(
    (key) => key.startsWith(sessionPrefix) || key.startsWith("reading-access-"),
  );
  if (keys.length) await chrome.storage.session.remove(keys);
}

export async function activatePage(
  tabId: number,
  url: string,
  readUrl: string,
  binding: string,
  restore = true,
  title = "",
) {
  const articleId = new URL(readUrl).pathname.split("/").pop();
  if (
    !articleId ||
    !binding ||
    !Schema.is(httpUrlSchema)(url) ||
    new URL(url).origin === new URL(readUrl).origin ||
    !safeReadUrl({ readUrl, articleId }, new URL(readUrl).origin) ||
    address((await chrome.tabs.get(tabId)).url ?? "") !== address(url)
  )
    return;
  const page: SavedDocument = {
    title,
    articleId,
    url: address(url),
    readUrl,
    binding,
  };
  await chrome.storage.session.set({ [slot(tabId)]: page });
  await sendToPage(tabId, { type: "annotate", page, restore });
}

export async function resumePage(
  tabId: number,
  url: string,
  complete: boolean,
) {
  const page = await session(tabId);
  if (!page) return;
  if (!url || address(url) !== page.url) {
    await forgetPage(tabId);
    return;
  }
  if (complete)
    await sendToPage(tabId, { type: "annotate", page, restore: true });
}

export async function pageCommand(
  tabId: number,
  senderUrl: string,
  command: PageCommand,
  run: (input: PageCommand) => Promise<Reply>,
) {
  const page = await session(tabId);
  if (
    !page ||
    page.url !== address(senderUrl) ||
    page.articleId !== command.articleId ||
    page.binding !== command.binding ||
    page.url !== address((await chrome.tabs.get(tabId)).url ?? "")
  ) {
    return {
      ok: false,
      reason: "inactive",
      message: "Click Lyrid to work on this page again.",
    };
  }
  const result = await run(command);
  const { ok, message, reason, highlight, marks, undo } = result;
  return { ok, message, reason, highlight, marks, undo };
}

export async function rebindPages(previous: string, binding: string) {
  const data = await chrome.storage.session.get(null);
  const updates: Record<string, SavedDocument> = {};
  for (const [key, page] of Object.entries(data)) {
    if (
      key.startsWith(sessionPrefix) &&
      Schema.is(savedDocumentSchema)(page) &&
      page.binding === previous
    ) {
      updates[key] = { ...page, binding };
    }
  }
  await chrome.storage.session.set(updates);
  await Promise.all(
    Object.entries(updates).map(([key, page]) =>
      chrome.tabs
        .sendMessage(
          Number(key.slice(sessionPrefix.length)),
          { type: "rebind", page } satisfies PageMessage,
          { frameId: 0 },
        )
        .catch(() => {}),
    ),
  );
}

const removals = new Map<string, () => void>();
export async function handleMark(
  tabId: number,
  command: PageCommand,
  run: (input: PageCommand) => Promise<Reply>,
): Promise<Reply> {
  if (command.type !== "removeMark" && command.type !== "cancelRemoval")
    return run(command);
  const key = [
    tabId,
    command.articleId,
    command.highlightId,
    command.binding,
    command.key,
  ].join("/");
  if (command.type === "cancelRemoval") {
    const cancel = removals.get(key);
    cancel?.();
    return { ok: !!cancel, message: "" };
  }
  if (removals.has(key))
    return { ok: false, message: "This mark is already waiting for removal." };
  const cancelled = await new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), 6000);
    removals.set(key, () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
  removals.delete(key);
  if (cancelled) return { ok: true, reason: "cancelled", message: "" };
  return run(command);
}
