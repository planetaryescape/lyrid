import { element, icon } from "../paper";
import { overlay } from "./frame-host";
import { viewportWidth } from "./layout";
import type { Theme } from "./page-theme";

export class Edge {
  private readonly root = overlay("reading-tab", "fixed");
  readonly button = element("button", "");
  private position = 0.5;
  private drag?: { start: number; offset: number };
  private dragged = false;
  constructor(open: () => void, signal: AbortSignal) {
    const { button } = this;
    const style = element("style", "");
    style.textContent = `
    button{position:absolute;pointer-events:auto;display:none;place-items:center;border:1px solid #80766750;background:#fcfaf6;color:#61584f;width:28px;height:48px;border-radius:12px 0 0 12px;opacity:.72;cursor:pointer;touch-action:none;box-shadow:0 2px 8px #0001}
    button.dark{background:#282421;color:#e9e1da}
    button:hover,button:focus-visible{opacity:1}
    button:focus-visible{outline:2px solid #6189de;outline-offset:-3px}
    svg{width:17px}
    @media print{button{display:none!important}}
   `;
    button.type = "button";
    button.title = "Open Lyrid";
    button.setAttribute("aria-label", button.title);
    button.setAttribute("aria-expanded", "false");
    button.append(icon("library"));
    this.root.shadow.append(style, button);
    button.onpointerdown = (event) => {
      if (!event.isTrusted || event.button !== 0) return;
      button.setPointerCapture(event.pointerId);
      this.drag = {
        start: event.clientY,
        offset: event.clientY - button.getBoundingClientRect().top,
      };
      this.dragged = false;
    };
    button.onpointermove = (event) => {
      if (!event.isTrusted || !this.drag) return;
      if (!this.dragged && Math.abs(event.clientY - this.drag.start) < 4)
        return;
      this.dragged = true;
      this.position = Math.max(
        0,
        Math.min(
          1,
          (event.clientY - this.drag.offset) / Math.max(1, innerHeight - 48),
        ),
      );
      this.place();
    };
    button.onlostpointercapture = () => {
      this.drag = undefined;
      if (this.dragged)
        void chrome.runtime
          .sendMessage({ type: "readingPreferences", position: this.position })
          .catch(() => {});
    };
    button.onclick = (event) => {
      if (event.isTrusted && (!this.dragged || !event.detail)) open();
    };
    document.addEventListener("fullscreenchange", () => this.place(), {
      signal,
    });
    signal.addEventListener("abort", () => this.root.host.remove());
  }
  restore(position: number) {
    if (!this.dragged) {
      this.position = position;
      this.place();
    }
  }
  place(theme?: Theme) {
    if (theme) this.button.classList.toggle("dark", theme === "dark");
    const rect = this.root.host.getBoundingClientRect();
    Object.assign(this.button.style, {
      display: document.fullscreenElement ? "none" : "grid",
      left: `${(viewportWidth() - 28 - rect.left) / (rect.width / 100)}px`,
      top:
        ((innerHeight - 48) * this.position - rect.top) / (rect.height / 100) +
        "px",
      transformOrigin: "top left",
      transform: `scale(${1 / (rect.width / 100)},${1 / (rect.height / 100)})`,
    });
  }
}
