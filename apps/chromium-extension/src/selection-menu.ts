import { css, element, icon, type paths } from "./paper";

type Action = { text: string; glyph?: keyof typeof paths; run: () => void };
const extra = `
.card { padding: 5px; border-radius: 13px; display:flex; align-items:center; flex-wrap:wrap; gap:2px; max-height:calc(100dvh - 16px); }
.card button { font-size: 14px; white-space: nowrap; gap: 7px; padding-inline: 11px; }
.card button + button { position:relative; }
.card button + button::before { position: absolute; left: -2px; height:16px; width:1px; background: var(--rule); content:""; }
.card button:hover { background: var(--wash); }
.card button svg, .status svg { color: var(--accent); }
.card .highlight svg { color: #99701d; }
.status { display: flex; align-items: center; gap: 7px; padding: 6px 11px; max-width: 270px; color:var(--soft); font-size:13px; }
.status + button { margin-left:auto; }
.card.editor { width: min(372px,100vw - 24px); padding: 0; border-radius: 17px; overflow: hidden; }
iframe { display:block; border:0; background:var(--paper); width:100%; height: 273px; max-height:calc(100dvh - 20px); }
@media (prefers-color-scheme:dark) { .card .highlight svg { color:#f5d787; } }
`;

export class SelectionMenu {
  private readonly host = element("div", "");
  private readonly panel = element("div", "card");
  private readonly observer = new ResizeObserver(() => this.place());
  private readonly shadow = this.host.attachShadow({ mode: "closed" });
  private port?: MessagePort;
  private timeout?: number;
  private ready = false;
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

  get editing() {
    return this.panel.classList.contains("editor");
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
      !this.editing &&
      (rect.bottom < top ||
        rect.top > bottom ||
        !this.range.commonAncestorContainer.isConnected)
    ) {
      this.close();
      return;
    }
    const size = this.host.getBoundingClientRect();
    const above = rect.top - size.height - 10;
    const below = rect.bottom + 10;
    const fitsAbove = above >= top;
    const fitsBelow = below + size.height <= bottom;
    const y = fitsAbove && (!this.editing || !fitsBelow) ? above : below;
    const x = rect.left + (rect.width - size.width) / 2;
    this.host.style.setProperty(
      "left",
      `${Math.round(Math.max(left, Math.min(right - size.width, x)))}px`,
      "important",
    );
    this.host.style.setProperty(
      "top",
      `${Math.round(Math.max(top, Math.min(bottom - size.height, y)))}px`,
      "important",
    );
  }

  show(actions: Action[], status?: string, successful = false) {
    if (!this.visible) return;
    this.finishEditor();
    this.panel.className = "card";
    this.panel.setAttribute("role", "group");
    this.panel.setAttribute("aria-label", "Marginalia");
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
      if (action.glyph) button.prepend(icon(action.glyph));
      button.addEventListener("mousedown", (e) => e.preventDefault());
      button.addEventListener("click", (event) => {
        if (event.isTrusted && button.isConnected) action.run();
      });
      this.panel.append(button);
    }
    this.place();
  }

  edit(
    quote: string,
    write: (note: string) => Promise<void>,
    blocked: () => void,
  ) {
    const frame = element("iframe", "");
    frame.title = "Add a note in Marginalia";
    frame.referrerPolicy = "no-referrer";
    const url = new URL(chrome.runtime.getURL("note.html"));
    const key = Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) =>
      n.toString(16).padStart(8, "0"),
    ).join("");
    url.hash = key;
    const channel = new MessageChannel();
    this.port = channel.port1;
    this.port.onmessage = (event: MessageEvent) => {
      if (!this.visible || channel.port1 !== this.port) return;
      const payload = event.data;
      if (payload?.type === "size" && Number.isFinite(payload.height)) {
        this.ready = true;
        window.clearTimeout(this.timeout);
        frame.style.height = `${Math.min(520, Math.max(180, payload.height))}px`;
        this.place();
      } else if (payload?.type === "cancel") this.close();
      else if (
        payload?.type === "write" &&
        typeof payload.note === "string" &&
        payload.note.trim()
      ) {
        void write(payload.note);
      }
    };
    frame.addEventListener(
      "load",
      () => {
        if (!this.visible || this.port !== channel.port1) return;
        frame.contentWindow?.postMessage(
          { type: "marginalia-note", key, passage: quote },
          url.origin,
          [channel.port2],
        );
      },
      { once: true },
    );
    frame.src = url.href;
    this.panel.className = "card editor";
    this.panel.setAttribute("role", "dialog");
    this.panel.setAttribute("aria-label", "Your note");
    this.panel.replaceChildren(frame);
    this.place();
    this.timeout = window.setTimeout(() => {
      if (!this.ready && this.visible) blocked();
    }, 5000);
  }
  fail(message: string) {
    this.port?.postMessage({ type: "failed", message });
  }

  private finishEditor() {
    window.clearTimeout(this.timeout);
    this.port?.close();
    this.port = undefined;
    this.ready = false;
  }

  close() {
    if (this.events.signal.aborted) return;
    this.events.abort();
    this.observer.disconnect();
    this.finishEditor();
    this.host.remove();
    this.onClose();
  }
}
