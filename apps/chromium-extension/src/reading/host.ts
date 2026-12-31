import { decorate, paintTheme } from "../page-highlights";
import { element } from "../paper";
import { type Passage, pageText, textRevealed, watchText } from "../selection";
import type {
  AnchoredItem,
  PanelTab,
  PassageAction,
  Rect,
  Surface,
  ToPage,
  View,
} from "./bridge";
import { Edge } from "./edge";
import { FrameHost, overlay } from "./frame-host";
import { type Column, column, viewportWidth } from "./layout";
import { Placements } from "./placements";

const pipColors = {
  pushback: ["#945e43", "#c08c72"],
  support: ["#58714c", "#92ad85"],
  connection: ["#4b6e83", "#7ea0b4"],
  pen: ["#365bb0", "#abc1ff"],
};

function sentence({ quote }: Passage) {
  const before = (quote.prefix ?? "").split(/[.!?](?:\s+|$)/).pop();
  const after = /[.!?]$/.test(quote.text)
    ? ""
    : (quote.suffix ?? "").split(/(?<=[.!?])\s+/)[0];
  return [before, quote.text, after]
    .filter(Boolean)
    .join(" ")
    .replace(/\s+([.,!?])/g, "$1")
    .slice(0, 2000);
}

function clip(rects: Rect[]) {
  if (!rects.length) return "inset(100%)";
  const path = rects
    .map(
      ({ top, left, width, height }) =>
        `M${left} ${top}h${width}v${height}h-${width}Z`,
    )
    .join("");
  return `path("${path}")`;
}

export class ReadingHost {
  private readonly events = new AbortController();
  private readonly margin: FrameHost;
  private panel?: FrameHost;
  private panelOpen = false;
  readonly edge: Edge;
  private readonly pips = overlay("reading-pips", "fixed");
  private readonly resize = new ResizeObserver(() => this.schedule());
  private readonly changes = new MutationObserver((records) => {
    if (
      records.some(
        ({ target }) =>
          !(target instanceof Element && target.id.startsWith("marginalia-")),
      )
    )
      this.settle ??= window.setTimeout(() => {
        this.settle = undefined;
        this.schedule();
      }, 200);
  });
  private readonly unwatch: () => void;
  private scheduled = 0;
  private settle?: number;
  private textChanged = false;
  private scrollFrame = 0;
  private geometry = column();
  private anchor?: Range;
  private activeId?: string;
  private passageRect?: DOMRect;
  private cards: Rect[] = [];
  private opening = false;
  private lastSurface = "";
  private lastTops = "";
  private returnTo?: HTMLElement;
  readonly placements = new Placements(() => this.schedule());
  constructor(
    private readonly unavailable: () => void,
    private readonly closeReceipt: () => void,
    private readonly layoutChanged: (column: Column) => void,
  ) {
    const { signal } = this.events;
    this.edge = new Edge(
      () => (this.panelOpen ? this.hidePanel() : this.showPanel()),
      signal,
    );
    this.margin = new FrameHost(
      "margin",
      (msg) => this.receive("margin", msg),
      () => this.blocked(),
    );
    this.unwatch = watchText(() => {
      this.textChanged = true;
      this.schedule();
    });
    const update = () => this.schedule();
    window.addEventListener("resize", update, { signal });
    window.visualViewport?.addEventListener("resize", update, { signal });
    document.fonts.addEventListener("loadingdone", update, { signal });
    document.addEventListener("load", update, { capture: true, signal });
    document.addEventListener("transitionend", update, {
      capture: true,
      signal,
    });
    matchMedia("(prefers-color-scheme:dark)").addEventListener(
      "change",
      update,
      { signal },
    );
    document.addEventListener(
      "scroll",
      () => {
        if (this.scrollFrame) return;
        const transformed =
          getComputedStyle(document.documentElement).transform !== "none";
        if (!transformed && this.geometry.gutter) return;
        this.scrollFrame = requestAnimationFrame(() => {
          this.scrollFrame = 0;
          if (!this.geometry.gutter) {
            if (this.cards.length) this.positionPopover();
            this.positionPips();
          }
          if (transformed) {
            this.edge.place();
            if (this.panelOpen) this.positionPanel();
          }
        });
      },
      { signal, capture: true, passive: true },
    );
    this.changes.observe(document.documentElement, {
      subtree: true,
      attributes: true,
      attributeFilter: [
        "class",
        "style",
        "data-theme",
        "data-mode",
        "data-color-mode",
      ],
    });
    pageText();
    this.resize.observe(document.body);
    this.resize.observe(this.geometry.root);
    this.layout();
  }
  private blocked() {
    this.clearLive();
    this.unavailable();
  }
  get column() {
    return this.geometry;
  }
  private schedule() {
    if (this.scheduled || this.events.signal.aborted) return;
    this.scheduled = requestAnimationFrame(() => {
      this.scheduled = 0;
      this.layout();
    });
  }
  private layout() {
    if (textRevealed() || this.textChanged) {
      this.textChanged = false;
      void this.placements.locate();
    }
    const previous = this.geometry;
    const next = column();
    this.geometry = next;
    if (previous.root !== next.root) {
      this.resize.unobserve(previous.root);
      this.resize.observe(next.root);
    }
    const { gutter, top, bottom, width, blocked, plate, theme } = next;
    const height = Math.max(1, Math.ceil(bottom - top));
    this.margin.frame.style.colorScheme = theme;
    if (previous.theme !== theme || !this.lastSurface) paintTheme(theme);
    this.edge.place(theme);
    this.layoutChanged(next);
    if (gutter) this.positionGutter();
    else this.positionPopover();
    const surface: Surface = {
      theme,
      layout: gutter ? "gutter" : "popover",
      width: gutter ? width : this.popoverWidth(),
      contentBottom: gutter ? height : Math.floor(innerHeight * 0.6),
      blocked: gutter ? blocked : [],
      plate,
      viewportHeight: innerHeight,
    };
    const value = JSON.stringify(surface);
    if (this.lastSurface !== value) {
      this.margin.send({ type: "surface", surface });
      this.lastSurface = value;
    }
    const tops: Record<string, number | null> = Object.create(null);
    for (const [id, passage] of this.placements.passages) {
      const rect = passage.range.getClientRects()[0];
      tops[id] = rect ? Math.round(rect.top - top) : null;
    }
    for (const id of this.placements.markIds) tops[`mark:${id}`] ??= null;
    for (const item of this.placements.notes) tops[item.id] ??= null;
    const encoded = JSON.stringify(tops);
    if (encoded !== this.lastTops) {
      this.lastTops = encoded;
      this.margin.send({ type: "placed", tops });
      this.panel?.send({ type: "placed", tops });
    }
    if (this.panel) this.positionPanel();
    this.renderPips();
  }
  private positionGutter() {
    const { right, top, bottom, width } = this.geometry;
    const height = Math.max(
      1,
      Math.ceil(bottom - top),
      ...this.cards.map((card) => card.top + card.height),
    );
    this.margin.position(right + 24, top, width, height, false);
  }
  private showOpened(cardTop: number) {
    this.opening = false;
    const card = this.margin.frame.getBoundingClientRect().top + cardTop;
    const line = this.activePassage()?.getBoundingClientRect().top ?? card;
    const hidden = Math.min(card + 360 - innerHeight, line - 80);
    if (hidden <= 0) return;
    const still = matchMedia("(prefers-reduced-motion:reduce)").matches;
    window.scrollBy({ top: hidden, behavior: still ? "instant" : "smooth" });
  }
  private activePassage() {
    return (
      (this.activeId
        ? this.placements.passages.get(this.activeId)?.range
        : undefined) ?? this.anchor
    );
  }
  private popoverWidth() {
    const width = viewportWidth();
    return width < 560 ? width : Math.min(width - 24, 380);
  }
  private positionPopover() {
    const width = this.popoverWidth();
    const height = Math.floor(innerHeight * 0.6);
    const rect =
      this.activePassage()?.getBoundingClientRect() ?? this.passageRect;
    this.passageRect = rect;
    const occupied = Math.min(
      height,
      Math.max(1, ...this.cards.map((card) => card.top + card.height)),
    );
    const x = Math.max(
      12,
      Math.min(viewportWidth() - width - 12, rect?.left ?? 12),
    );
    const below = (rect?.bottom ?? 20) + 8;
    const above = (rect?.top ?? 20) - occupied - 8;
    const y =
      below + occupied <= innerHeight - 8 || above < 8
        ? Math.max(8, Math.min(innerHeight - occupied - 8, below))
        : above;
    const sheet = viewportWidth() < 560;
    this.margin.position(
      sheet ? 0 : x,
      sheet ? innerHeight - occupied : y,
      width,
      height,
      true,
    );
  }
  private positionPanel() {
    if (!this.panel) return;
    const sheet = viewportWidth() < 560;
    const width = sheet ? viewportWidth() : 380;
    const height = sheet ? Math.round(innerHeight * 0.8) : innerHeight;
    this.panel.frame.style.colorScheme = this.geometry.theme;
    this.panel.position(
      viewportWidth() - width,
      innerHeight - height,
      width,
      height,
      true,
    );
    this.panel.send({
      type: "surface",
      surface: {
        theme: this.geometry.theme,
        layout: this.geometry.gutter ? "gutter" : "popover",
        width,
        contentBottom: height,
        blocked: [],
        plate: false,
        viewportHeight: innerHeight,
      },
    });
  }
  private showPanel(tab?: PanelTab) {
    this.closeReceipt();
    if (!this.panel) {
      this.panel = new FrameHost(
        "panel",
        (msg) => this.receive("panel", msg),
        () => {
          this.hidePanel();
          this.unavailable();
        },
      );
      this.panel.root.host.style.setProperty(
        "z-index",
        "2147483647",
        "important",
      );
      this.panel.frame.style.clipPath = "none";
      this.positionPanel();
      if (this.lastTops)
        this.panel.send({ type: "placed", tops: JSON.parse(this.lastTops) });
    }
    this.panelOpen = true;
    this.edge.button.setAttribute("aria-expanded", "true");
    this.panel.frame.style.visibility = "visible";
    this.panel.frame.focus({ preventScroll: true });
    this.panel.send({ type: "shown" });
    this.panel.send({ type: "showTab", tab });
  }
  private hidePanel() {
    if (!this.panelOpen || !this.panel) return;
    this.panelOpen = false;
    this.panel.frame.style.visibility = "hidden";
    this.panel.send({ type: "hidden" });
    this.edge.button.setAttribute("aria-expanded", "false");
    this.edge.button.focus({ preventScroll: true });
  }
  private clearLive() {
    this.activeId = undefined;
    this.anchor = undefined;
    decorate("live", []);
    this.placements.emphasise(null);
  }
  start(action: PassageAction, passage: Passage, markId?: string) {
    this.closeReceipt();
    this.hidePanel();
    this.activeId = undefined;
    this.anchor = passage.range;
    this.returnTo =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : undefined;
    decorate("live", [passage.range]);
    this.opening = true;
    if (!this.geometry.gutter) this.positionPopover();
    const top = this.geometry.gutter
      ? Math.round(
          passage.range.getBoundingClientRect().top -
            this.margin.frame.getBoundingClientRect().top,
        )
      : 0;
    this.margin.send({
      type: "start",
      action,
      live: {
        passage: passage.quote,
        sentence: sentence(passage),
        top,
        markId,
      },
    });
  }
  escape() {
    (this.panelOpen ? this.panel : this.margin)?.send({ type: "escape" });
  }
  refresh() {
    this.margin.send({ type: "refresh" });
  }
  private open(id: string) {
    this.closeReceipt();
    this.hidePanel();
    this.clearLive();
    this.activeId = id;
    if (!this.geometry.gutter) this.positionPopover();
    this.margin.send({ type: "open", id });
  }
  private reveal(range?: Range) {
    if (!range) return;
    this.hidePanel();
    const node = range.startContainer.parentElement;
    node?.scrollIntoView({ block: "center", behavior: "instant" });
    this.placements.glance(range);
  }
  private receive(view: View, message: ToPage) {
    switch (message.type) {
      case "ready":
        if (view === "margin") this.margin.send({ type: "shown" });
        else if (this.panelOpen)
          this.panel?.frame.focus({ preventScroll: true });
        break;
      case "anchors":
        if (view === "margin") {
          this.lastTops = "";
          this.placements.receive(message.items);
        }
        break;
      case "cards":
        if (view !== "margin") break;
        this.cards = message.rects;
        this.margin.frame.style.visibility = this.cards.length
          ? "visible"
          : "hidden";
        this.margin.frame.style.clipPath = clip(this.cards);
        if (this.geometry.gutter) {
          this.schedule();
          if (this.opening && message.openTop !== null)
            this.showOpened(message.openTop);
        } else this.positionPopover();
        if (message.openTop === null && this.anchor) this.clearLive();
        break;
      case "emphasise":
        this.placements.emphasise(message.id);
        if (message.id) {
          this.activeId = message.id;
          this.opening = true;
        }
        break;
      case "reveal":
        this.reveal(this.placements.passages.get(message.id)?.range);
        break;
      case "revealParagraph":
        void pageText()
          .locateAll([{ text: message.opening }])
          .then(([passage]) => {
            if (!this.events.signal.aborted) this.reveal(passage?.range);
          });
        break;
      case "openPanel":
        this.showPanel(message.tab);
        break;
      case "close":
        if (view === "panel") this.hidePanel();
        else this.clearLive();
        break;
      case "returnFocus": {
        const { button } = this.edge;
        if (view === "panel") {
          button.focus({ preventScroll: true });
          break;
        }
        if (document.activeElement !== this.margin.root.host) break;
        button.focus({ preventScroll: true });
        button.blur();
        if (this.returnTo?.isConnected)
          this.returnTo.focus({ preventScroll: true });
        break;
      }
    }
  }
  private readonly targets = new Map<
    HTMLElement,
    { id: string; right: number }
  >();
  private dots = "";
  private renderPips() {
    const groups: { y: number; ids: string[]; item: AnchoredItem }[] = [];
    if (!this.geometry.gutter)
      for (const item of this.placements.notes) {
        const rect = this.lastLine(item.id);
        if (!rect) continue;
        const line = groups.find(
          (group) => Math.abs(group.y - rect.bottom) < 7,
        );
        if (line) line.ids.push(item.id);
        else groups.push({ y: rect.bottom, ids: [item.id], item });
      }
    const dots = JSON.stringify([
      this.geometry.theme,
      groups.map(({ ids, item }) => [ids, item.look]),
    ]);
    if (dots !== this.dots) {
      this.dots = dots;
      for (const button of this.targets.keys()) button.remove();
      this.targets.clear();
      for (const { item, ids } of groups)
        this.targets.set(this.dot(item, ids), { id: item.id, right: 0 });
    }
    for (const target of this.targets.values())
      target.right = this.lineEnd(target.id);
    this.positionPips();
  }
  private lastLine(id: string) {
    return Array.from(
      this.placements.passages.get(id)?.range.getClientRects() ?? [],
    ).at(-1);
  }
  private covered(id: string, x: number, y: number) {
    const words = this.placements.passages.get(id)?.range.endContainer;
    const top = document
      .elementsFromPoint(x, y)
      .find((node) => !node.id.startsWith("marginalia-"));
    for (
      let node = top;
      node && words && !node.contains(words);
      node = node.parentElement ?? undefined
    )
      if (/fixed|sticky/.test(getComputedStyle(node).position)) return true;
    return false;
  }
  private lineEnd(id: string) {
    const rect = this.lastLine(id);
    const end =
      this.placements.passages.get(id)?.range.endContainer.parentElement;
    const paragraph = end?.closest("p,li,figcaption,blockquote,pre,td") ?? end;
    if (!rect || !paragraph) return 0;
    const line = document.createRange();
    line.selectNodeContents(paragraph);
    let right = rect.right;
    for (const part of line.getClientRects())
      if (Math.abs(part.bottom - rect.bottom) < 7)
        right = Math.max(right, part.right);
    return right - rect.right;
  }
  private dot(item: AnchoredItem, ids: string[]) {
    const dark = this.geometry.theme === "dark";
    const family = item.look.kind === "margin" ? item.look.family : "pen";
    const button = element("button", "");
    button.type = "button";
    button.style.cssText =
      "position:absolute;pointer-events:auto;cursor:pointer;display:grid;place-items:center;background:none;border:0;padding:0;width:24px;height:24px";
    button.setAttribute(
      "aria-label",
      (ids.length > 1
        ? `${ids.length} notes`
        : {
            mark: "Your mark",
            margin: "Margin note",
            answer: "Kept answer",
            note: "Your note",
          }[item.look.kind]) +
        ", line about “" +
        item.anchor.text.split(/\s+/).slice(0, 5).join(" ") +
        "…”",
    );
    let current = 0;
    button.onclick = (event) => {
      if (!event.isTrusted) return;
      this.returnTo = button;
      this.open(ids[current++ % ids.length]!);
    };
    const dot = element("span", "", ids.length > 1 ? String(ids.length) : "");
    dot.style.cssText =
      "display:block;min-width:10px;height:10px;border-radius:12px;background:" +
      pipColors[family][dark ? 1 : 0] +
      (ids.length > 1
        ? ";font:600 11px/17px system-ui;height:17px;min-width:17px;color:" +
          (dark ? "#201d1b" : "white")
        : "");
    button.append(dot);
    this.pips.shadow.append(button);
    return button;
  }
  private positionPips() {
    const origin = this.pips.host.getBoundingClientRect();
    const placed: {
      button: HTMLElement;
      id: string;
      xs: number[];
      y: number;
    }[] = [];
    for (const [button, { id, right }] of this.targets) {
      const rect = this.lastLine(id);
      if (!rect) continue;
      const left = Math.min(viewportWidth() - 24, rect.right + right + 1);
      const y = rect.top + rect.height / 2;
      Object.assign(button.style, {
        left: `${(left - origin.left) / (origin.width / 100)}px`,
        top: `${(y - 12 - origin.top) / (origin.height / 100)}px`,
        transformOrigin: "top left",
        transform:
          "scale(" +
          1 / (origin.width / 100) +
          "," +
          1 / (origin.height / 100) +
          ")",
      });
      placed.push({ button, id, xs: [rect.right - 2, left + 12], y });
    }
    const hidden = placed.map(
      ({ id, xs, y }) =>
        y < 0 || y > innerHeight || xs.some((x) => this.covered(id, x, y)),
    );
    placed.forEach(({ button }, i) => {
      button.style.visibility = hidden[i] ? "hidden" : "visible";
    });
  }
  stop() {
    this.events.abort();
    this.unwatch();
    this.resize.disconnect();
    this.changes.disconnect();
    window.clearTimeout(this.settle);
    cancelAnimationFrame(this.scheduled);
    cancelAnimationFrame(this.scrollFrame);
    this.margin.stop();
    this.panel?.stop();
    this.pips.host.remove();
    this.placements.stop();
  }
}
