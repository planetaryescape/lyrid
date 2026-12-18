import { parseReaderOrigin } from "@marginalia/capture/origin";

const DEFAULT_READER = "https://reader.bhekani.com";

interface Item {
  id: string;
  title: string;
  status: string;
  readUrl: string | null;
  canRetry: boolean;
}

interface View {
  origin: string;
  binding: string;
  authBlocked: boolean;
  items: Item[];
}

interface Reply {
  ok: boolean;
  message: string;
  view?: View;
}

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
const shortcut = required<HTMLElement>("shortcut");
const privacy = required<HTMLAnchorElement>("privacy");

const readerPolicy = required<HTMLElement>("reader-policy");

function updateReaderPolicy() {
  const origin = parseReaderOrigin(originInput.value.trim());
  readerPolicy.hidden = !origin;
  if (origin) privacy.href = `${origin}/privacy`;
  else privacy.removeAttribute("href");
}

originInput.value = DEFAULT_READER;
originInput.addEventListener("input", updateReaderPolicy);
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

function stopPoll() {
  attempt += 1;
  if (polling !== undefined) clearTimeout(polling);
  polling = undefined;
}

async function token(origin: string): Promise<TokenResult> {
  try {
    const response = await fetch(`${origin}/api/reader/extension-token`, {
      method: "POST",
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

function render(view: View | undefined) {
  const origin = view?.origin ?? "";
  setup.hidden = Boolean(origin);
  connected.hidden = !origin;
  if (origin) originInput.value = origin;
  updateReaderPolicy();
  if (!origin) return;
  reader.textContent = origin;
  const waiting = view?.items ?? [];
  items.replaceChildren();
  empty.hidden = waiting.length > 0;
  for (const item of waiting) {
    const row = document.createElement("li");
    const copy = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = item.title;
    const status = document.createElement("p");
    status.textContent = item.status;
    copy.append(title, status);
    row.append(copy);
    if (item.canRetry) {
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "quiet";
      retry.textContent = "Try again";
      retry.addEventListener("click", async () => {
        retry.disabled = true;
        await send({ type: "retry", id: item.id });
        await send({ type: "pump", id: item.id });
        await refresh();
      });
      row.append(retry);
    }
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "quiet";
    remove.textContent = "Remove";
    remove.addEventListener("click", async () => {
      remove.disabled = true;
      await send({ type: "remove", id: item.id });
      await refresh();
    });
    row.append(remove);
    items.append(row);
  }
}

async function refresh() {
  const reply = await send({ type: "status" });
  render(reply.view);
}

async function configure(origin: string, value: string) {
  const reply = await send({ type: "configure", origin, token: value });
  if (!reply.ok) {
    say(message, reply.message);
    return;
  }
  say(message, "");
  say(connectedMessage, "");
  render(reply.view);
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
      await configure(origin, result.token);
      return;
    }
    if (result.kind === "failed") {
      say(message, result.message);
      return;
    }
    if (tries >= 60) {
      say(message, "Still signed out. Press Connect when you're signed in.");
      return;
    }
    polling = setTimeout(tick, 2000) as unknown as number;
  };
  polling = setTimeout(tick, 2000) as unknown as number;
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  stopPoll();
  const origin = parseReaderOrigin(originInput.value.trim());
  if (!origin) {
    say(
      message,
      "Enter your reader's address, like https://reader.bhekani.com.",
    );
    return;
  }
  connectButton.disabled = true;
  say(message, "Connecting…");
  try {
    const granted = await chrome.permissions.request({
      origins: [`${origin}/*`],
    });
    if (!granted) {
      say(message, "Allow access to your reader to connect.");
      return;
    }
    const result = await token(origin);
    if (result.kind === "token") {
      await configure(origin, result.token);
      return;
    }
    if (result.kind === "signed-out") {
      await chrome.tabs.create({ url: `${origin}/` });
      say(
        message,
        "Sign in in the tab that opened. This page will connect when you're done.",
      );
      pollFor(origin);
      return;
    }
    say(message, result.message);
  } finally {
    connectButton.disabled = false;
  }
});

disconnect.addEventListener("click", async () => {
  stopPoll();
  const origin = reader.textContent ?? "";
  const reply = await send({ type: "disconnect" });
  if (!reply.ok) {
    say(connectedMessage, reply.message);
    return;
  }
  if (origin)
    await chrome.permissions
      .remove({ origins: [`${origin}/*`] })
      .catch(() => {});
  render(reply.view);
});

chrome.commands.getAll().then(
  (commands) => {
    const action = commands.find(
      (command) => command.name === "_execute_action",
    );
    if (action?.shortcut) shortcut.textContent = action.shortcut;
  },
  () => {},
);

chrome.storage.onChanged.addListener((_changes, area) => {
  if (area === "local") void refresh();
});

void refresh();
