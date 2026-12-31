import type { MarkColor } from "@lyrid/capture/reading";
import { css, element, icon, type paths } from "./paper";
import { ink, pen } from "./reading/ink";
import { placeFixed } from "./reading/layout";
import { pageTheme, type Theme } from "./reading/page-theme";

export type Action = {
  palette?: () => void;
  color?: MarkColor;
  swatch?: boolean;
  key?: string;
  text: string;
  glyph?: keyof typeof paths;
  run: () => void;
};
const extra = `
.card { padding: 5px; border-radius: 13px; display:flex; align-items:center; flex-wrap:wrap; gap:2px; max-height:calc(100dvh - 16px); }
.card button { font-size: 14px; white-space: nowrap; gap: 7px; padding-inline: 11px; }

.card button:hover{background:var(--wash)}
.card button svg,.status svg{color:var(--accent)}
.card .highlight svg:first-child{color:var(--ink);background:var(--color);border-radius:4px}
.card .highlight svg:last-child:not(:first-child){width:12px;margin-left:1px}
.card .more,.card .back{padding-inline:7px}
.card .swatch{width:32px;padding:5px}
.swatch i{width:19px;height:19px;border-radius:50%;background:var(--color);box-shadow:inset 0 0 0 1px var(--rule)}
.swatch i.pen{height:4px;border-radius:3px}
.status{display:flex;align-items:center;gap:7px;padding:6px 10px;max-width:265px;color:var(--soft);font-size:13px}
@media(max-width:660px){.card button{padding-inline:6px;gap:4px;font-size:13px}}
@media(max-width:479px){.card button.compact{width:34px;font-size:0;gap:0}.card button.highlight.compact{width:50px;padding-inline:3px;justify-content:space-between}}
`;
export class SelectionMenu {
  private readonly host = element("div", "");
  private readonly panel = element("div", "card");
  private readonly observer = new ResizeObserver(() => this.place());
  private readonly shadow = this.host.attachShadow({ mode: "closed" });
  private shortcuts = new Map<string, () => void>();
  private theme = pageTheme();
  setTheme(theme: Theme) {
    this.theme = theme;
    this.panel.classList.toggle("dark", theme === "dark");
    for (const button of this.panel.querySelectorAll<HTMLElement>(
      "[data-color]",
    )) {
      const color = button.dataset.color as MarkColor;
      button.style.setProperty("--color", ink[color][theme === "dark" ? 1 : 0]);
    }
  }
  bind(key: string, run: () => void) {
    this.shortcuts.set(key, run);
  }
  shortcut(key: string) {
    const run = this.shortcuts.get(key);
    if (!run) return false;
    run();
    return true;
  }
  awaitingSelection = false;
  private readonly events = new AbortController();

  constructor(
    private readonly range: Range,
    private readonly onClose: () => void,
  ) {
    this.host.id = "marginalia-reading-tools";
    this.host.style.cssText =
      "all:initial!important;position:fixed!important;z-index:2147483647!important;display:block!important;width:max-content!important;max-width:calc(100vw - 24px)!important;left:12px!important;top:8px!important;";
    const style = element("style", "");
    style.textContent = css + extra;
    this.shadow.append(style, this.panel);
    document.documentElement.append(this.host);
    this.observer.observe(this.host);
    const opts = { capture: true, passive: true, signal: this.events.signal };
    const reposition = () => this.place();
    window.addEventListener("resize", reposition, opts);
    window.addEventListener("scroll", reposition, opts);
    window.visualViewport?.addEventListener("resize", reposition, opts);
    window.visualViewport?.addEventListener("scroll", reposition, opts);
  }

  get visible() {
    return this.host.isConnected;
  }
  get focused() {
    return !!this.shadow.activeElement;
  }
  contains(event: Event) {
    return event.composedPath().includes(this.host);
  }
  focus() {
    this.panel.querySelector("button")?.focus({ preventScroll: true });
  }

  private place() {
    if (!this.visible) return;
    const view = window.visualViewport;
    const top = (view?.offsetTop ?? 0) + 8;
    const left = (view?.offsetLeft ?? 0) + 12;
    const bottom = top + (view?.height ?? innerHeight) - 16;
    const right = left + (view?.width ?? innerWidth) - 24;
    const rect = this.range.getBoundingClientRect();
    if (
      rect.bottom < top ||
      rect.top > bottom ||
      !this.range.commonAncestorContainer.isConnected
    ) {
      this.close();
      return;
    }
    const size = this.host.getBoundingClientRect();
    const above = rect.top - size.height - 10;
    const below = rect.bottom + 10;
    const fitsAbove = above >= top;

    const y = fitsAbove ? above : below;
    const x = rect.left + (rect.width - size.width) / 2;
    placeFixed(
      this.host,
      Math.round(Math.max(left, Math.min(right - size.width, x))),
      Math.round(Math.max(top, Math.min(bottom - size.height, y))),
    );
  }
  show(actions: Action[], status?: string, successful = false) {
    if (!this.visible) return;
    this.shortcuts.clear();
    this.panel.className = "card";
    this.panel.setAttribute("role", "group");
    this.panel.setAttribute("aria-label", "Lyrid");
    this.panel.replaceChildren();
    if (status) {
      const text = element("span", "status", status);
      text.setAttribute("role", "status");
      if (successful) text.prepend(icon("check"));
      this.panel.append(text);
    }
    for (const action of actions) {
      const button = element("button", action.glyph ?? "", action.text);
      button.type = "button";

      button.title =
        action.text + (action.key ? ` (${action.key.toUpperCase()})` : "");
      button.setAttribute("aria-label", action.text);
      if (action.key) {
        this.shortcuts.set(action.key, action.run);
        button.setAttribute("aria-keyshortcuts", action.key);
      }
      if (action.color) button.dataset.color = action.color;
      if (action.swatch && action.color) {
        button.className = "swatch";
        button.replaceChildren(element("i", pen(action.color) ? "pen" : ""));
      } else if (action.glyph) {
        if (["caret", "back"].includes(action.glyph)) button.textContent = "";
        if (action.glyph !== "link") button.classList.add("compact");
        button.prepend(icon(action.glyph));
      }
      if (action.palette) {
        const palette = action.palette;
        button.append(icon("caret"));
        button.setAttribute("aria-haspopup", "true");
        button.title += " · Down arrow for colours";
        button.addEventListener("keydown", (event) => {
          if (event.isTrusted && event.key === "ArrowDown") {
            event.preventDefault();
            palette();
            this.focus();
          }
        });
      }
      button.addEventListener("mousedown", (e) => e.preventDefault());
      button.addEventListener("click", (event) => {
        if (!event.isTrusted || !button.isConnected) return;
        if (
          action.palette &&
          event.detail &&
          event.clientX > button.getBoundingClientRect().right - 24
        )
          action.palette();
        else action.run();
      });
      this.panel.append(button);
    }
    this.setTheme(this.theme);
    this.place();
  }

  close() {
    if (this.events.signal.aborted) return;
    this.events.abort();
    this.observer.disconnect();

    this.host.remove();
    this.onClose();
  }
}
