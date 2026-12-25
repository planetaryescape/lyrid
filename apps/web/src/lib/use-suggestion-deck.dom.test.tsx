// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type SuggestionDeck, useSuggestionDeck } from "./use-suggestion-deck";

type QueryArgs = { requestedMinutes?: number } | "skip";
const mocks = vi.hoisted(() => {
  const head: { _id: string; estimatedReadMinutes: number }[] = [];
  const queries: { ref: string; args: QueryArgs }[] = [];
  const pages: QueryArgs[] = [];
  return {
    head,
    queries,
    pages,
    annotate: vi.fn(async () => {}),
    loadMore: vi.fn(),
  };
});
vi.mock("@lyrid/backend/convex/_generated/api", () => ({
  api: {
    suggestions: {
      forWindow: "head",
      moreForWindow: "more",
      shortestUnread: "shortest",
    },
    articles: { annotateAhead: "annotate" },
  },
}));
vi.mock("convex/react", () => ({
  useQuery: (ref: string, args: QueryArgs) => {
    mocks.queries.push({ ref, args });
    return ref === "head" && args !== "skip" ? mocks.head : undefined;
  },
  usePaginatedQuery: (_ref: string, args: QueryArgs) => {
    mocks.pages.push(args);
    return {
      results: [],
      status: args === "skip" ? "LoadingFirstPage" : "CanLoadMore",
      loadMore: mocks.loadMore,
    };
  },
  useMutation: () => mocks.annotate,
}));
const offline = vi.hoisted(() => ({
  status: { isOfflineMode: false },
  articles: [] as unknown[],
  outbox: [],
}));
vi.mock("./offline/context", () => ({ useOffline: () => ({ ...offline }) }));
let deck: SuggestionDeck;
function Probe() {
  deck = useSuggestionDeck(10);
  return null;
}
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  offline.status = { isOfflineMode: false };
  mocks.queries = [];
  mocks.pages = [];
  mocks.head = ["a", "b", "c"].map((_id) => ({ _id, estimatedReadMinutes: 3 }));
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});
const render = () => act(async () => root.render(<Probe />));

it("releases the frozen head and waits for demand before starting continuation", async () => {
  await render();
  expect(deck.card?._id).toBe("a");
  expect(
    mocks.queries.filter((query) => query.ref === "head").at(-1)?.args,
  ).toBe("skip");
  expect(mocks.pages.every((args) => args === "skip")).toBe(true);
  await act(async () => deck.advance(0));
  expect(deck.card?._id).toBe("b");
  expect(mocks.pages.at(-1)).toEqual({ requestedMinutes: 10 });
  await act(async () => deck.advance(0));
  expect(deck.card?._id).toBe("b");
});

it("starts continuation when the head has no fitting cards instead of hanging", async () => {
  mocks.head = [{ _id: "long", estimatedReadMinutes: 20 }];
  await render();
  expect(mocks.pages.at(-1)).toEqual({ requestedMinutes: 10 });
  expect(deck.view).toBe("loading");
});

it("starts the saved cards at the first one when the connection drops mid-browse", async () => {
  offline.articles = ["x", "y"].map((id, i) => ({
    articleId: id,
    createdAt: 10 - i,
    isBook: false,
    article: { _id: id, title: id, url: id, estimatedReadMinutes: 4 },
    resume: null,
  }));
  await render();
  await act(async () => deck.advance(0));
  await act(async () => deck.advance(1));
  offline.status = { isOfflineMode: true };
  await render();
  expect(deck.index).toBe(0);
  expect(deck.card).toBeDefined();
  await act(async () => deck.advance(0));
  expect(deck.index).toBe(1);
  offline.status = { isOfflineMode: false };
  await render();
  expect(deck.index).toBe(2);
});

it("carries on from the card the reader left, without reshuffling", async () => {
  await render();
  await act(async () => deck.advance(0));
  const left = { minutes: 10, ...deck.place };
  await act(async () => root.unmount());
  mocks.head = [{ _id: "c", estimatedReadMinutes: 3 }];
  mocks.queries = [];
  root = createRoot(document.body.appendChild(document.createElement("div")));
  function Resumed() {
    deck = useSuggestionDeck(10, left);
    return null;
  }
  await act(async () => root.render(<Resumed />));
  expect(deck.card?._id).toBe("b");
  expect(deck.index).toBe(1);
  expect(
    mocks.queries.filter((q) => q.ref === "head").map((q) => q.args),
  ).not.toContainEqual({ requestedMinutes: 10 });
});
