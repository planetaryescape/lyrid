// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ShareArticleDialog } from "./share-article-dialog";

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  stop: vi.fn(),
  allow: vi.fn(),
  links: {} as unknown,
  unchecked: [] as unknown[],
}));
vi.mock("convex/react", () => ({
  useQuery: (name: string) => (name === "links" ? mocks.links : null),
  usePaginatedQuery: () => ({
    results: mocks.unchecked,
    status: "Exhausted",
    loadMore: vi.fn(),
  }),
  useMutation: (name: "create" | "stop" | "allow") => mocks[name],
}));
vi.mock("@lyrid/backend/convex/_generated/api", () => ({
  api: {
    shares: {
      links: "links",
      create: "create",
      stop: "stop",
      allow: "allow",
      unchecked: "unchecked",
      uncheckedQuestion: "uncheckedQuestion",
    },
  },
}));

const none = {
  kind: "article",
  everything: null,
  margin: null,
  text: null,
};
const on = (token: string, fullText = false) => ({
  token,
  fullText,
  takenDown: false,
});
const tick = () =>
  act(async () =>
    document.querySelector<HTMLInputElement>("input[type=checkbox]")?.click(),
  );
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
  mocks.unchecked = [];
  mocks.allow.mockReset().mockResolvedValue(null);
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
    fullText: false,
  });
  expect(writeText).toHaveBeenCalledWith(`${location.origin}/shared/new-token`);
  expect(text()).toContain("Link copied.");
});

it("shares the full text only when the reader confirms the right to", async () => {
  await render();
  expect(text()).toContain("sends people to the original");
  await tick();
  expect(mocks.create).not.toHaveBeenCalled();
  await press("Create and copy link");
  expect(mocks.create).toHaveBeenCalledWith({
    articleId: "a1",
    level: "margin",
    fullText: true,
  });
});

it("changes a link that is on as soon as the choice changes", async () => {
  mocks.links = { ...none, margin: on("a", true) };
  await render();
  await tick();
  expect(mocks.create).toHaveBeenCalledWith({
    articleId: "a1",
    level: "margin",
    fullText: false,
  });
  expect(text()).toContain("The link now shows only the opening.");
});

it("leaves older notes out until the reader ticks one", async () => {
  mocks.links = { ...none, kind: "passage" };
  mocks.unchecked = [
    {
      _id: "n1",
      type: "question",
      anchorText: "The lamp",
      content: "You wrote about this before.",
      okToShare: false,
    },
  ];
  await render();
  expect(text()).toContain("0 of 1 older note included");
  await tick();
  expect(mocks.allow).toHaveBeenCalledWith({
    articleId: "a1",
    noteIds: ["n1"],
    question: false,
    okToShare: true,
  });
});

it("never offers the text of a book", async () => {
  mocks.links = { ...none, kind: "book" };
  await render();
  expect(document.querySelector("input[value=text]")).toBeNull();
  expect(document.querySelector("input[type=checkbox]")).toBeNull();
  expect(text()).toContain("It never shows the text of the book.");
});

it("offers nothing after the page was taken down", async () => {
  mocks.links = { ...none, text: { ...on("a"), takenDown: true } };
  await render();
  expect(text()).toContain("took the shared page down");
  expect(() => button("Create and copy link")).toThrow();
});

it("copies the link that is on and does not make a second one", async () => {
  mocks.links = { ...none, text: on("old-token") };
  await render();
  await choose("text");
  expect(address()).toBe(`${location.origin}/shared/old-token`);
  await press("Copy link");
  expect(mocks.create).not.toHaveBeenCalled();
  expect(writeText).toHaveBeenCalledWith(`${location.origin}/shared/old-token`);
});

it("turns off only the chosen link", async () => {
  mocks.links = { ...none, everything: on("a"), margin: on("b") };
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
