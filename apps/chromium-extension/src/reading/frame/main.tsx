import { createRoot } from "react-dom/client";
import { App } from "./App";
import { startBridgeHandshake } from "./bridge-client";

startBridgeHandshake();

const rootElement = document.getElementById("root");
if (rootElement) {
  createRoot(rootElement).render(<App />);
}
