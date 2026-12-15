// @vitest-environment happy-dom
import { ConvexProvider, ConvexReactClient } from "convex/react";
import { getFunctionName } from "convex/server";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ReadingListImport } from "./reading-list-import";

const calls = {
  status: { connected: true, enabled: true, oauth: true, personal: false },
  page: vi.fn(),
  folders: vi.fn(),
  save: vi.fn(),
};

function readingListClient() {
  const client = new ConvexReactClient("https://fixture.convex.cloud", {
    unsavedChangesWarning: false,
  });
  vi.spyOn(client, "watchQuery").mockImplementation((...[ref]) => {
    expect(getFunctionName(ref)).toBe("instapaper:status");
    return {
      onUpdate: () => () => undefined,
      localQueryResult: () => calls.status,
      localQueryLogs: () => undefined,
      journal: () => undefined,
    };
  });
  vi.spyOn(client, "action").mockImplementation(async (...[ref, args]) => {
    const path = getFunctionName(ref);
    if (path === "instapaper:folders") return calls.folders(args);
    expect(path).toBe("instapaper:page");
    return calls.page(args);
  });
  vi.spyOn(client, "mutation").mockImplementation(async (...[ref, args]) => {
    expect(getFunctionName(ref)).toBe("readingList:importBatch");
    return calls.save(args);
  });
  return client;
}

let client: ConvexReactClient;
let root: Root;
let host: HTMLDivElement;
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.resetAllMocks();
  calls.status.connected = true;
  calls.save.mockResolvedValue({ added: 1, existing: 0, skipped: 0 });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  client = readingListClient();
  await render("web");
});
afterEach(async () => {
  await act(async () => root.unmount());
  await client.close();
  host.remove();
  vi.unstubAllGlobals();
});
async function render(key: string) {
  await act(async () =>
    root.render(
      <ConvexProvider client={client}>
        <ReadingListImport key={key} />
      </ConvexProvider>,
    ),
  );
}

async function click(label: string) {
  const button = Array.from(host.querySelectorAll("button")).find(
    (item) => item.textContent.trim() === label,
  );
  if (!button) throw new Error(`Missing button ${label}`);
  await act(async () => button.click());
}

it("opens the account in the system browser before starting Instapaper sign-in on iOS", async () => {
  vi.stubGlobal("webkit", {
    messageHandlers: { readingAccount: { postMessage: vi.fn() } },
  });
  calls.status.connected = false;
  await render("native");
  const link = host.querySelector('a[href="/feeds?section=reading-lists"]');
  expect(link?.getAttribute("target")).toBe("_blank");
  expect(link?.textContent).toContain("Connect Instapaper in your browser");
  expect(host.textContent).not.toContain("Sign in with Instapaper");
  expect(calls.page).not.toHaveBeenCalled();
});

it("only requests folders when asked and saves the active links after preview", async () => {
  calls.folders.mockResolvedValue([{ id: 93, title: "On the ferry" }]);
  calls.page.mockResolvedValue({
    total: 2,
    entries: [
      { url: "https://example.org/river", title: "River" },
      { url: "https://example.org/boat", title: "Boat", archived: true },
    ],
  });
  expect(calls.folders).not.toHaveBeenCalled();
  await click("Show folders");
  const select = host.querySelector("select");
  if (!select) throw new Error("Missing Instapaper lists");
  await act(async () => {
    select.value = "93";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await click("Preview list");
  expect(calls.page).toHaveBeenCalledWith({ offset: 0, section: 93 });
  expect(calls.save).not.toHaveBeenCalled();
  await click("Save 1 link");
  expect(calls.save).toHaveBeenCalledWith({
    source: "Instapaper",
    entries: [
      expect.objectContaining({ title: "River", folder: "On the ferry" }),
    ],
  });
  expect(host.querySelector('a[href="/library?shelf=saved"]')).not.toBeNull();
});

it("reads past a stale total and stops on a short page", async () => {
  const entries = Array.from({ length: 100 }, (_, index) => ({
    url: `https://example.org/a${index}`,
  }));
  calls.page
    .mockResolvedValueOnce({ total: 100, entries })
    .mockResolvedValueOnce({
      total: 850,
      entries: [{ url: "https://example.org/last" }],
    });
  await click("Preview list");
  expect(calls.page).toHaveBeenCalledTimes(2);
  expect(calls.page).toHaveBeenLastCalledWith({ offset: 100, section: "home" });
  expect(host.textContent).toContain("Save 101 links");
});

it("stops an unfinished preview without offering to continue a save", async () => {
  const page = Promise.withResolvers<{ entries: { url: string }[] }>();
  calls.page.mockReturnValue(page.promise);
  await click("Preview list");
  await click("Stop");
  await act(async () =>
    page.resolve({ entries: [{ url: "https://example.org/old" }] }),
  );
  expect(host.textContent).toContain("Preview stopped");
  expect(host.textContent).not.toContain("continue");
  expect(host.textContent).toContain("Preview list");
  expect(calls.save).not.toHaveBeenCalled();
});

it("stops at a batch boundary and continues with the next link", async () => {
  const entries = Array.from({ length: 9 }, (_, index) => ({
    url: `https://example.org/item-${index}`,
  }));
  const saved = Promise.withResolvers<{
    added: number;
    existing: number;
    skipped: number;
  }>();
  calls.page.mockResolvedValue({ entries });
  calls.save.mockReturnValueOnce(saved.promise);
  await click("Preview list");
  await click("Save 9 links");
  await click("Stop");
  await act(async () => saved.resolve({ added: 8, existing: 0, skipped: 0 }));
  expect(host.textContent).toContain("8 of 9");
  expect(calls.save).toHaveBeenCalledTimes(1);
  await click("Continue import");
  expect(calls.save).toHaveBeenCalledTimes(2);
  expect(calls.save).toHaveBeenLastCalledWith({
    source: "Instapaper",
    entries: [expect.objectContaining(entries[8])],
  });
  expect(host.textContent).toContain("Finished · 9 added");
  await click("Done");
  await click("Preview list");
  expect(host.textContent).toContain("Save 9 links");
  expect(host.textContent).not.toContain("Finished");
});

it("shows no new downloads when the link already exists", async () => {
  calls.page.mockResolvedValue({
    total: 1,
    entries: [{ url: "https://example.org/old" }],
  });
  calls.save.mockResolvedValue({ added: 0, existing: 1, skipped: 0 });
  await click("Preview list");
  await click("Save 1 link");
  expect(host.textContent).toContain("1 already in your library");
  expect(host.textContent).not.toContain("fetching");
  expect(host.querySelector('a[href="/library?shelf=saved"]')).toBeNull();
});

it("leaves Home available if fetching folders fails", async () => {
  calls.folders.mockRejectedValue(new Error("unavailable"));
  calls.page.mockResolvedValue({
    total: 1,
    entries: [{ url: "https://example.org/title" }],
  });
  await click("Show folders");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Home");
  await click("Preview list");
  expect(calls.page).toHaveBeenCalledWith({ offset: 0, section: "home" });
  expect(host.textContent).toContain("Save 1 link");
});
