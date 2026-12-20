import type { HighlightReceipt, PageMark } from "@marginalia/capture/contract";
import {
  clearHighlights,
  forgetHighlight,
  markAt,
  markById,
  markFor,
  markPassage,
  restoreHighlights,
  takeSelection,
} from "./page-highlights";
import type {
  CardState,
  OpenReader,
  PageCommand,
  Reply,
  SavedDocument,
} from "./protocol";
import { PageText, type Passage, readSelection } from "./selection";
import { SelectionMenu } from "./selection-menu";

function requestKey() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function valid(page: SavedDocument) {
  return document.URL.split("#")[0] === page.url;
}

function stillHere(passage: Passage) {
  if (!document.body?.contains(passage.range.commonAncestorContainer))
    return false;
  const current = new PageText(document.body).read(passage.range);
  return current.kind === "ok" && current.quote.text === passage.quote.text;
}

async function send(input: PageCommand | OpenReader): Promise<Reply> {
  try {
    const reply: Reply | undefined = await chrome.runtime.sendMessage(input);
    if (reply) return reply;
  } catch {}
  return { ok: false, message: "Reconnect Marginalia and try again." };
}

export class ReadingTools {
  private events?: AbortController;
  private menu?: SelectionMenu;
  private page?: SavedDocument;
  private selecting = false;
  private timer?: number;
  private revision = 0;
  private loading = false;
  private observer?: MutationObserver;
  private rematchTimer?: number;

  constructor(
    private readonly closeCard: () => void,
    private readonly inCard: (event: Event) => boolean,
  ) {}

  start(page: SavedDocument, restore: boolean) {
    if (!valid(page) || document.contentType === "application/pdf") return;
    if (
      this.page &&
      this.page.articleId === page.articleId &&
      this.page.binding === page.binding &&
      this.page.url === page.url
    ) {
      if (restore) void this.sync(this.page);
      return;
    }
    if (this.page) this.stop();
    this.page = page;
    this.events = new AbortController();
    const opts = { capture: true, signal: this.events.signal };
    document.addEventListener("selectionchange", () => this.schedule(), opts);
    document.addEventListener(
      "pointerdown",
      (event) => {
        if (
          !event.isTrusted ||
          this.menu?.contains(event) ||
          this.inCard(event)
        )
          return;
        this.selecting = true;
        this.dismiss();
      },
      opts,
    );
    document.addEventListener(
      "pointerup",
      (event) => {
        this.selecting = false;
        if (
          event.isTrusted &&
          !this.menu?.contains(event) &&
          !this.inCard(event)
        )
          this.schedule();
      },
      opts,
    );
    document.addEventListener(
      "pointercancel",
      () => {
        this.selecting = false;
      },
      opts,
    );
    document.addEventListener(
      "click",
      (event) => {
        if (
          !event.isTrusted ||
          this.inCard(event) ||
          event.defaultPrevented ||
          this.menu?.editing ||
          this.menu?.contains(event) ||
          event.button !== 0 ||
          event.detail > 1 ||
          !window.getSelection()?.isCollapsed ||
          (event.target instanceof Element &&
            event.target.closest(
              "a,button,input,textarea,select,[contenteditable=true]",
            ))
        )
          return;
        const mark = markAt(event.clientX, event.clientY);
        if (mark) this.offer(mark, mark.id);
      },
      opts,
    );
    document.addEventListener(
      "keydown",
      (event) => {
        if (
          !event.isTrusted ||
          event.isComposing ||
          !this.menu ||
          this.menu.editing
        )
          return;
        if (event.key === "Escape") {
          event.stopPropagation();
          this.dismiss();
        } else if (
          event.key === "Tab" &&
          !event.shiftKey &&
          !this.menu.focused
        ) {
          event.preventDefault();
          this.menu.focus();
        }
      },
      opts,
    );
    document.addEventListener(
      "visibilitychange",
      () => {
        if (!document.hidden && this.page) void this.sync(this.page);
      },
      opts,
    );
    if (restore) void this.sync(page);
  }

  private schedule() {
    window.clearTimeout(this.timer);
    if (
      this.selecting ||
      this.menu?.editing ||
      this.menu?.focused ||
      !this.page
    )
      return;
    if (window.getSelection()?.isCollapsed) {
      if (this.menu?.awaitingSelection) this.dismiss();
      return;
    }
    this.timer = window.setTimeout(() => {
      if (
        this.selecting ||
        this.menu?.editing ||
        !this.page ||
        !valid(this.page)
      )
        return;
      const current = readSelection();
      if (current.kind !== "ok") {
        this.dismiss();
        return;
      }
      this.offer(current, markFor(current.range)?.id);
    }, 115);
  }

  private async sync(page: SavedDocument) {
    if (this.loading || !valid(page)) return;
    const revision = ++this.revision;
    this.loading = true;
    const reply = await send({
      type: "marks",
      articleId: page.articleId,
      binding: page.binding,
    });
    if (this.page !== page) return;
    this.loading = false;
    if (revision !== this.revision || !valid(page)) return;
    if (reply.ok && reply.marks) await this.place(page, reply.marks, revision);
    else if (["inactive", "auth", "not_found"].includes(reply.reason ?? ""))
      this.stop();
  }

  private async place(
    page: SavedDocument,
    marks: readonly PageMark[],
    revision: number,
    retries = 4,
  ) {
    const current = () =>
      this.page === page && revision === this.revision && valid(page);
    const missing = await restoreHighlights(marks, current);
    if (!current()) return;
    this.observer?.disconnect();
    if (
      !marks.length ||
      !document.body ||
      missing === undefined ||
      (missing > 0 && retries === 0)
    )
      return;
    this.observer = new MutationObserver(() => {
      if (!current() || this.rematchTimer !== undefined || document.hidden)
        return;
      if (
        !missing &&
        marks.every(
          (mark) =>
            markById(mark.id)?.range.commonAncestorContainer.isConnected &&
            !markById(mark.id)?.range.collapsed,
        )
      )
        return;
      this.rematchTimer = window.setTimeout(() => {
        this.rematchTimer = undefined;
        if (current())
          void this.place(page, marks, revision, missing ? retries - 1 : 4);
      }, 600);
    });
    this.observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  }

  private show(passage: Passage) {
    this.dismiss();
    this.closeCard();
    const menu = new SelectionMenu(passage.range, () => {
      if (this.menu === menu) this.menu = undefined;
    });
    this.menu = menu;
    return menu;
  }

  private open(page: SavedDocument, noteId?: string, markId?: string) {
    const url = new URL(page.readUrl);
    if (noteId) url.searchParams.set("note", noteId);
    else if (markId) url.searchParams.set("mark", markId);
    return {
      text: noteId ? "Open note" : "Open in reader",
      glyph: "open" as const,
      run: async () => {
        const menu = this.menu;
        const reply = await send({ type: "open", url: url.href });
        if (reply.ok) menu?.close();
        else menu?.show([], "Couldn’t open Marginalia.");
      },
    };
  }

  private offer(passage: Passage, highlightId?: string, edit = false) {
    const page = this.page;
    if (!page || !valid(page) || this.menu?.editing) return;
    const menu = this.show(passage);
    const addNote = {
      text: "Add note",
      glyph: "note" as const,
      run: () => {
        const key = requestKey();
        menu.edit(
          passage.quote.text,
          (note) => write(key, note),
          () => {
            menu.show([this.open(page)], "This site blocked the note editor.");
          },
        );
      },
    };
    const key = requestKey();
    const highlight = {
      text: "Highlight",
      glyph: "highlight" as const,
      run: () => write(key),
    };
    let writing = false;
    const write = async (key: string, note?: string) => {
      if (writing || !menu.visible) return;
      const error = (message: string) => {
        if (note) menu.fail(message);
        else
          menu.show(
            [{ text: "Try again", run: highlight.run }, this.open(page)],
            message,
          );
      };
      if (!valid(page) || !stillHere(passage)) {
        error("The page changed. Select the passage again.");
        return;
      }
      writing = true;
      this.revision++;
      this.observer?.disconnect();
      menu.awaitingSelection = false;
      if (!note) menu.show([], "Highlighting…");
      const request = {
        type: "highlight" as const,
        articleId: page.articleId,
        binding: page.binding,
        ...passage.quote,
        key,
      };
      const result = await send(
        note
          ? highlightId
            ? { ...request, note, highlightId }
            : { ...request, note }
          : request,
      );
      writing = false;
      if (page !== this.page || !valid(page)) return;
      const receipt = result.highlight;
      if (!result.ok || !receipt || (note && !receipt.noteId)) {
        error(result.message || "Couldn’t save this passage. Try again.");
        return;
      }
      this.revision++;
      highlightId = receipt.id;
      if (stillHere(passage)) markPassage(passage, receipt.id, receipt.kind);
      if (!menu.visible) return;
      const selection = window.getSelection();
      if (
        selection?.rangeCount &&
        markFor(selection.getRangeAt(0))?.id === receipt.id
      )
        selection.removeAllRanges();
      if (receipt.noteId)
        menu.show([this.open(page, receipt.noteId)], "Note saved", true);
      else
        menu.show(
          [
            addNote,
            ...(receipt.created ? [this.undo(page, menu, receipt)] : []),
          ],
          "Highlighted",
          true,
        );
    };
    if (edit) addNote.run();
    else {
      menu.awaitingSelection = !highlightId;
      menu.show(
        highlightId
          ? [addNote, this.open(page, undefined, highlightId)]
          : [highlight, addNote],
      );
    }
  }

  private undo(
    page: SavedDocument,
    menu: SelectionMenu,
    receipt: HighlightReceipt,
  ) {
    const undo = {
      text: "Undo",
      glyph: "undo" as const,
      run: async () => {
        menu.show([], "Removing highlight…");
        const result = await send({
          type: "undoHighlight",
          articleId: page.articleId,
          highlightId: receipt.id,
          binding: page.binding,
        });
        if (this.page !== page) return;
        if (result.undo === "removed") {
          this.revision++;
          forgetHighlight(receipt.id);
          menu.close();
        } else
          menu.show(
            [undo],
            result.message || "The highlight is still in your library.",
          );
      },
    };
    return undo;
  }

  actionsForSelection(readUrl: string) {
    const page = this.page;
    const selected = takeSelection();
    if (!page || page.readUrl !== readUrl || !valid(page) || this.menu?.editing)
      return;
    const passage = selected ?? readSelection();
    if (!("range" in passage)) return;
    const key = requestKey();
    const highlight = async (): Promise<CardState> => {
      if (this.page !== page || !valid(page) || !stillHere(passage)) {
        return {
          kind: "unsupported",
          title: "The page changed",
          detail: "Select the passage again.",
        };
      }
      this.revision++;
      const result = await send({
        type: "highlight",
        articleId: page.articleId,
        binding: page.binding,
        ...passage.quote,
        key,
      });
      const saved = result.highlight;
      if (!result.ok || !saved)
        return { kind: "error", message: result.message, readerUrl: readUrl };
      if (this.page === page && valid(page) && stillHere(passage)) {
        this.revision++;
        markPassage(passage, saved.id, saved.kind);
      }
      return {
        kind: "highlighted",
        articleId: page.articleId,
        highlightId: saved.id,
        binding: page.binding,
        existing: !saved.created,
        title: saved.title,
        quote: saved.text,
        readUrl,
      };
    };
    return {
      highlight,
      note: () => this.offer(passage, markFor(passage.range)?.id, true),
    };
  }

  hasMark(id: string) {
    return !!markById(id);
  }
  writeOnMark(id: string) {
    const mark = markById(id);
    if (mark) this.offer(mark, id, true);
  }
  dismiss() {
    window.clearTimeout(this.timer);
    if (!this.menu?.editing) this.menu?.close();
  }
  stop() {
    this.revision++;
    this.page = undefined;
    this.selecting = false;
    this.loading = false;
    this.events?.abort();
    this.observer?.disconnect();
    window.clearTimeout(this.rematchTimer);
    this.rematchTimer = undefined;
    this.menu?.close();
    this.dismiss();
    clearHighlights();
  }
}
