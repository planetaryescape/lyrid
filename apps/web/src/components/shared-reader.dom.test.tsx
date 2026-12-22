// @vitest-environment happy-dom
import { type FunctionReference, getFunctionName } from "convex/server";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SharedReader } from "./shared-reader";

const state = vi.hoisted(() => ({
  signedIn: false,
  open: undefined as unknown,
  rows: {} as Record<string, unknown[]>,
  asked: [] as string[],
  none: [] as unknown[],
  report: vi.fn(),
}));
const read = (reference: FunctionReference<"query">, args: unknown) => {
  const name = getFunctionName(reference);
  if (args !== "skip") state.asked.push(name);
  return name;
};
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: state.signedIn, isLoading: false }),
  useQuery: (reference: FunctionReference<"query">, args: unknown) =>
    read(reference, args) === "shares:open" ? state.open : undefined,
  usePaginatedQuery: (reference: FunctionReference<"query">, args: unknown) => {
    const name = read(reference, args);
    return {
      results: args === "skip" ? state.none : (state.rows[name] ?? state.none),
      status: "Exhausted",
      loadMore: vi.fn(),
    };
  },
  useMutation: () => state.report,
  useAction: () => vi.fn(),
}));

const article = {
  title: "The keeper",
  author: "A. Fielding",
  url: "https://example.com/keeper",
  uploaded: false,
  opening: null as string | null,
  credit: null,
  content: "The lamp stayed lit.",
  contentHtml: "<p>The lamp stayed lit.</p>",
  wordCount: 4,
  estimatedReadMinutes: 1,
};
const page = {
  kind: "article",
  whole: true,
  parts: [] as string[],
  article,
  summary: null,
  reflection: null,
};
let root: Root;
const render = () =>
  act(async () => root.render(<SharedReader token="link-token" />));
const text = () => document.body.textContent ?? "";

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById("root") as HTMLElement);
  state.signedIn = false;
  state.report.mockReset().mockResolvedValue(null);
  state.asked = [];
  state.rows = {
    "shares:notes": [
      { _id: "n1", selectedText: "The lamp", contentPlain: "My own thought" },
    ],
  };
  state.open = {
    ...page,
    level: "everything",
    reflection: { question: "What stayed?", response: "The light" },
  };
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it("shows the reader's writing and calls only the public functions", async () => {
  await render();
  expect(text()).toContain("The lamp stayed lit.");
  expect(text()).toContain("My own thought");
  expect(text()).toContain("The light");
  expect(state.asked.length).toBeGreaterThan(0);
  expect(state.asked.filter((name) => !name.startsWith("shares:"))).toEqual([]);
});

it("shows a summary to a signed-out visitor without a private question", async () => {
  state.open = {
    ...page,
    level: "text",
    summary: { gist: "A lamp burns all night.", thesis: "Light needs care." },
  };
  await render();
  expect(document.querySelector('[aria-label="Summary"]')).not.toBeNull();
  expect(state.asked.filter((name) => !name.startsWith("shares:"))).toEqual([]);
});

it("does not ask for the reader's notes at the article-only level", async () => {
  state.open = { ...page, level: "text" };
  await render();
  expect(text()).toContain("The lamp stayed lit.");
  expect(text()).not.toContain("My own thought");
  expect(new Set(state.asked)).toEqual(new Set(["shares:open"]));
});

it("sends a visitor to sign in before it adds the article", async () => {
  await render();
  const add = [...document.querySelectorAll("a")].find(
    (link) => link.textContent === "Add to my Lyrid",
  );
  expect(add?.getAttribute("href")).toBe("/shared/link-token/add");
});

it("says when the link is off", async () => {
  state.open = null;
  await render();
  expect(document.querySelector("h1")?.textContent).toBe("This link is off");
});

const excerpt = {
  ...page,
  level: "everything",
  whole: false,
  article: {
    ...article,
    opening: "The lamp…",
    content: "",
    contentHtml: "",
  },
};
const links = () =>
  [...document.querySelectorAll("a")].map((link) => link.textContent);

it("shows the opening, the notes and the original when the text is not shared", async () => {
  state.open = excerpt;
  state.rows["shares:marginNotes"] = [
    {
      _id: "m1",
      type: "crux",
      anchorText: "stayed lit",
      content: "Everything turns on this, see ¶2.",
    },
  ];
  state.rows["shares:highlights"] = [{ _id: "h1", text: "A marked line" }];
  await render();
  for (const shown of [
    "The lamp…",
    "Everything turns on this, see ¶2.",
    "A marked line",
    "My own thought",
  ])
    expect(text()).toContain(shown);
  expect(links()).toContain("Read the original");
  expect(document.querySelector('[title^="Jump to"]')).toBeNull();
});

it("names the part of a book and offers no copy of it", async () => {
  state.open = {
    ...excerpt,
    kind: "book",
    parts: ["Chapter one", "Chapter two"],
    article: { ...excerpt.article, url: null, opening: null },
  };
  state.rows["shares:notes"] = [
    { _id: "n1", unitIndex: 1, selectedText: "x", contentPlain: "A thought" },
  ];
  await render();
  expect(text()).toContain("Chapter two");
  expect(links()).not.toContain("Add to my Lyrid");
  expect(links()).not.toContain("Read the original");
});

it("lets a visitor report the page", async () => {
  await render();
  const press = (name: string) =>
    act(async () =>
      [...document.querySelectorAll("button")]
        .find((button) => button.textContent === name)
        ?.click(),
    );
  await press("Report this page");
  await press("Send report");
  expect(state.report).toHaveBeenCalledWith({
    token: "link-token",
    reason: "copyright",
    detail: "",
  });
  expect(text()).toContain("Your report was sent.");
});
