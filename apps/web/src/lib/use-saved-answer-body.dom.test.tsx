// @vitest-environment happy-dom

import type { Id } from "@marginalia/backend/convex/_generated/dataModel";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { offlineTempId } from "./offline/overlay";
import type { OfflineMutation } from "./offline/types";
import {
  type SavedAnswerBody,
  useSavedAnswerBody,
} from "./use-saved-answer-body";

const mocks = vi.hoisted(() => {
  const outbox: OfflineMutation[] = [];
  return { query: vi.fn(), onOpen: vi.fn(), outbox };
});
vi.mock("./offline/context", () => ({
  useOffline: () => ({
    status: { isOfflineMode: false },
    getArticle: async () => null,
    outbox: mocks.outbox,
  }),
}));
vi.mock("convex/react", () => ({ useConvex: () => mocks }));
vi.mock("@marginalia/backend/convex/_generated/api", () => ({
  api: { companionThreads: { getBody: "getBody" } },
}));

let host: HTMLElement;
let root: ReturnType<typeof createRoot>;
let hook: ReturnType<typeof useSavedAnswerBody>;
function Harness({ scope }: { scope: string }) {
  hook = useSavedAnswerBody(
    { articleId, unitIndex: scope === "article:0" ? 0 : 1 },
    mocks.onOpen,
  );
  return (
    <p>
      {hook.pendingId} {hook.error}
    </p>
  );
}
async function render(scope = "article:0") {
  await act(async () => root.render(<Harness scope={scope} />));
}
// SAFETY: synthetic IDs exercise client request lifetimes; Convex owns ID validation.
const threadId = "thread1" as Id<"companionThreads">;
// SAFETY: synthetic article ID belongs only to this isolated client fixture.
const articleId = "article1" as Id<"articles">;
const body: SavedAnswerBody = {
  _id: threadId,
  articleId,
  answerId: undefined,
  mode: "ask",
  selection: "",
  question: undefined,
  paragraphIndex: undefined,
  occurrence: undefined,
  paragraphEnd: undefined,
  summaryDefinition: undefined,
  unitIndex: 0,
  annotation: undefined,
  turns: [],
  model: undefined,
  keptAt: undefined,
  createdAt: 1,
  updatedAt: 1,
  legacyOversized: false,
};
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.query.mockReset();
  mocks.onOpen.mockReset();
  mocks.outbox.length = 0;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("reopens a queued transcript after reconnecting without sending a temporary ID to the server", async () => {
  const turns = [{ role: "assistant" as const, content: "Noon." }];
  const queuedId = offlineTempId("answer", "q1") as Id<"companionThreads">;
  mocks.outbox.push({
    type: "answer.keep",
    id: "write1",
    readerId: "r1",
    articleId,
    unitIndex: 0,
    attempts: 0,
    createdAt: 3,
    answer: {
      answerId: "q1",
      mode: "article",
      question: "When?",
      selection: "",
      model: "device:browser",
      turns,
    },
  });
  await render();
  await act(async () => hook.open(queuedId));
  expect(mocks.query).not.toHaveBeenCalled();
  expect(mocks.onOpen).toHaveBeenCalledWith(
    expect.objectContaining({
      _id: queuedId,
      turns,
      articleId,
      reopenedOffline: true,
      model: "device:browser",
    }),
  );
});

it("reopens a follow-up while the account has only the first answer and the local copy has not refreshed", async () => {
  const turns = [
    { role: "assistant" as const, content: "Noon." },
    { role: "user" as const, content: "Why?" },
    { role: "assistant" as const, content: "The bridge was gone." },
  ];
  mocks.query.mockResolvedValue({ ...body, turns: turns.slice(0, 1) });
  mocks.outbox.push({
    type: "answer.update",
    id: "write2",
    readerId: "r1",
    articleId,
    unitIndex: 0,
    attempts: 1,
    createdAt: 4,
    threadId,
    turns,
    model: "device:browser",
  });
  await render();
  await act(async () => hook.open(threadId));
  expect(mocks.query).toHaveBeenCalledWith("getBody", { threadId });
  expect(mocks.onOpen).toHaveBeenCalledWith(
    expect.objectContaining({
      _id: threadId,
      articleId,
      turns,
      model: "device:browser",
      updatedAt: 4,
      reopenedOffline: true,
    }),
  );
});

it("keeps a queued removal hidden while the account still has the old answer", async () => {
  mocks.query.mockResolvedValue(body);
  mocks.outbox.push({
    type: "answer.remove",
    id: "write3",
    readerId: "r1",
    articleId,
    unitIndex: 0,
    attempts: 1,
    createdAt: 4,
    threadId,
  });
  await render();
  await act(async () => hook.open(threadId));
  expect(mocks.query).not.toHaveBeenCalled();
  expect(mocks.onOpen).not.toHaveBeenCalled();
  expect(hook.error).toContain("no longer available");
});

it("loads only the chosen body and does not request anything before opening", async () => {
  mocks.query.mockResolvedValue(body);
  await render();
  expect(mocks.query).not.toHaveBeenCalled();
  await act(async () => hook.open(body._id));
  expect(mocks.query).toHaveBeenCalledWith("getBody", { threadId: body._id });
  expect(mocks.onOpen).toHaveBeenCalledWith(body);
  expect(hook.pendingId).toBeNull();
});

it("ignores folded, superseded and round-trip book-part responses", async () => {
  const resolve: ((body: SavedAnswerBody) => void)[] = [];
  mocks.query.mockImplementation(
    () => new Promise<SavedAnswerBody>((done) => resolve.push(done)),
  );
  await render();
  act(() => {
    void hook.open(body._id);
  });
  act(() => hook.cancel());
  await act(async () => resolve[0](body));
  expect(mocks.onOpen).not.toHaveBeenCalled();
  act(() => {
    void hook.open(body._id);
  });
  await render("article:1");
  await render("article:0");
  await act(async () => resolve[1](body));
  expect(mocks.onOpen).not.toHaveBeenCalled();
  act(() => {
    void hook.open(body._id);
    void hook.open(body._id);
  });
  await act(async () => resolve[2](body));
  expect(mocks.onOpen).not.toHaveBeenCalled();
  await act(async () => resolve[3](body));
  expect(mocks.onOpen).toHaveBeenCalledTimes(1);
});

it("retains a visible load failure for retry without invoking companion or writing", async () => {
  mocks.query
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue(body);
  await render();
  await act(async () => hook.open(body._id));
  expect(host.textContent).toContain("Couldn't load the answer");
  expect(mocks.onOpen).not.toHaveBeenCalled();
  await act(async () => hook.open(body._id));
  expect(mocks.onOpen).toHaveBeenCalledTimes(1);
  expect(hook.error).toBeNull();
});

it("does not reopen an owned answer from a different book part", async () => {
  mocks.query.mockResolvedValue({ ...body, unitIndex: 99 });
  await render();
  await act(async () => hook.open(body._id));
  expect(mocks.onOpen).not.toHaveBeenCalled();
  expect(hook.error).toContain("no longer available");
});

it("does not reopen after the reader unmounts", async () => {
  let resolve: (body: SavedAnswerBody) => void = () => {};
  mocks.query.mockImplementation(
    () =>
      new Promise<SavedAnswerBody>((done) => {
        resolve = done;
      }),
  );
  await render();
  act(() => {
    void hook.open(body._id);
  });
  await act(async () => root.render(null));
  await act(async () => resolve(body));
  expect(mocks.onOpen).not.toHaveBeenCalled();
});
