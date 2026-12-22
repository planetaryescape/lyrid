// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ReadersPage from "./page";

const mocks = vi.hoisted(() => ({
  setStatus: vi.fn(),
}));

vi.mock("@lyrid/backend/convex/_generated/api", () => ({
  api: new Proxy(
    {},
    {
      get: (_, ns) =>
        new Proxy({}, { get: (_t, fn) => `${String(ns)}.${String(fn)}` }),
    },
  ),
}));
vi.mock("convex/react", () => ({
  useQuery: (ref: unknown) => {
    if (ref === "auth.currentReader") return { isOwner: true };
    if (ref === "readers.list")
      return [
        {
          _id: "u1",
          email: "bo@example.com",
          name: null,
          status: "active",
          deleting: false,
          createdAt: 0,
        },
      ];
    return undefined;
  },
  useMutation: (ref: unknown) => {
    if (ref === "readers.setStatus") return mocks.setStatus;
    return vi.fn();
  },
}));

let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById("root")!);
  mocks.setStatus.mockReset().mockResolvedValue(null);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

const button = (name: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent === name);

describe("Readers page", () => {
  it("lists readers without requests or invites", async () => {
    await act(async () => root.render(<ReadersPage />));
    expect(document.body.textContent).toContain("bo@example.com");
    expect(document.body.textContent).not.toMatch(/request|invite|approve/i);
  });

  it("disables a reader only after the in-place confirm, and Keep cancels", async () => {
    await act(async () => root.render(<ReadersPage />));
    await act(async () => button("Disable")?.click());
    expect(document.body.textContent).toContain(
      "Disable bo@example.com? They're signed out everywhere",
    );
    await act(async () => button("Keep")?.click());
    expect(mocks.setStatus).not.toHaveBeenCalled();

    await act(async () => button("Disable")?.click());
    // The confirm's Disable sits beside its Keep, not the row's own button
    const confirmDisable = [
      ...(button("Keep")?.parentElement?.querySelectorAll("button") ?? []),
    ].find((b) => b.textContent === "Disable");
    await act(async () => confirmDisable?.click());
    expect(mocks.setStatus).toHaveBeenCalledWith({
      readerId: "u1",
      status: "disabled",
    });
  });
});
