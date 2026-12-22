// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({
  capabilities: undefined as { text: boolean } | undefined,
  native: false,
}));
vi.mock("convex/react", () => ({ useQuery: () => fixture.capabilities }));
vi.mock("@/lib/ios-reader", () => ({
  useNativeReader: () => fixture.native,
}));

const { useAiServiceNotice } = await import("./ai-service-notice");

function Reader() {
  return <main>{useAiServiceNotice()}</main>;
}

describe("the notice for a reader with no AI service", () => {
  let host: HTMLDivElement;
  let root: Root;
  const open = () => {
    root = createRoot(host);
    act(() => root.render(<Reader />));
  };

  beforeEach(() => {
    const kept = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => kept.set(key, value),
    });
    fixture.capabilities = { text: false };
    fixture.native = false;
    host = document.createElement("div");
    document.body.append(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  it("says what is missing and links to the settings", () => {
    open();
    expect(host.textContent).toContain("No AI service is connected");
    expect(host.querySelector("a")?.getAttribute("href")).toBe(
      "/account/services#ai-providers",
    );
  });

  it("stays away for good once the reader puts it away", () => {
    open();
    act(() => host.querySelector("button")?.click());
    expect(host.textContent).toBe("");
    act(() => root.unmount());
    open();
    expect(host.textContent).toBe("");
  });

  it("is silent while loading, with a service, and in the iPhone app", () => {
    fixture.capabilities = undefined;
    open();
    expect(host.textContent).toBe("");
    act(() => root.unmount());
    fixture.capabilities = { text: true };
    open();
    expect(host.textContent).toBe("");
    act(() => root.unmount());
    fixture.capabilities = { text: false };
    fixture.native = true;
    open();
    expect(host.textContent).toBe("");
  });
});
