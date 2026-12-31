import { element } from "../paper";
import {
  type FrameKeyReply,
  type FrameKeyRequest,
  HELLO,
  type Hello,
  type ToFrame,
  type ToPage,
  type View,
} from "./bridge";

export function overlay(id: string, position: "absolute" | "fixed") {
  const host = element("div", "");
  host.id = `marginalia-${id}`;
  host.style.cssText =
    "all:initial!important;display:block!important;position:" +
    position +
    "!important;top:0!important;left:0!important;width:100px!important;height:100px!important;overflow:visible!important;pointer-events:none!important;z-index:2147483645!important;";
  const shadow = host.attachShadow({ mode: "closed" });
  const style = element("style", "");
  style.textContent =
    "@media print { :host, :host * {display:none!important} }";
  shadow.append(style);
  document.documentElement.append(host);
  return { host, shadow };
}

export class FrameHost {
  readonly frame = element("iframe", "");
  readonly root;
  private readonly channel = new MessageChannel();
  private readonly timer: number;
  private ready = false;
  private requested = false;
  private failed = false;
  private queue: ToFrame[] = [];
  constructor(
    readonly view: View,
    receive: (message: ToPage) => void,
    private readonly unavailable: () => void,
  ) {
    this.root = overlay(
      `reading-${view}`,
      view === "panel" ? "fixed" : "absolute",
    );
    const { frame, channel } = this;
    frame.title =
      view === "margin" ? "Lyrid margin notes" : "Lyrid reading panel";
    frame.referrerPolicy = "no-referrer";
    frame.style.cssText =
      "position:absolute;display:block;pointer-events:auto;border:0;background:transparent;color-scheme:normal;visibility:hidden;clip-path:inset(100%);";
    channel.port1.onmessage = (event: MessageEvent<ToPage>) => {
      if (!this.root.host.isConnected || this.failed) return;
      if (event.data.type === "ready") {
        window.clearTimeout(this.timer);
        this.ready = true;
        for (const message of this.queue) this.send(message);
        this.queue = [];
      }
      receive(event.data);
    };
    this.timer = window.setTimeout(() => this.fail(), 5000);
    void this.connect().catch(() => this.fail());
  }
  private async connect() {
    const request: FrameKeyRequest = { type: "readingFrame", view: this.view };
    const reply: FrameKeyReply = await chrome.runtime.sendMessage(request);
    if (!reply?.ok) return this.fail();
    if (this.failed || !this.root.host.isConnected) return;
    const url = new URL(chrome.runtime.getURL("reading.html"));
    url.hash = new URLSearchParams({
      view: this.view,
      key: reply.key,
    }).toString();
    this.frame.addEventListener(
      "load",
      () => {
        if (!this.root.host.isConnected || this.failed) return;
        const hello: Hello = { type: HELLO, key: reply.key };
        this.frame.contentWindow?.postMessage(hello, url.origin, [
          this.channel.port2,
        ]);
      },
      { once: true },
    );
    this.frame.src = url.href;
    this.root.shadow.append(this.frame);
  }
  private fail() {
    if (this.failed) return;
    this.failed = true;
    window.clearTimeout(this.timer);
    this.channel.port1.close();
    this.frame.remove();
    this.queue = [];
    if (this.requested) this.unavailable();
  }
  send(message: ToFrame) {
    const action = ["open", "start", "showTab"].includes(message.type);
    if (action) this.requested = true;
    if (this.failed) {
      if (action) this.unavailable();
      return;
    }
    if (action && !this.root.host.isConnected) return this.fail();
    if (this.ready) this.channel.port1.postMessage(message);
    else {
      this.queue = this.queue.filter((item) => item.type !== message.type);
      this.queue.push(message);
    }
  }
  position(
    x: number,
    y: number,
    width: number,
    height: number,
    fixed: boolean,
  ) {
    const { host } = this.root;
    const style = host.style;
    const position = fixed ? "fixed" : "absolute";
    if (style.position !== position)
      style.setProperty("position", position, "important");
    const origin = host.getBoundingClientRect();
    Object.assign(this.frame.style, {
      left: `${(x - origin.left) / (origin.width / 100)}px`,
      top: `${(y - origin.top) / (origin.height / 100)}px`,
      width: `${width}px`,
      height: `${height}px`,
      transformOrigin: "top left",
      transform:
        "scale(" +
        1 / (origin.width / 100) +
        "," +
        1 / (origin.height / 100) +
        ")",
    });
  }
  stop() {
    window.clearTimeout(this.timer);
    this.channel.port1.close();
    this.root.host.remove();
  }
}
