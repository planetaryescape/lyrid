import { MAX_NOTE_LENGTH } from "@lyrid/capture/limits";

function edit(port: MessagePort, passage: string) {
  const form = document.querySelector("form")!;
  const field = document.querySelector("textarea")!;
  const cancel = document.querySelector<HTMLButtonElement>("#cancel")!;
  const save = document.querySelector<HTMLButtonElement>("#save")!;
  const feedback = document.querySelector<HTMLElement>("#feedback")!;
  const quote = document.querySelector<HTMLElement>("#quote")!;
  let sending = false;
  let confirming = false;
  let failed = false;
  quote.textContent = passage;
  form.hidden = false;
  field.value = "";
  feedback.textContent = "";
  field.readOnly = false;

  function controls() {
    field.readOnly = sending;
    save.disabled =
      sending || !field.value.trim() || field.value.length > MAX_NOTE_LENGTH;
    cancel.disabled = sending;
    save.textContent = sending ? "Saving…" : failed ? "Try again" : "Save note";
    cancel.textContent = confirming ? "Discard" : "Cancel";
  }
  function close() {
    if (sending) return;
    if (!confirming && field.value.trim()) {
      confirming = true;
      feedback.textContent = "Discard your unsaved note?";
      controls();
      cancel.focus();
      return;
    }
    port.postMessage({ type: "cancel" });
  }
  function input() {
    failed = false;
    confirming = false;
    field.style.height = "auto";
    field.style.height = `${Math.min(194, field.scrollHeight)}px`;
    const remaining = MAX_NOTE_LENGTH - field.value.length;
    feedback.textContent =
      remaining < 0
        ? "Shorten your note by " +
          (-remaining).toLocaleString() +
          " characters."
        : remaining < 120
          ? `${remaining} characters left`
          : "";
    controls();
  }
  field.oninput = input;
  cancel.onclick = close;
  document.onkeydown = (event) => {
    if (event.isComposing || event.repeat) return;
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    } else if (
      event.key === "Enter" &&
      (event.ctrlKey || event.metaKey) &&
      !save.disabled
    ) {
      event.preventDefault();
      form.requestSubmit();
    }
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    if (save.disabled || sending) return;
    sending = true;
    confirming = false;
    feedback.textContent = "";
    controls();
    port.postMessage({ type: "write", note: field.value.trim() });
  };
  port.onmessage = (event) => {
    if (event.data?.type !== "failed" || typeof event.data.message !== "string")
      return;
    sending = false;
    failed = true;
    feedback.textContent = event.data.message;
    controls();
    field.focus();
  };
  const size = () =>
    port.postMessage({
      type: "size",
      height: Math.ceil(form.getBoundingClientRect().height),
    });
  new ResizeObserver(size).observe(form);
  size();
  field.focus({ preventScroll: true });
}

import type { Reading } from "@lyrid/capture/reading";
import {
  type AnchoredItem,
  HELLO,
  type SessionReply,
  type Surface,
  type ToFrame,
  type ToPage,
} from "../src/reading/bridge";

const params = new URLSearchParams(location.hash.slice(1));
const panel = params.get("view") === "panel";
async function receive(event: MessageEvent) {
  const key = params.get("key");
  if (
    event.source !== window.parent ||
    !key ||
    event.data?.type !== HELLO ||
    event.data.key !== key ||
    !event.ports[0]
  )
    return;
  window.removeEventListener("message", receive);
  const port = event.ports[0];
  const send = (message: ToPage) => port.postMessage(message);
  let surface: Surface | undefined;
  let tops: Record<string, number | null> = {};
  let data: Reading | undefined;
  let open: HTMLElement | undefined;
  const place = () => {
    if (!surface) return;
    document.documentElement.className = surface.theme;
    document.body.dataset.layout = surface.layout;
    document.querySelectorAll("aside").forEach((el) => {
      el.remove();
    });
    if (surface.layout === "gutter" && !panel && !open) {
      for (const note of data?.margin.notes ?? []) {
        const top = tops[`margin:${note.id}`];
        if (top === null || top === undefined) continue;
        const aside = document.createElement("aside");
        const heading = document.createElement("strong");
        heading.textContent = "Strong point";
        aside.append(heading, note.content);
        aside.style.top = `${top}px`;
        document.body.append(aside);
      }
    }
    const rects = Array.from(
      document.querySelectorAll("aside,section,form:not([hidden])"),
      (el) => el.getBoundingClientRect().toJSON(),
    );
    send({ type: "cards", rects, openTop: open?.offsetTop ?? null });
  };
  const session: SessionReply = await chrome.runtime.sendMessage({
    type: "readingSession",
    key,
  });
  if (!session.ok) {
    document.body.textContent = session.message;
    send({ type: "ready" });
    return;
  }
  const { origin, articleId, token } = session.session;
  const api = async (route: string, body?: unknown) =>
    fetch(`${origin}/api/v1/articles/${articleId}/${route}`, {
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      method: body ? "POST" : "GET",
      body: body ? JSON.stringify(body) : undefined,
    });
  const refresh = async () => {
    const response = await api("reading");
    if (response.status === 403) {
      document.body.textContent = "needs_access";
      return;
    }
    data = (await response.json()) as Reading;
    const items: AnchoredItem[] = [];
    for (const mark of data.marks)
      items.push({
        id: `mark:${mark.id}`,
        anchor: mark.anchor,
        look: { kind: "mark", mark: mark.kind, color: mark.color },
      });
    for (const margin of data.margin.notes)
      items.push({
        id: `margin:${margin.id}`,
        anchor: margin.anchor,
        look: { kind: "margin", family: "support" },
      });
    for (const note of data.notes)
      if (note.anchor)
        items.push({
          id: `note:${note.id}`,
          anchor: note.anchor,
          look: { kind: "note" },
        });
    send({ type: "anchors", items });
    document.body.dataset.loaded = "yes";
    if (panel && open?.firstChild)
      open.firstChild.textContent = data.summary.thesis;
  };
  const close = () => {
    document.querySelector("form")!.hidden = true;
    document.querySelector("section")?.remove();
    open = undefined;
    place();
    send({ type: "close" });
  };
  port.onmessage = async ({ data: message }: MessageEvent<ToFrame>) => {
    if (message.type === "surface") surface = message.surface;
    if (message.type === "placed") tops = message.tops;
    if (message.type === "refresh") await refresh();
    if (
      message.type === "start" ||
      message.type === "open" ||
      message.type === "showTab"
    ) {
      document.querySelector("form")!.hidden = true;
      document.querySelector("section")?.remove();
      if (message.type === "start" && message.action === "note") {
        const editor = new MessageChannel();
        const clientKey = crypto.randomUUID();
        open = document.querySelector("form")!;
        editor.port1.onmessage = async ({ data: event }) => {
          if (event.type === "cancel") return close();
          if (event.type === "size") return place();
          const response = await api("notes", {
            ...message.live.passage,
            note: event.note,
            clientKey,
            highlightId: message.live.markId,
          });
          if (!response.ok)
            return editor.port1.postMessage({
              type: "failed",
              message: "Try again",
            });
          await refresh();
          close();
          document.body.dataset.saved = "yes";
        };
        edit(editor.port2, message.live.passage.text);
      } else {
        open = document.createElement("section");
        open.textContent =
          message.type === "start"
            ? `${message.action} ${message.live.passage.text}`
            : message.type === "showTab"
              ? (data?.summary.thesis ?? "Summary")
              : (data?.margin.notes.find((n) => `margin:${n.id}` === message.id)
                  ?.content ?? "Note");
        if (panel) {
          const button = document.createElement("button");
          button.setAttribute("aria-label", "Close");
          button.textContent = "Close";
          button.onclick = () => send({ type: "close" });
          open.append(button);
        }
        document.body.append(open);
      }
      open.style.position = "absolute";
      open.style.left = "4px";
      open.style.right = "4px";
      open.style.top = `${
        message.type === "start" && surface?.layout === "gutter"
          ? message.live.top
          : 4
      }px`;
    }
    place();
  };
  send({ type: "ready" });
  await refresh();
}
window.addEventListener("message", receive);
