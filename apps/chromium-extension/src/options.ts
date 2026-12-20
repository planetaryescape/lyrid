import { readerAddress } from "@marginalia/capture/origin";
import type { Reply, View } from "./protocol";
import { readerPermission } from "./reader-permission";

const DEFAULT_READER = "https://reader.bhekani.com";

type Item = View["items"][number];

type TokenResult =
  | { kind: "token"; token: string }
  | { kind: "signed-out" }
  | { kind: "failed"; message: string };

function required<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error("Missing options element");
  return node as T;
}

const setup = required<HTMLElement>("setup");
const connected = required<HTMLElement>("connected");
const form = required<HTMLFormElement>("connect-form");
const originInput = required<HTMLInputElement>("origin");
const connectButton = required<HTMLButtonElement>("connect");
const message = required<HTMLElement>("message");
const connectedMessage = required<HTMLElement>("message-connected");
const reader = required<HTMLElement>("reader");
const items = required<HTMLUListElement>("items");
const empty = required<HTMLElement>("empty");
const disconnect = required<HTMLButtonElement>("disconnect");
const waiting = required<HTMLUListElement>("waiting");
const library = required<HTMLAnchorElement>("library");
const reconnect = required<HTMLButtonElement>("reconnect");
const clear = required<HTMLButtonElement>("clear");
const confirmation = document.querySelector("dialog");
const privacy = required<HTMLAnchorElement>("privacy");

const change = required<HTMLButtonElement>("change");
const back = required<HTMLButtonElement>("back");
const intro = required<HTMLElement>("intro");
const introduction = intro.textContent;
let signInTab: number | undefined;
let activeOrigin = "";
let connecting: string | null = null;

async function release(origin: string | null) {
  if (!origin || origin === activeOrigin) return;
  const current = await send({ type: "status" });
  if (!current.ok || current.view?.origin === origin || connecting === origin)
    return;
  await chrome.permissions
    .remove({ origins: [readerPermission(origin)] })
    .catch(() => {});
}

function chooseServer(switching: boolean) {
  const show = !activeOrigin || switching;
  setup.hidden = !show;
  required("disclosure").hidden = !show;
  connected.hidden = show;
  library.hidden = show;
  back.hidden = !switching;
  required("welcome").hidden = switching;
  required("switch-title").hidden = !switching;
  intro.textContent = switching
    ? "Your library stays on your current server. Finish any pending saves first. They can’t move to another connection."
    : introduction;
  if (switching)
    originInput.value = activeOrigin === DEFAULT_READER ? "" : DEFAULT_READER;
  else if (activeOrigin) originInput.value = activeOrigin;
  updateReaderPolicy();
}

change.addEventListener("click", () => {
  stopPoll();
  say(message, "");
  chooseServer(true);
  originInput.select();
});
back.addEventListener("click", () => {
  stopPoll();
  say(message, "");
  chooseServer(false);
  change.focus();
});

function updateReaderPolicy() {
  const origin = readerAddress(originInput.value);
  privacy.hidden = !origin;
  if (origin) privacy.href = `${origin}/privacy`;
  else privacy.removeAttribute("href");
}

originInput.value = DEFAULT_READER;
originInput.addEventListener("input", () => {
  stopPoll();
  updateReaderPolicy();
  say(message, "");
});
updateReaderPolicy();

let polling: number | undefined;
let attempt = 0;

async function send(input: unknown): Promise<Reply> {
  try {
    const reply: unknown = await chrome.runtime.sendMessage(input);
    if (typeof reply === "object" && reply !== null && "ok" in reply)
      return reply as Reply;
    return { ok: false, message: "The extension didn't answer." };
  } catch {
    return { ok: false, message: "The extension is unavailable." };
  }
}

function say(target: HTMLElement, text: string) {
  target.textContent = text;
}

function stopPoll(keep?: string | null) {
  attempt += 1;
  if (connecting !== keep) void release(connecting);
  connecting = null;
  if (polling !== undefined) clearTimeout(polling);
  polling = undefined;
}

async function token(origin: string): Promise<TokenResult> {
  try {
    const response = await fetch(`${origin}/api/reader/extension-token`, {
      method: "POST",
      signal: AbortSignal.timeout(20_000),
      redirect: "error",
      headers: { "x-marginalia-extension": "connect" },
      credentials: "include",
    });
    if (response.status === 401) return { kind: "signed-out" };
    if (response.status === 404 || response.status === 405) {
      return {
        kind: "failed",
        message: `Check the address. If ${origin} is your Marginalia reader, update its web app to support extension sign-in.`,
      };
    }
    if (!response.ok) {
      const failed: unknown = await response.json().catch(() => null);
      return {
        kind: "failed",
        message:
          typeof failed === "object" &&
          failed !== null &&
          "error" in failed &&
          typeof failed.error === "string"
            ? failed.error
            : "Couldn't reach your reader. Check the address and try again.",
      };
    }
    const body: unknown = await response.json();
    if (
      typeof body === "object" &&
      body !== null &&
      "token" in body &&
      typeof body.token === "string" &&
      /^mrg_[A-Za-z0-9_-]+$/.test(body.token)
    )
      return { kind: "token", token: body.token };
    return { kind: "failed", message: "The reader sent an unexpected reply." };
  } catch {
    return {
      kind: "failed",
      message: "Couldn't reach your reader. Check the address and try again.",
    };
  }
}

async function confirmChange(title: string, effect: string, label: string) {
  if (!confirmation || confirmation.open) return false;
  required("decision").textContent = title;
  required("effect").textContent = effect;
  required("accept").textContent = label;
  confirmation.returnValue = "";
  return new Promise<boolean>((resolve) => {
    confirmation.addEventListener(
      "close",
      () => resolve(confirmation.returnValue === "yes"),
      { once: true },
    );
    confirmation.showModal();
  });
}

function control(label: string, title: string, perform: () => Promise<void>) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "quiet";
  button.textContent = label;
  button.setAttribute("aria-label", `${label} — ${title}`);
  button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      await perform();
    } finally {
      button.disabled = false;
    }
  });
  return button;
}

function rowFor(item: Item) {
  const row = document.createElement("li");
  const copy = document.createElement("div");
  const title = document.createElement("strong");
  title.dir = "auto";
  title.textContent = item.title;
  copy.append(title);
  const controls = document.createElement("div");
  controls.className = "controls";
  if (item.readUrl) {
    const link = document.createElement("a");
    link.textContent = "Open";
    link.href = item.readUrl;
    link.referrerPolicy = "no-referrer";
    link.setAttribute("aria-label", `Open ${item.title}`);
    controls.append(link);
  } else {
    const status = document.createElement("p");
    status.textContent = item.status;
    copy.append(status);
  }
  if (item.canRetry)
    controls.append(
      control("Try again", item.title, async () => {
        say(connectedMessage, "Trying again…");
        const request = await send({ type: "retry", id: item.id });
        if (!request.ok) {
          say(connectedMessage, request.message);
          return;
        }
        const delivered = await send({ type: "pump", id: item.id });
        const result = delivered.view?.items.find(
          (value) => value.id === item.id,
        );
        say(connectedMessage, result?.status ?? delivered.message);
        await refresh();
      }),
    );
  const pending = item.kind === "pending";
  const action = pending ? "Cancel send" : "Clear";
  controls.append(
    control(action, item.title, async () => {
      if (
        pending &&
        !(await confirmChange(
          "Cancel this save?",
          `This removes “${item.title}” from this browser. Any copy already in your library stays there.`,
          action,
        ))
      )
        return;
      const reply = await send({
        type: pending ? "cancelSend" : "remove",
        id: item.id,
      });
      say(
        connectedMessage,
        reply.ok && !pending
          ? "Receipt cleared. Your library is unchanged."
          : reply.message,
      );
      await refresh();
    }),
  );
  row.append(copy, controls);
  return row;
}

let snapshot = "";
let loaded = 0;
function render(view: View) {
  const origin = view.origin;
  const next = JSON.stringify(view);
  if (snapshot === next) return;
  snapshot = next;
  const sameServer = origin === activeOrigin;
  activeOrigin = origin;
  if (back.hidden || !sameServer) chooseServer(false);
  library.removeAttribute("href");
  items.replaceChildren();
  waiting.replaceChildren();
  if (!origin) return;
  library.href = origin;
  reader.textContent = new URL(origin).host;
  required("state").textContent = view.authBlocked
    ? "Reconnect to"
    : "Connected to";
  reconnect.hidden = !view.authBlocked;
  const ids: string[] = [];
  for (const item of [...view.items].reverse()) {
    if (item.kind === "saved") {
      ids.push(item.id);
      items.append(rowFor(item));
    } else waiting.append(rowFor(item));
  }
  clear.onclick = async () => {
    if (
      !(await confirmChange(
        "Clear saved receipts?",
        "This frees space in this browser. Your library and any pending saves stay intact.",
        "Clear receipts",
      ))
    )
      return;
    const reply = await send({ type: "clearReceipts", ids });
    say(connectedMessage, reply.message);
    await refresh();
  };
  empty.hidden = view.items.length > 0;
  required("pending").hidden = !waiting.childElementCount;
  required("history").hidden = !items.childElementCount;
  required("capacity").textContent =
    view.items.length >= 20
      ? "All 20 spaces are in use. Clear receipts or cancel a pending save to make room."
      : "";
}

async function refresh() {
  const reading = ++loaded;
  const reply = await send({ type: "status" });
  if (reading !== loaded) return;
  if (!reply.ok || !reply.view) {
    say(message, reply.message || "Couldn’t read this browser’s saves.");
    return;
  }
  render(reply.view);
}

async function configure(origin: string, value: string) {
  const previous = activeOrigin;
  const reply = await send({ type: "configure", origin, token: value });
  if (!reply.ok) {
    say(message, reply.message);
    return;
  }
  say(message, "");
  say(connectedMessage, "");
  if (reply.view) render(reply.view);
  else await refresh();
  if (activeOrigin === origin) {
    chooseServer(false);
    await release(previous);
  }
}

function pollFor(origin: string) {
  stopPoll();
  const mine = attempt;
  let tries = 0;
  const tick = async () => {
    if (mine !== attempt) return;
    tries += 1;
    const result = await token(origin);
    if (mine !== attempt) return;
    if (result.kind === "token") {
      attempt += 1;
      polling = undefined;
      connecting = null;
      await configure(origin, result.token);
      if (origin !== activeOrigin) await release(origin);
      return;
    }
    if (result.kind === "failed") {
      say(message, result.message);
      stopPoll();
      return;
    }
    if (tries >= 60) {
      stopPoll();
      say(message, "Still signed out. Press Connect when you're signed in.");
      return;
    }
    polling = window.setTimeout(tick, 2000);
  };
  connecting = origin;
  polling = window.setTimeout(tick, 2000);
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const origin = readerAddress(originInput.value);
  stopPoll(origin);
  if (!origin) {
    say(
      message,
      "Enter the HTTPS address of your reader, without a page path or sign-in details.",
    );
    return;
  }
  if (!back.hidden && origin === activeOrigin) {
    say(message, "You’re already using this server.");
    return;
  }
  originInput.value = origin;
  updateReaderPolicy();
  const mine = attempt;
  connectButton.disabled = true;
  back.disabled = true;
  originInput.disabled = true;
  reconnect.disabled = true;
  say(message, "Connecting…");
  try {
    const granted = await chrome.permissions.request({
      origins: [readerPermission(origin)],
    });
    if (mine !== attempt) return;
    if (!granted) {
      say(message, "Allow access to your reader to connect.");
      return;
    }
    const result = await token(origin);
    if (mine !== attempt) return;
    if (result.kind === "token") {
      await configure(origin, result.token);
      return;
    }
    if (result.kind === "signed-out") {
      const existing = (await chrome.tabs.query({ currentWindow: true })).find(
        (tab) =>
          tab.url === `${origin}/` ||
          (tab.id === signInTab && tab.url?.startsWith(`${origin}/`)),
      );
      if (existing?.id !== undefined) {
        await chrome.tabs.update(existing.id, { active: true });
      } else {
        signInTab = (await chrome.tabs.create({ url: `${origin}/` })).id;
      }
      say(
        message,
        "Finish signing in on your reader. This browser will connect automatically.",
      );
      pollFor(origin);
      return;
    }
    say(message, result.message);
  } catch {
    say(
      message,
      "Couldn’t connect. Check access to your reader and try again.",
    );
  } finally {
    if (connecting !== origin && origin !== activeOrigin) await release(origin);
    connectButton.disabled = false;
    back.disabled = false;
    originInput.disabled = false;
    reconnect.disabled = false;
  }
});

reconnect.addEventListener("click", () => form.requestSubmit());

disconnect.addEventListener("click", async () => {
  if (
    !(await confirmChange(
      "Disconnect this browser?",
      "This removes the access token. Pending saves stay in this browser and can’t be sent with a different token.",
      "Disconnect",
    ))
  )
    return;
  stopPoll();
  const origin = activeOrigin;
  const reply = await send({ type: "disconnect" });
  if (!reply.ok) {
    say(connectedMessage, reply.message);
    return;
  }
  say(message, "Browser disconnected.");
  if (reply.view) render(reply.view);
  else await refresh();
  await release(origin);
});

chrome.commands.getAll().then(
  (commands) => {
    for (const [name, id] of [
      ["_execute_action", "shortcut"],
      ["highlight-selection", "highlight"],
    ] as const) {
      const key = commands.find((command) => command.name === name)?.shortcut;
      if (!key) continue;
      const keys = key.includes("+") ? key.split("+") : Array.from(key);
      const box = required(id);
      box.setAttribute("aria-label", key);
      box.replaceChildren(
        ...keys.map((key) => {
          const cap = document.createElement("kbd");
          cap.textContent = key;
          return cap;
        }),
      );
    }
  },
  () => {},
);

chrome.storage.onChanged.addListener((_changes, area) => {
  if (area === "local") void refresh();
});

void refresh();
