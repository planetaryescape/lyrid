// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ShareArticleDialog } from "./share-article-dialog";

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  stop: vi.fn(),
  links: {} as unknown,
}));
vi.mock("convex/react", () => ({
  useQuery: () => mocks.links,
  useMutation: (name: "create" | "stop") => mocks[name],
}));
vi.mock("@lyrid/backend/convex/_generated/api", () => ({
  api: { shares: { mine: "mine", create: "create", stop: "stop" } },
}));

const none = { everything: null, margin: null, text: null };
const writeText = vi.fn();
let root: Root;

const render = () =>
  act(async () =>
    root.render(
      <ShareArticleDialog
        articleId={"a1" as never}
        title="A post"
        onClose={vi.fn()}
      />,
    ),
  );
const button = (name: string) => {
  const found = [...document.querySelectorAll("button")].find(
    (b) => b.textContent === name,
  );
  if (!found) throw new Error(`No button named ${name}`);
  return found;
};
const press = (name: string) => act(async () => button(name).click());
const choose = (level: string) =>
  act(async () =>
    document.querySelector<HTMLInputElement>(`input[value=${level}]`)?.click(),
  );
const text = () => document.body.textContent ?? "";
const address = () =>
  document.querySelector<HTMLInputElement>('[aria-label="Share link"]')?.value;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById("root") as HTMLElement);
  mocks.links = none;
  mocks.create.mockReset().mockResolvedValue("new-token");
  mocks.stop.mockReset().mockResolvedValue(null);
  writeText.mockReset().mockResolvedValue(undefined);
  vi.spyOn(navigator.clipboard, "writeText").mockImplementation(writeText);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("leaves the reader's own notes out unless they choose them", async () => {
  await render();
  expect(address()).toBeUndefined();
  await press("Create and copy link");
  expect(mocks.create).toHaveBeenCalledWith({
    articleId: "a1",
    level: "margin",
  });
  expect(writeText).toHaveBeenCalledWith(`${location.origin}/shared/new-token`);
  expect(text()).toContain("Link copied.");
});

it("says that margin notes can quote other notes before it shares them", async () => {
  await render();
  expect(text()).not.toContain("can quote your other notes");
  await choose("everything");
  expect(text()).toContain("can quote your other notes");
  await press("Create and copy link");
  expect(mocks.create).toHaveBeenCalledWith({
    articleId: "a1",
    level: "everything",
  });
});

it("copies the link that is on and does not make a second one", async () => {
  mocks.links = { ...none, text: "old-token" };
  await render();
  await choose("text");
  expect(address()).toBe(`${location.origin}/shared/old-token`);
  await press("Copy link");
  expect(mocks.create).not.toHaveBeenCalled();
  expect(writeText).toHaveBeenCalledWith(`${location.origin}/shared/old-token`);
});

it("turns off only the chosen link", async () => {
  mocks.links = { everything: "a", margin: "b", text: null };
  await render();
  await press("Turn link off");
  expect(mocks.stop).toHaveBeenCalledExactlyOnceWith({
    articleId: "a1",
    level: "margin",
  });
  expect(text()).toContain("The link is off.");
});

it("reports a link that was not made", async () => {
  mocks.create.mockRejectedValueOnce(new Error("Network"));
  await render();
  await press("Create and copy link");
  expect(document.querySelector("[role=alert]")?.textContent).toBe(
    "Couldn’t make the link. Try again.",
  );
  expect(writeText).not.toHaveBeenCalled();
});

it("offers no link for an article without text", async () => {
  mocks.links = null;
  await render();
  expect(text()).toContain("This article has no text to share yet.");
  expect(() => button("Create and copy link")).toThrow();
});
