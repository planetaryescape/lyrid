import type { HighlightReceipt } from "@lyrid/capture/contract";
import type { MarkColor } from "@lyrid/capture/reading";
import { address as pageAddress } from "./address";
import {
  clearHighlights,
  markAt,
  markById,
  markFor,
  takeSelection,
} from "./page-highlights";
import type {
  CardState,
  OpenReader,
  PageCommand,
  Reply,
  SavedDocument,
} from "./protocol";
import type { PassageAction } from "./reading/bridge";
import { ReadingHost } from "./reading/host";
import { highlighters, pen, pens } from "./reading/ink";
import type { Column } from "./reading/layout";
import { type Passage, pageText, readSelection } from "./selection";
import { type Action, SelectionMenu } from "./selection-menu";

function requestKey() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function valid(page: SavedDocument) {
  return pageAddress(document.URL) === page.url;
}

function stillHere(passage: Passage) {
  if (!document.body?.contains(passage.range.commonAncestorContainer))
    return false;
  const current = pageText().read(passage.range);
  return current.kind === "ok" && current.quote.text === passage.quote.text;
}

async function send(input: PageCommand | OpenReader): Promise<Reply> {
  try {
    const reply: Reply | undefined = await chrome.runtime.sendMessage(input);
    if (reply) return reply;
  } catch {}
  return { ok: false, message: "Reconnect Lyrid and try again." };
}

export class ReadingTools {
  private events?: AbortController;
  private menu?: SelectionMenu;
  private page?: SavedDocument;
  private selecting = false;
  private timer?: number;
  private revision = 0;
  private loading = false;
  private host?: ReadingHost;
  private color: MarkColor = "yellow";
  get column() {
    return this.host?.column;
  }
  removed(id: string) {
    this.host?.placements.commit(id, null);
    this.host?.refresh();
  }

  constructor(
    private readonly closeCard: () => void,
    private readonly unavailable: (readUrl: string) => void,
    private readonly layoutChanged: (value: Column) => void,
    private readonly inCard: (event: Event) => boolean,
  ) {}

  rebind(page: SavedDocument) {
    if (
      this.page &&
      this.page.articleId === page.articleId &&
      this.page.url === page.url &&
      valid(page)
    ) {
      this.page = page;
      this.loading = false;
      this.dismiss();
      this.closeCard();
    }
  }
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
    const host = new ReadingHost(
      () => this.unavailable(page.readUrl),
      this.closeCard,
      (column) => {
        this.menu?.setTheme(column.theme);
        this.layoutChanged(column);
      },
    );
    this.host = host;
    void chrome.runtime
      .sendMessage({ type: "readingPreferences" })
      .then(({ position, color }) => {
        if (this.host !== host) return;
        if (typeof position === "number") host.edge.restore(position);
        if (highlighters.includes(color)) this.color = color;
      })
      .catch(() => {});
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
          (!this.menu && event.key !== "Escape") ||
          document.designMode === "on" ||
          event.defaultPrevented ||
          event.repeat ||
          event.ctrlKey ||
          event.metaKey ||
          event.altKey ||
          (event.target instanceof Element &&
            event.target.closest(
              "input,textarea,select,[contenteditable]:not([contenteditable=false]),[role=textbox]",
            ))
        )
          return;
        if (!this.menu) this.host?.escape();
        else if (!event.shiftKey && this.menu.shortcut(event.key)) {
          event.preventDefault();
          event.stopPropagation();
        } else if (event.key === "Escape") {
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
    if (this.selecting || this.menu?.focused || !this.page) return;
    if (window.getSelection()?.isCollapsed) {
      if (this.menu?.awaitingSelection) this.dismiss();
      return;
    }
    this.timer = window.setTimeout(() => {
      if (this.selecting || !this.page || !valid(this.page)) return;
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
    if (reply.ok && reply.marks) {
      this.host?.placements.fallback(reply.marks);
      this.host?.refresh();
    } else if (["inactive", "auth", "not_found"].includes(reply.reason ?? ""))
      this.stop();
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

  private async save(
    page: SavedDocument,
    passage: Passage,
    key: string,
    color: MarkColor,
  ) {
    const host = this.host;
    if (!host || this.page !== page || !valid(page) || !stillHere(passage))
      return {
        ok: false,
        message: "The page changed. Select the passage again.",
      } satisfies Reply;
    const kind = pen(color) ? "underline" : "highlight";
    const finish = host.placements.optimistic(passage, key, kind, color);
    if (!pen(color)) {
      this.color = color;
      void chrome.runtime
        .sendMessage({ type: "readingPreferences", color })
        .catch(() => {});
    }
    const selection = window.getSelection();
    if (
      selection?.rangeCount &&
      markFor(selection.getRangeAt(0))?.id === `pending:${key}`
    )
      selection.removeAllRanges();
    this.revision++;
    const result = await send({
      type: "highlight",
      kind,
      color,
      articleId: page.articleId,
      binding: page.binding,
      ...passage.quote,
      key,
    });
    if (this.host !== host || !valid(page)) return result;
    const receipt = result.highlight;
    this.revision++;
    finish(
      result.ok && receipt
        ? { ...receipt, createdAt: Date.now(), color: receipt.color ?? color }
        : undefined,
    );
    if (result.ok) host.refresh();
    return result;
  }
  private offer(passage: Passage, highlightId?: string, edit = false) {
    const page = this.page;
    const host = this.host;
    if (!page || !valid(page) || !host || highlightId?.startsWith("pending:"))
      return;
    const start = (action: PassageAction) => {
      if (!valid(page) || !stillHere(passage)) return;
      this.dismiss();
      window.getSelection()?.removeAllRanges();
      host.start(action, passage, highlightId);
    };
    if (edit) {
      start("note");
      return;
    }
    const menu = this.show(passage);
    menu.awaitingSelection = !highlightId;
    const note: Action = {
      text: "Note",
      glyph: "note",
      key: "n",
      run: () => start("note"),
    };
    const ask: Action = {
      text: "Ask",
      glyph: "ask",
      key: "a",
      run: () => start("ask"),
    };
    const key = requestKey();
    const create = async (color: MarkColor) => {
      menu.awaitingSelection = false;
      menu.show([], "Saving…");
      const result: Reply = await this.save(page, passage, key, color);
      if (this.host !== host || !valid(page)) return;
      const receipt = result.highlight;
      if (!result.ok || !receipt) {
        const error = menu.visible ? menu : this.show(passage);
        error.show(
          [{ text: "Try again", run: () => create(color) }],
          result.message || "Could not save this mark.",
        );
        return;
      }
      highlightId = receipt.id;
      menu.show(
        [note, ...(receipt.created ? [this.undo(page, menu, receipt)] : [])],
        receipt.kind === "highlight" ? "Highlighted" : "Underlined",
        true,
      );
    };
    const change = async (id: string, color?: MarkColor) => {
      const finish = host.placements.change(id, passage, color);
      if (!finish) return;
      this.revision++;
      const request = {
        articleId: page.articleId,
        binding: page.binding,
        highlightId: id,
      };
      if (color) menu.show([], "Saving…");
      else
        menu.show(
          [
            {
              text: "Undo",
              glyph: "undo",
              run: async () => {
                const result = await send({
                  type: "cancelRemoval",
                  ...request,
                  key,
                });
                if (result.ok) menu.close();
              },
            },
          ],
          "Mark removed",
        );
      const result = await send(
        color
          ? { type: "recolor", ...request, color }
          : { type: "removeMark", ...request, key },
      );
      if (this.host !== host || !valid(page)) return;
      this.revision++;
      finish(result.ok && result.reason !== "cancelled");
      if (result.ok) {
        menu.close();
        host.refresh();
      } else {
        const error = menu.visible ? menu : this.show(passage);
        error.show(
          [{ text: "Try again", run: () => change(id, color) }],
          result.message,
        );
      }
    };
    const swatches = (colors: readonly MarkColor[]): Action[] =>
      colors.map((color) => ({
        color,
        swatch: true,
        text: color[0]!.toUpperCase() + color.slice(1),
        run: () => (highlightId ? change(highlightId, color) : create(color)),
      }));
    const back: Action = { text: "Back", glyph: "back", run: () => main() };
    const simplify: Action = {
      text: "Simplify",
      glyph: "simplify",
      key: "s",
      run: () => start("simplify"),
    };
    const more = () =>
      menu.show([
        back,
        simplify,
        {
          text: "Underline",
          glyph: "underline",
          run: () => menu.show([back, ...swatches(pens)]),
        },
        {
          text: "Copy link to this passage",
          glyph: "link",
          run: async () => {
            const url = new URL(document.URL);
            url.hash =
              url.hash.split(":~:")[0] +
              ":~:text=" +
              encodeURIComponent(passage.quote.text).replaceAll("-", "%2D");
            try {
              await navigator.clipboard.writeText(url.href);
              menu.show([], "Link copied", true);
              window.setTimeout(() => menu.close(), 1500);
            } catch {
              menu.show([back], "This page does not allow copying.");
            }
          },
        },
      ]);
    const main = () => {
      if (highlightId) {
        const id = highlightId;
        menu.show([
          ...swatches(markById(id)?.kind === "underline" ? pens : highlighters),
          note,
          ask,
          { text: "Remove", glyph: "remove", run: () => change(id) },
        ]);
      } else {
        menu.show([
          {
            text: "Highlight",
            glyph: "highlight",
            color: this.color,
            key: "h",
            run: () => create(this.color),
            palette: () => menu.show([back, ...swatches(highlighters)]),
          },
          note,
          {
            text: "Define",
            glyph: "define",
            key: "d",
            run: () => start("define"),
          },
          {
            text: "Explain",
            glyph: "explain",
            key: "e",
            run: () => start("explain"),
          },
          ask,
          { text: "More", glyph: "more", run: more },
        ]);
        menu.bind("s", simplify.run);
      }
    };
    main();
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
          this.removed(receipt.id);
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
    if (!page || page.readUrl !== readUrl || !valid(page)) return;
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
      const result: Reply = await this.save(page, passage, key, this.color);
      const saved = result.highlight;
      if (!result.ok || !saved)
        return { kind: "error", message: result.message, readerUrl: readUrl };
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
    this.menu?.close();
  }
  stop() {
    this.revision++;
    this.page = undefined;
    this.selecting = false;
    this.loading = false;
    this.events?.abort();
    this.host?.stop();
    this.host = undefined;
    this.menu?.close();
    this.dismiss();
    clearHighlights();
  }
}
