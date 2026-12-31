import { HELLO, type ToFrame, type ToPage, type View } from "../bridge";

export function parseFrameHash(hash: string): { view: View; key: string } {
  const params = new URLSearchParams(
    hash.startsWith("#") ? hash.slice(1) : hash,
  );
  const view: View = params.get("view") === "panel" ? "panel" : "margin";
  const key = params.get("key") ?? "";
  return { view, key };
}

type FrameListener = (message: ToFrame) => void;
type ConnectListener = () => void;

let activePort: MessagePort | null = null;
let frameListener: FrameListener | null = null;
let connectListener: ConnectListener | null = null;
const pendingMessages: ToFrame[] = [];
let started = false;

export function startBridgeHandshake(): void {
  if (started || typeof window === "undefined") return;
  started = true;
  const { key } = parseFrameHash(window.location.hash);
  if (!key) return;
  const onMessage = (event: MessageEvent) => {
    if (
      event.source !== window.parent ||
      event.data?.type !== HELLO ||
      typeof event.data?.key !== "string" ||
      event.data.key !== key ||
      !event.ports[0]
    ) {
      return;
    }
    window.removeEventListener("message", onMessage);
    const port = event.ports[0];
    activePort = port;
    port.onmessage = (portEvent: MessageEvent<ToFrame>) => {
      const msg = portEvent.data;
      if (!msg || typeof msg !== "object") return;
      if (frameListener) {
        frameListener(msg);
      } else {
        pendingMessages.push(msg);
      }
    };
    port.start?.();
    port.postMessage({ type: "ready" } satisfies ToPage);
    connectListener?.();
  };
  window.addEventListener("message", onMessage);
}

export function subscribeBridge(
  onConnect: ConnectListener,
  onMessage: FrameListener,
): () => void {
  startBridgeHandshake();
  connectListener = onConnect;
  frameListener = onMessage;
  if (activePort) {
    onConnect();
  }
  while (pendingMessages.length > 0) {
    const next = pendingMessages.shift();
    if (next) onMessage(next);
  }
  return () => {
    if (connectListener === onConnect) connectListener = null;
    if (frameListener === onMessage) frameListener = null;
  };
}

export function sendToPage(message: ToPage): void {
  activePort?.postMessage(message);
}
