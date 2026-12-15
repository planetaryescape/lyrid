// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import NotesPage from "./page";

const counts = vi.hoisted(() => ({
  graphMounts: 0,
  listMounts: 0,
}));

vi.mock("@/components/notes-graph", async () => {
  const { useEffect } = await import("react");
  return {
    NotesGraph: ({
      toggle,
      active,
    }: {
      toggle: React.ReactNode;
      active?: boolean;
    }) => {
      useEffect(() => {
        counts.graphMounts += 1;
      }, []);
      return (
        <div data-testid="graph" data-active={String(active)}>
          <h1 tabIndex={-1}>Your notes</h1>
          {toggle}
        </div>
      );
    },
  };
});

vi.mock("@/components/notes-list", async () => {
  const { useEffect } = await import("react");
  return {
    NotesList: ({ active }: { active?: boolean }) => {
      useEffect(() => {
        counts.listMounts += 1;
      }, []);
      return (
        <div data-testid="list" data-active={String(active)}>
          List rows
        </div>
      );
    },
  };
});

let root: Root;
let host: HTMLElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  counts.graphMounts = 0;
  counts.listMounts = 0;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("NotesPage view switching", () => {
  it("preserves Map and List state across toggles without unmounting and marks hidden panels inert", async () => {
    await act(async () => root.render(<NotesPage />));
    expect(counts.graphMounts).toBe(1);
    expect(counts.listMounts).toBe(0);
    expect(host.querySelectorAll("main")).toHaveLength(1);

    const listButton = [...host.querySelectorAll("button")].find(
      (b) => b.textContent === "List",
    );
    if (!listButton) throw new Error("Missing List toggle");
    await act(async () => listButton.click());

    expect(counts.graphMounts).toBe(1);
    expect(counts.listMounts).toBe(1);
    expect(host.querySelectorAll("main")).toHaveLength(1);
    const graphPanel = host.querySelector(
      '[data-testid="graph"]',
    )?.parentElement;
    expect(graphPanel?.getAttribute("aria-hidden")).toBe("true");
    expect(graphPanel?.hasAttribute("inert")).toBe(true);
    expect(graphPanel?.className).toContain("notes-view-inactive");
    expect(
      host.querySelector('[data-testid="list"]')?.getAttribute("data-active"),
    ).toBe("true");
    expect(document.activeElement?.tagName).toBe("H1");

    const mapButton = [...host.querySelectorAll("button")].find(
      (b) => b.textContent === "Map" && !b.closest('[aria-hidden="true"]'),
    );
    if (!mapButton) throw new Error("Missing Map toggle");
    await act(async () => mapButton.click());

    expect(counts.graphMounts).toBe(1);
    expect(counts.listMounts).toBe(1);
    expect(graphPanel?.getAttribute("aria-hidden")).toBe("false");
    expect(graphPanel?.hasAttribute("inert")).toBe(false);
    expect(
      host.querySelector('[data-testid="list"]')?.getAttribute("data-active"),
    ).toBe("false");
    expect(document.activeElement).toBe(graphPanel?.querySelector("h1"));
    const listPanel = host
      .querySelector('[data-testid="list"]')
      ?.closest(".notes-view-inactive");
    expect(listPanel?.getAttribute("aria-hidden")).toBe("true");
    expect(listPanel?.hasAttribute("inert")).toBe(true);
  });
});
