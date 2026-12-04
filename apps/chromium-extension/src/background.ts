import { extractedSchema, httpUrlSchema } from "@marginalia/capture/contract";
import { z } from "zod";
import { Controller } from "./controller";

const controller = new Controller({
  read: async () => (await chrome.storage.local.get("outbox")).outbox,
  write: async (state) => chrome.storage.local.set({ outbox: state }),
  hasPermission: (origin) =>
    chrome.permissions.contains({ origins: [`${origin}/*`] }),
  transport: fetch,
  now: Date.now,
  id: () => crypto.randomUUID(),
  fingerprint: async (value) => {
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(value),
    );
    return Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
  },
});

const storageReady = chrome.storage.local.setAccessLevel({
  accessLevel: "TRUSTED_CONTEXTS",
});
const extractionMessage = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("extracted"), page: extractedSchema }),
  z.strictObject({ type: z.literal("extractionFailed") }),
]);
const captures = new Map<
  number,
  {
    url: string;
    binding: string;
    resolve: (value: unknown) => void;
  }
>();

async function capture() {
  await storageReady;
  const status = await controller.execute({ type: "status" });
  if (!status.ok || !status.view?.binding) {
    return { ok: false, message: "Configure the reader and token first." };
  }
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const url = httpUrlSchema.safeParse(tab?.url);
  if (!tab?.id || !url.success) {
    return {
      ok: false,
      message:
        "Open an HTTP(S) article first. Browser-internal pages cannot be captured.",
    };
  }
  const tabId = tab.id;
  if (captures.has(tabId))
    return { ok: false, message: "This tab is already being extracted." };
  const binding = status.view.binding;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const extracted = new Promise<unknown>((resolve) => {
    captures.set(tabId, { url: url.data, binding, resolve });
    timeout = setTimeout(() => resolve({ type: "extractionFailed" }), 15_000);
  });
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["extract.js"],
    });
    const result = extractionMessage.safeParse(await extracted);
    if (!result.success || result.data.type !== "extracted") {
      return {
        ok: false,
        message:
          "Could not extract readable article text. Nothing was queued. Try the article page rather than a feed, PDF or restricted page.",
      };
    }
    const queued = await controller.execute({
      type: "enqueue",
      page: result.data.page,
      binding,
    });
    return queued;
  } catch {
    return {
      ok: false,
      message: "This page could not be accessed. Nothing was queued.",
    };
  } finally {
    clearTimeout(timeout);
    captures.delete(tabId);
  }
}

chrome.runtime.onMessage.addListener((input: unknown, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;
  if (sender.tab && sender.url !== chrome.runtime.getURL("popup.html")) {
    const pending =
      sender.tab.id === undefined ? undefined : captures.get(sender.tab.id);
    const message = extractionMessage.safeParse(input);
    if (
      pending &&
      sender.frameId === 0 &&
      sender.url === pending.url &&
      message.success &&
      (message.data.type === "extractionFailed" ||
        message.data.page.url === pending.url)
    ) {
      pending.resolve(message.data);
      sendResponse({ ok: true });
    }
    return false;
  }
  if (sender.url !== chrome.runtime.getURL("popup.html")) return false;
  const action = z.object({ type: z.string() }).safeParse(input);
  if (!action.success) return false;
  const work =
    action.data.type === "capture"
      ? capture()
      : storageReady.then(() => controller.execute(input));
  work.then(sendResponse, () =>
    sendResponse({
      ok: false,
      message: "Extension operation failed. Reopen to check the local outbox.",
    }),
  );
  return true;
});

async function recover() {
  await storageReady;
  await chrome.alarms.create("outbox", { periodInMinutes: 1 });
  await controller.execute({ type: "pump" });
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "outbox") recover().catch(() => {});
});
chrome.runtime.onStartup.addListener(() => {
  recover().catch(() => {});
});
chrome.runtime.onInstalled.addListener(() => {
  recover().catch(() => {});
});
