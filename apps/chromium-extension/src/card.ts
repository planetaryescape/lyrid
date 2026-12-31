import { address as pageAddress } from "./address";
import {
  pageChanged,
  rememberSelection,
  showHighlight,
} from "./page-highlights";
import { css, element, icon, loadFonts, type paths } from "./paper";
import type {
  CardState,
  Command,
  OpenReader,
  PageMessage,
  Reply,
} from "./protocol";
import { type Column, column } from "./reading/layout";
import { pageTheme } from "./reading/page-theme";

type CardAction =
  | Extract<
      Command,
      { type: "cancelSend" | "retry" | "undo" | "undoHighlight" }
    >
  | {
      type: "checkPdf";
      importId: string;
      externalId: string;
      binding: string;
      url: string;
      fileName: string;
    }
  | { type: "connect" | "save" }
  | OpenReader
  | { type: "highlightSelection"; run: () => Promise<CardState> };

import { ReadingTools } from "./reading-tools";

const HOST_ID = "marginalia-capture-card";
let host: HTMLElement | null = null;
let body: HTMLElement | null = null;
let dismiss: number | undefined;
let generation = 0;
const tools = new ReadingTools(
  close,
  (readUrl) => render({ kind: "blocked", readUrl }),
  positionReceipt,
  (event) => host !== null && event.composedPath().includes(host),
);

function button(
  label: string,
  className: string,
  command: CardAction,
  glyph?: keyof typeof paths,
  marked?: Extract<CardState, { kind: "highlighted" }>,
) {
  const node = element("button", className, label);
  node.type = "button";
  if (glyph) node.append(icon(glyph));
  node.addEventListener("mousedown", (event) => event.preventDefault());
  node.addEventListener("click", async (event) => {
    if (!event.isTrusted || node.disabled || !node.isConnected) return;
    const row = node.parentElement;
    if (!row || row.hasAttribute("aria-busy")) return;
    const at = generation;
    row.setAttribute("aria-busy", "true");
    node.setAttribute("aria-disabled", "true");
    try {
      if (command.type === "highlightSelection") {
        const state = await command.run();
        if (at === generation) render(state, command);
        return;
      }
      const reply: CardState | Reply | undefined =
        await chrome.runtime.sendMessage(command);
      if (marked && reply && "message" in reply && reply.message) {
        const removed = "undo" in reply && reply.undo === "removed";
        if (removed) tools.removed(marked.highlightId);
        if (at === generation)
          render(
            removed
              ? { kind: "removed", message: reply.message }
              : { ...marked, error: reply.message },
          );
        return;
      }
      if (at !== generation) return;
      if (reply && "kind" in reply) {
        render(reply);
      } else if (!reply?.ok) {
        throw new Error("Action unavailable");
      } else if (command.type === "open" || command.type === "connect") {
        close();
      }
    } catch {
      if (at !== generation) return;
      const failure = element(
        "p",
        "detail actionError",
        "Lyrid couldn’t finish. Reload this page and try again.",
      );
      failure.setAttribute("role", "alert");
      if (row.nextElementSibling?.classList.contains("actionError"))
        row.nextElementSibling.remove();
      row.after(failure);
    } finally {
      row.removeAttribute("aria-busy");
      node.removeAttribute("aria-disabled");
    }
  });
  return node;
}

function positionReceipt(value: Column) {
  if (!host) return;
  host.style.setProperty(
    "width",
    `${value.gutter ? value.width : 372}px`,
    "important",
  );
  host.style.setProperty(
    "right",
    value.gutter
      ? `${Math.max(
          0,
          document.documentElement.clientWidth - value.right - 24 - value.width,
        )}px`
      : "16px",
    "important",
  );
  body
    ?.querySelector(".card")
    ?.classList.toggle("dark", value.theme === "dark");
}

function collapse() {
  if (!host) return;
  if (
    host.matches(":hover,:focus-within") ||
    host.shadowRoot?.querySelector("[aria-busy]")
  ) {
    dismiss = window.setTimeout(collapse, 1000);
    return;
  }
  close();
}

function close() {
  generation++;
  if (dismiss !== undefined) clearTimeout(dismiss);
  dismiss = undefined;
  host?.remove();
  host = null;
  body = null;
  document.removeEventListener("keydown", onKey, true);
  document.removeEventListener("pointerdown", onOutside, true);
}

function ensure() {
  if (host?.isConnected && body) return body;
  host = document.createElement("div");
  host.id = HOST_ID;
  host.style.cssText =
    "all: initial !important; position: fixed !important; z-index: 2147483647 !important; right: 16px !important; top:calc(100% - 16px)!important; transform:translateY(-100%)!important;visibility:hidden!important; width: 372px !important; max-width: calc(100vw - 32px) !important; display: block !important;";
  const shadow = host.attachShadow({ mode: "open" });
  const style = element("style", "");
  style.textContent = css;
  body = element("div", "surface");
  shadow.append(style, body);
  document.documentElement.append(host);
  document.addEventListener("keydown", onKey, true);
  return body;
}

function onOutside(event: PointerEvent) {
  if (event.isTrusted && host && !event.composedPath().includes(host)) close();
}

function onKey(event: KeyboardEvent) {
  if (event.key !== "Escape" || event.isComposing || !host?.isConnected) return;
  event.stopPropagation();
  close();
}

function open(url: string, label = "Open", style = "open") {
  return button(label, style, { type: "open", url }, "open");
}

function noteButton(write: () => void) {
  const note = element("button", "note", "Add note");
  note.type = "button";
  note.append(icon("note"));
  note.addEventListener("mousedown", (event) => event.preventDefault());
  note.addEventListener("click", (event) => {
    if (
      event.isTrusted &&
      note.isConnected &&
      !note.parentElement?.hasAttribute("aria-busy")
    )
      write();
  });
  return note;
}

function settings() {
  return button("Browser saves", "open", { type: "connect" }, "open");
}

function undo(id: string) {
  return button("Undo", "undo", { type: "undo", id }, "undo");
}

function meta(notes: number, marks: number) {
  const labels = [];
  if (notes) labels.push(`${notes} ${notes === 1 ? "note" : "notes"}`);
  if (marks) labels.push(`${marks} ${marks === 1 ? "mark" : "marks"}`);
  return labels.join(" · ");
}

function render(
  state: CardState,
  retry?: Extract<CardAction, { type: "highlightSelection" }>,
) {
  generation++;
  const target = ensure();
  if (dismiss !== undefined) clearTimeout(dismiss);
  dismiss = undefined;
  const focused = host?.shadowRoot?.activeElement;
  const card = element("section", "card");
  card.setAttribute("aria-label", "Lyrid");
  const head = element("div", "head");
  const closeButton = element("button", "close");
  closeButton.type = "button";
  closeButton.setAttribute("aria-label", "Close");
  closeButton.setAttribute("aria-keyshortcuts", "Escape");
  closeButton.title = "Close (Esc)";
  closeButton.append(icon("close"));
  closeButton.addEventListener("click", close);
  const library = button("", "library", { type: "connect" }, "library");
  library.title = "Browser saves";
  library.setAttribute("aria-label", "Browser saves");
  head.append(element("span", "brand", "Lyrid"), library, closeButton);
  const status = element("div", "status");
  status.setAttribute("role", "status");
  status.setAttribute("aria-atomic", "true");
  const actions = element("div", "actions");
  card.append(head, status);
  function heading(label: string, title?: string, glyph?: keyof typeof paths) {
    const line = element("p", "label", label);
    if (glyph) line.prepend(icon(glyph));
    status.append(line);
    if (title) {
      const text = element("h2", "title", title);
      text.dir = "auto";
      status.append(text);
    }
  }
  function detail(text?: string, className = "detail") {
    if (!text) return;
    const line = element("p", className, text);
    line.dir = "auto";
    status.append(line);
  }
  switch (state.kind) {
    case "blocked":
      heading("This site could not open the reading tools.");
      actions.append(open(state.readUrl, "Open in Lyrid"));
      break;
    case "saving":
      heading("Saving", state.title || "Reading this page…", "wait");
      detail(state.detail);
      break;
    case "saved":
    case "savedLink":
    case "already":
      heading(
        state.kind === "already"
          ? "In your library"
          : state.kind === "savedLink"
            ? "Saved link"
            : "Saved to your library",
        state.title,
        "mark",
      );
      if (state.kind === "savedLink") detail(state.detail);
      if (state.kind === "saved") detail(state.byline, "byline");
      if (state.kind === "already")
        detail(meta(state.notes, state.marks), "byline");
      actions.append(open(state.readUrl));
      if (state.kind !== "savedLink") {
        const selected = tools.actionsForSelection(state.readUrl);
        if (selected)
          actions.append(
            button(
              "Highlight selection",
              "highlight",
              { type: "highlightSelection", run: selected.highlight },
              "highlight",
            ),
            noteButton(selected.note),
          );
      }
      if (state.kind !== "already" && state.id) actions.append(undo(state.id));
      break;
    case "pdfReading":
      heading("Preparing PDF", state.fileName, "wait");
      detail("Lyrid is still reading this PDF.");
      actions.append(
        button("Check again", "open", {
          type: "checkPdf",
          importId: state.importId,
          externalId: state.externalId,
          binding: state.binding,
          url: state.url,
          fileName: state.fileName,
        }),
        open(state.readerUrl, "Open Lyrid", "quiet"),
      );
      break;
    case "highlighted": {
      heading(
        state.existing ? "Already highlighted" : "Highlighted",
        state.title,
        "highlight",
      );
      const quote = element("blockquote", "quote");
      quote.dir = "auto";
      quote.append(element("span", "", state.quote));
      status.append(quote);
      detail(state.error);
      actions.append(open(state.readUrl));
      if (tools.hasMark(state.highlightId))
        actions.append(noteButton(() => tools.writeOnMark(state.highlightId)));
      if (!state.existing)
        actions.append(
          button(
            "Undo",
            "undo",
            {
              type: "undoHighlight",
              articleId: state.articleId,
              highlightId: state.highlightId,
              binding: state.binding,
            },
            "undo",
            state,
          ),
        );
      break;
    }
    case "queued":
      heading("Waiting to send", state.title);
      detail(
        state.detail === "Waiting for a connection."
          ? "Kept in this browser. Lyrid will try again when you’re online."
          : state.detail,
      );
      if (state.missingHighlight)
        detail(
          "Only the article is queued. Highlight this passage again after it saves.",
        );
      actions.append(
        state.canRetry
          ? button("Try again", "open", { type: "retry", id: state.id })
          : settings(),
        button("Cancel send", "undo", { type: "cancelSend", id: state.id }),
      );
      break;
    case "unsupported":
      heading("Not saved", state.title);
      detail(state.detail);
      if (state.readerUrl) actions.append(open(state.readerUrl, "Open Lyrid"));
      break;
    case "removed":
      heading("Removed");
      detail(state.message);
      dismiss = window.setTimeout(close, 6500);
      break;
    case "undoFailed":
      heading(state.canRetry ? "Couldn’t undo" : "Kept in your library");
      detail(state.message);
      if (state.canRetry) actions.append(undo(state.id));
      break;
    case "error":
      heading("Couldn’t finish");
      detail(state.message);
      if (retry) actions.append(button("Try again", "open", retry));
      else if (state.settings) actions.append(settings());
      else if (state.readerUrl)
        actions.append(open(state.readerUrl, "Open Lyrid"));
      else actions.append(button("Try again", "open", { type: "save" }));
      break;
  }
  if (actions.childElementCount) card.append(actions);
  document.removeEventListener("pointerdown", onOutside, true);
  if (
    ["saved", "savedLink", "highlighted", "already", "removed"].includes(
      state.kind,
    )
  )
    document.addEventListener("pointerdown", onOutside, true);
  target.replaceChildren(card);
  const value = tools.column ?? (document.body ? column() : undefined);
  if (value) positionReceipt(value);
  else card.classList.toggle("dark", pageTheme() === "dark");
  if (
    tools.column &&
    ["already", "saved", "highlighted"].includes(state.kind) &&
    !value?.gutter
  )
    dismiss = window.setTimeout(collapse, 4000);
  host?.style.setProperty("visibility", "visible", "important");
  if (focused) closeButton.focus({ preventScroll: true });
}

function resetPage() {
  tools.stop();
  close();
}

window.addEventListener("pagehide", resetPage);
loadFonts();
chrome.runtime.onMessage.addListener(
  (message: PageMessage, sender, respond) => {
    if (sender.id !== chrome.runtime.id || sender.tab || !message) return false;
    if (message.type === "reset" || pageChanged()) resetPage();
    if (message.type === "deactivate") {
      tools.stop();
      respond({ ok: true });
    }
    if (message.type === "rebind") {
      tools.rebind(message.page);
      respond({ ok: true });
    }
    if (message.type === "annotate") {
      tools.start(message.page, message.restore);
      respond({ ok: true });
    }
    if (message.type === "card") {
      if (message.url && message.url !== pageAddress(document.URL)) {
        respond({ ok: false });
        return false;
      }
      tools.dismiss();
      const { state } = message;
      if (state.kind === "saving" && state.captureSelection)
        rememberSelection();
      if (state.kind === "highlighted")
        showHighlight(state.highlightId, state.quote);
      render(state);
      respond({ ok: true });
    }
    return false;
  },
);
