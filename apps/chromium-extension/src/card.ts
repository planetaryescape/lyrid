import type { CardState } from "./protocol";

const HOST_ID = "marginalia-capture-card";

let host: HTMLElement | null = null;
let body: HTMLElement | null = null;
let dismiss: number | undefined;
let generation = 0;

const css = `
:host { all: initial; }
* { box-sizing: border-box; }
.card {
  font-family: "DM Sans", ui-sans-serif, -apple-system, system-ui, sans-serif;
  background: #faf8f5;
  color: #201d1b;
  border: 1px solid rgba(32, 29, 27, .16);
  border-radius: 14px;
  box-shadow: 0 1px 0 rgba(32, 29, 27, .04), 0 16px 44px rgba(32, 29, 27, .2);
  padding: 14px 16px 12px;
  animation: rise 170ms cubic-bezier(.2, .8, .2, 1);
}
@media (prefers-color-scheme: dark) {
  .card { background: #201d1b; color: #f3f1ef; border-color: rgba(243, 241, 239, .16); box-shadow: 0 16px 44px rgba(0, 0, 0, .55); }
}
.head { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding-bottom: 9px; margin-bottom: 2px; border-bottom: 1px solid rgba(32, 29, 27, .1); }
@media (prefers-color-scheme: dark) { .head { border-bottom-color: rgba(243, 241, 239, .12); } }
.wordmark { font-family: "Newsreader", Georgia, serif; font-size: 12.5px; letter-spacing: .02em; opacity: .62; }
.close { width: 24px; height: 24px; padding: 0; border: 0; border-radius: 6px; background: none; color: inherit; opacity: .55; cursor: pointer; display: grid; place-items: center; }
.close:hover { opacity: .9; }
.close svg { width: 13px; height: 13px; }
.kicker { margin: 12px 0 5px; font-size: 10.5px; font-weight: 500; letter-spacing: .1em; text-transform: uppercase; color: #5e5751; }
@media (prefers-color-scheme: dark) { .kicker, .detail, .meta, .quiet { color: #bdb3aa; } }
.title { margin: 0 0 10px; font-family: "Newsreader", Georgia, serif; font-weight: 400; font-size: 19px; line-height: 1.3; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.quote { margin: 0 0 11px; padding-left: 10px; border-left: 2px solid rgba(32, 29, 27, .26); font-family: "Newsreader", Georgia, serif; font-style: italic; font-size: 14px; line-height: 1.45; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
@media (prefers-color-scheme: dark) { .quote { border-left-color: rgba(243, 241, 239, .3); } }
.detail { margin: 0 0 11px; font-size: 12.5px; line-height: 1.5; color: #5e5751; }
.meta { margin: 0 0 10px; font-size: 12px; color: #5e5751; }
.actions { display: flex; align-items: center; gap: 12px; margin-top: 2px; }
.open { border: 0; border-radius: 8px; background: #201d1b; color: #faf8f5; font: inherit; font-size: 13px; font-weight: 500; padding: 8px 16px; cursor: pointer; }
.quiet { border: 0; background: none; font: inherit; font-size: 12.5px; color: #5e5751; padding: 8px 2px; cursor: pointer; text-decoration: underline; text-decoration-color: rgba(32, 29, 27, .28); text-underline-offset: 3px; }
@media (prefers-color-scheme: dark) {
  .open { background: #f3f1ef; color: #201d1b; }
  .quiet { text-decoration-color: rgba(243, 241, 239, .3); }
}
button:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
button[disabled] { opacity: .5; cursor: default; }
@keyframes rise { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
@media (prefers-reduced-motion: reduce) { .card { animation: none; } }
@media print { :host { display: none; } }
`;

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(label: string, className: string, action: () => void) {
  const node = element("button", className, label);
  node.type = "button";
  node.addEventListener("click", (event) => {
    if (!event.isTrusted || node.disabled) return;
    action();
  });
  return node;
}

async function send(input: unknown): Promise<CardState | null> {
  try {
    const reply: unknown = await chrome.runtime.sendMessage(input);
    if (
      typeof reply === "object" &&
      reply !== null &&
      "kind" in reply &&
      typeof reply.kind === "string"
    )
      return reply as CardState;
    return null;
  } catch {
    return null;
  }
}

function close() {
  generation += 1;
  if (dismiss !== undefined) clearTimeout(dismiss);
  host?.remove();
  host = null;
  body = null;
  document.removeEventListener("keydown", onKey, true);
}

function ensure(): HTMLElement {
  if (host && body) return body;
  const existing = document.getElementById(HOST_ID);
  if (existing) existing.remove();
  host = document.createElement("div");
  host.id = HOST_ID;
  host.style.cssText =
    "all: initial !important; position: fixed !important; z-index: 2147483647 !important; right: 20px !important; bottom: 20px !important; width: 344px !important; max-width: calc(100vw - 32px) !important; display: block !important;";
  const shadow = host.attachShadow({ mode: "open" });
  const style = element("style");
  style.textContent = css;
  body = element("div");
  shadow.append(style, body);
  document.documentElement.append(host);
  document.addEventListener("keydown", onKey, true);
  return body;
}

function onKey(event: KeyboardEvent) {
  if (event.key !== "Escape" || !host) return;
  event.stopPropagation();
  close();
}

function actions(...nodes: HTMLElement[]) {
  const row = element("div", "actions");
  row.append(...nodes);
  return row;
}

function open(readUrl: string) {
  return button("Open", "open", () => {
    void send({ type: "open", url: readUrl });
  });
}

function undo(id: string) {
  return button("Undo", "quiet", async () => {
    const at = generation;
    const next = await send({ type: "undo", id });
    if (next && at === generation) render(next);
  });
}

function meta(notes: number, marks: number) {
  const notesLabel = `${notes} ${notes === 1 ? "note" : "notes"}`;
  const marksLabel = `${marks} ${marks === 1 ? "mark" : "marks"}`;
  if (notes === 0 && marks === 0) return "No notes or marks yet.";
  if (marks === 0) return notesLabel;
  if (notes === 0) return marksLabel;
  return `${notesLabel} · ${marksLabel}`;
}

function render(state: CardState) {
  generation += 1;
  const target = ensure();
  if (dismiss !== undefined) {
    clearTimeout(dismiss);
    dismiss = undefined;
  }
  const card = element("div", "card");
  card.setAttribute("role", "status");
  card.setAttribute("aria-live", "polite");

  const head = element("div", "head");
  head.append(element("span", "wordmark", "Marginalia"));
  const closeButton = element("button", "close");
  closeButton.type = "button";
  closeButton.setAttribute("aria-label", "Close");
  closeButton.innerHTML =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';
  closeButton.addEventListener("click", close);
  head.append(closeButton);
  card.append(head);

  if (state.kind === "saving") {
    card.append(
      element("p", "kicker", "Saving"),
      element("h2", "title", state.title || "Reading this page…"),
    );
    if (state.detail) card.append(element("p", "detail", state.detail));
  } else if (state.kind === "saved") {
    const row = state.id
      ? actions(open(state.readUrl), undo(state.id))
      : actions(open(state.readUrl));
    card.append(
      element("p", "kicker", "Saved"),
      element("h2", "title", state.title),
      row,
    );
  } else if (state.kind === "pdfReading") {
    card.append(
      element("p", "kicker", "Still reading"),
      element("h2", "title", state.fileName),
      element("p", "detail", "This PDF is still being read in Marginalia."),
      actions(
        button("Check again", "open", () => {
          void send({
            type: "checkPdf",
            importId: state.importId,
            externalId: state.externalId,
            binding: state.binding,
            url: state.url,
            fileName: state.fileName,
          });
        }),
        button("Open Marginalia", "quiet", () => {
          void send({ type: "open", url: state.readerUrl });
        }),
      ),
    );
  } else if (state.kind === "savedLink") {
    const row = state.id
      ? actions(open(state.readUrl), undo(state.id))
      : actions(open(state.readUrl));
    card.append(
      element("p", "kicker", "Saved link"),
      element("h2", "title", state.title),
      element("p", "detail", state.detail),
      row,
    );
  } else if (state.kind === "highlighted") {
    card.append(
      element("p", "kicker", "Highlighted"),
      element("h2", "title", state.title),
      element("blockquote", "quote", state.quote),
    );
    if (state.error) card.append(element("p", "detail", state.error));
    card.append(
      actions(
        open(state.readUrl),
        button("Undo", "quiet", async () => {
          const at = generation;
          const next = await send({
            type: "undoHighlight",
            articleId: state.articleId,
            highlightId: state.highlightId,
            binding: state.binding,
            title: state.title,
            quote: state.quote,
            readUrl: state.readUrl,
          });
          if (next && at === generation) render(next);
        }),
      ),
    );
  } else if (state.kind === "queued") {
    card.append(
      element("p", "kicker", "Saved for later"),
      element("h2", "title", state.title),
      element("p", "detail", state.detail),
      actions(
        button("Try again", "quiet", async () => {
          const at = generation;
          const next = await send({ type: "retry", id: state.id });
          if (next && at === generation) render(next);
        }),
        undo(state.id),
      ),
    );
  } else if (state.kind === "already") {
    const row = state.hasSelection
      ? actions(
          open(state.readUrl),
          button("Highlight selection", "quiet", () => {
            void send({ type: "highlightSelection" });
          }),
        )
      : actions(open(state.readUrl));
    card.append(
      element("p", "kicker", "In your library"),
      element("h2", "title", state.title),
      element("p", "meta", meta(state.notes, state.marks)),
      row,
    );
  } else if (state.kind === "unsupported") {
    const row = element("div", "actions");
    if (state.readerUrl)
      row.append(
        button("Open Marginalia", "open", () => {
          void send({ type: "open", url: state.readerUrl });
        }),
      );
    row.append(button("Close", "quiet", close));
    card.append(
      element("p", "kicker", "Not saved"),
      element("h2", "title", state.title),
      element("p", "detail", state.detail),
      row,
    );
  } else if (state.kind === "removed") {
    card.append(
      element("p", "kicker", "Removed"),
      element("p", "detail", state.message),
    );
    dismiss = setTimeout(close, 5000) as unknown as number;
  } else {
    card.append(
      element("p", "kicker", "Not saved"),
      element("p", "detail", state.message),
      actions(
        button("Try again", "open", () => {
          void send({ type: "save" });
        }),
        state.readerUrl
          ? button("Open Marginalia", "quiet", () => {
              void send({ type: "open", url: state.readerUrl });
            })
          : button("Close", "quiet", close),
      ),
    );
  }

  target.replaceChildren(card);
}

chrome.runtime.onMessage.addListener((message: unknown, sender) => {
  if (sender.id !== chrome.runtime.id) return false;
  if (
    typeof message === "object" &&
    message !== null &&
    "type" in message &&
    message.type === "card" &&
    "state" in message
  ) {
    render(message.state as CardState);
  }
  return false;
});
