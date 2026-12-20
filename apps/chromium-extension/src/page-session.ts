import { httpUrlSchema, safeReadUrl } from "@marginalia/capture/contract";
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

export function address(value: string): string {
  try {
    const url = new URL(value);
    url.hash = "";
    return url.href;
  } catch {
    return value;
  }
}

async function session(tabId: number): Promise<SavedDocument | undefined> {
  const value = (await chrome.storage.session.get(slot(tabId)))[slot(tabId)];
  if (Schema.is(savedDocumentSchema)(value)) return value;
}

export async function sendToPage(tabId: number, message: PageMessage) {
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

export function forgetPage(tabId: number) {
  return chrome.storage.session.remove(slot(tabId));
}

export async function forgetAllPages() {
  const data = await chrome.storage.session.get(null);
  const keys = Object.keys(data).filter((key) => key.startsWith(sessionPrefix));
  if (keys.length) await chrome.storage.session.remove(keys);
}

export async function activatePage(
  tabId: number,
  url: string,
  readUrl: string,
  binding: string,
  restore = true,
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
      message: "Click Marginalia to work on this page again.",
    };
  }
  const result = await run(command);
  const { ok, message, reason, highlight, marks, undo } = result;
  return { ok, message, reason, highlight, marks, undo };
}
