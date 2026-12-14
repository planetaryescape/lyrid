// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OfflineStatusBanner } from "./offline-status-banner";

const status = vi.hoisted(() => ({
  isOfflineMode: true,
  pendingWrites: 0,
  syncedCount: 4,
  syncing: false,
}));
vi.mock("@/lib/offline/context", () => ({
  useOffline: () => ({ status: { ...status } }),
}));
vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

let host: HTMLDivElement;
let root: Root;
const show = () => act(async () => root.render(<OfflineStatusBanner />));

beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
});

it("clears the page after a moment and returns when a change is queued", async () => {
  await show();
  expect(host.textContent).toBe("Offline · Reading from 4 synced items");

  await act(async () => vi.advanceTimersByTime(10_000));
  expect(host.textContent).toBe("");

  status.pendingWrites = 1;
  await show();
  expect(host.textContent).toBe("Offline · 1 change queued to sync");
});
