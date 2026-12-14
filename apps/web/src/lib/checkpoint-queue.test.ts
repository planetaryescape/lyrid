import { ARTICLE_NOT_FOUND } from "@marginalia/backend/reading-activity";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./auth-client", () => ({ authClient: {} }));

import {
  acknowledgeCheckpoint,
  drainCheckpoints,
  forgetCheckpoints,
  mergeCheckpoint,
  parseCheckpoints,
  queueCheckpoints,
  queuedPlace,
} from "./checkpoint-queue";
import { setTokenSession } from "./convex-token";

const gone = () =>
  new ConvexError({ code: ARTICLE_NOT_FOUND, message: "Article not found" });

const snapshot = {
  articleId: "fixture",
  visitId: "170d1ba0-28c2-44b1-9d97-c9f9bc9e944e",
  day: "2026-10-12",
  startedAt: 1000,
  updatedAt: 11000,
  activeTimeMs: 6000,
  visibleTimeMs: 8000,
  timeSpentMs: 10000,
  maxScrollPercent: 40,
  annotationsOpened: ["one"],
};
it("never downgrades queued progress or completion when an older request retries", () => {
  const latest = {
    ...snapshot,
    updatedAt: 16000,
    activeTimeMs: 10000,
    visibleTimeMs: 13000,
    timeSpentMs: 15000,
    maxScrollPercent: 80,
    annotationsOpened: ["one", "two"],
    finished: true,
  };
  const queue = mergeCheckpoint([latest], snapshot);
  expect(queue).toEqual([latest]);
  expect(acknowledgeCheckpoint(queue, snapshot)).toEqual([latest]);
  expect(acknowledgeCheckpoint(queue, latest)).toEqual([]);
});

it("serializes drains, gives Done priority after an active send and preserves newer snapshots on acknowledgement", async () => {
  const store = new Map<string, string>();
  const setItem = vi.fn((key: string, value: string) => {
    store.set(key, value);
  });
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem,
  });
  vi.stubGlobal("navigator", { onLine: true });
  let release: () => void = () => {};
  const first = new Promise<void>((r) => {
    release = r;
  });
  const sent: (typeof snapshot)[] = [];
  const send = vi.fn(async (s: typeof snapshot) => {
    sent.push(s);
    if (sent.length === 1) await first;
  });
  const other = {
    ...snapshot,
    visitId: "270d1ba0-28c2-44b1-9d97-c9f9bc9e944e",
  };
  queueCheckpoints([snapshot, other], null);
  const background = drainCheckpoints(send, null);
  await Promise.resolve();
  await Promise.resolve();
  const finish = {
    ...snapshot,
    finished: true,
    annotationsOpened: ["one", "latest"],
  };
  queueCheckpoints([finish], null);
  const done = drainCheckpoints(send, null, [finish]);
  expect(sent).toHaveLength(1);
  release();
  await Promise.all([background, done]);
  expect(sent).toEqual([snapshot, finish]);
  expect(parseCheckpoints(store.values().next().value ?? null)).toEqual([
    other,
  ]);
  await drainCheckpoints(send, null);
  expect(sent).toEqual([snapshot, finish, other]);
  expect(setItem).toHaveBeenCalledTimes(5); // batch enqueues + one ack per batch, not per entry
  vi.unstubAllGlobals();
});

it("keeps failed and offline finishes in memory even when localStorage is unavailable", async () => {
  vi.stubGlobal("localStorage", {
    getItem() {
      throw new Error("private");
    },
    setItem() {
      throw new Error("private");
    },
  });
  vi.stubGlobal("navigator", { onLine: false });
  const finish = { ...snapshot, finished: true };
  queueCheckpoints([finish], null);
  const send = vi.fn(async () => {});
  await expect(drainCheckpoints(send, null, [finish])).rejects.toThrow(
    "Reconnect",
  );
  expect(send).not.toHaveBeenCalled();
  vi.stubGlobal("navigator", { onLine: true });
  const failed = vi.fn(async () => {
    throw new Error("refused");
  });
  await expect(drainCheckpoints(failed, null, [finish])).rejects.toThrow(
    "refused",
  );
  await drainCheckpoints(send, null);
  expect(send).toHaveBeenCalledWith(finish);
  vi.unstubAllGlobals();
});
it("retains same-timestamp annotation and finish updates until they too are acknowledged", () => {
  const updated = {
    ...snapshot,
    annotationsOpened: ["one", "two"],
    finished: true,
  };
  expect(acknowledgeCheckpoint([updated], snapshot)).toEqual([updated]);
});
it("keeps separate visits and days separate, discarding invalid stored payloads", () => {
  const nextDay = { ...snapshot, day: "2026-10-13" };
  expect(mergeCheckpoint([snapshot], nextDay)).toHaveLength(2);
  expect(
    parseCheckpoints(
      JSON.stringify([snapshot, { ...snapshot, activeTimeMs: -1 }]),
    ),
  ).toEqual([snapshot]);
});
it("merges queued dwell by the larger reading per paragraph and keeps it until acknowledged", () => {
  const first = { ...snapshot, dwell: { "1": 3000, "2": 1500 } };
  const later = { ...snapshot, dwell: { "1": 2000, "3": 4000 } };
  const [merged] = mergeCheckpoint([first], later);
  expect(merged.dwell).toEqual({ "1": 3000, "2": 1500, "3": 4000 });
  expect(mergeCheckpoint([merged], first)[0].dwell).toEqual(merged.dwell);
  expect(acknowledgeCheckpoint([merged], first)).toEqual([merged]);
  expect(acknowledgeCheckpoint([merged], merged)).toEqual([]);
});
it("still parses and merges checkpoints from before dwell existed", () => {
  expect(parseCheckpoints("corrupt legacy storage")).toEqual([]);
  const queue = parseCheckpoints(JSON.stringify([snapshot]));
  expect(queue).toEqual([snapshot]);
  expect(mergeCheckpoint(queue, snapshot)[0].dwell).toBeUndefined();
  expect(acknowledgeCheckpoint(queue, snapshot)).toEqual([]);
});
it("keeps the paragraph of the furthest queued scroll", () => {
  const ahead = { ...snapshot, maxScrollPercent: 80, paragraphIndex: 31 };
  const behind = { ...snapshot, updatedAt: 12000, paragraphIndex: 12 };
  expect(mergeCheckpoint([ahead], behind)[0].paragraphIndex).toBe(31);
  const further = { ...snapshot, maxScrollPercent: 90, paragraphIndex: 40 };
  expect(mergeCheckpoint([ahead], further)[0].paragraphIndex).toBe(40);
});
it("unions page coverage across stale checkpoints and preserves it through legacy deliveries", () => {
  const first = {
    ...snapshot,
    pageCredit: {
      sourceId: "source",
      coverage: "1",
      visualTimeMs: 3000,
      timeZone: "UTC",
      goalWords: 3000,
    },
  };
  const later = {
    ...first,
    pageCredit: { ...first.pageCredit, coverage: "3", visualTimeMs: 6000 },
  };
  const [merged] = mergeCheckpoint([later], first);
  expect(merged.pageCredit).toEqual(later.pageCredit);
  expect(mergeCheckpoint([merged], snapshot)[0].pageCredit).toEqual(
    later.pageCredit,
  );
  expect(acknowledgeCheckpoint([merged], first)).toEqual([merged]);
  expect(acknowledgeCheckpoint([merged], snapshot)).toEqual([merged]);
  expect(acknowledgeCheckpoint([merged], later)).toEqual([]);
});

describe("readers who share a device", () => {
  const visit = (n: number, articleId: string) => ({
    ...snapshot,
    articleId,
    visitId: `${n}70d1ba0-28c2-44b1-9d97-c9f9bc9e944e`,
    updatedAt: Date.now(),
  });
  let stored: Map<string, string>;
  beforeEach(() => {
    stored = new Map();
    vi.stubGlobal("navigator", { onLine: true });
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
    });
  });
  afterEach(() => {
    forgetCheckpoints("ann");
    forgetCheckpoints("ben");
    setTokenSession(null);
    vi.unstubAllGlobals();
  });

  it("sends each reader's places only under that reader", async () => {
    queueCheckpoints([visit(1, "ann-article")], "ann");
    queueCheckpoints([visit(2, "ben-article")], "ben");
    const sent: string[] = [];
    const send = async (entry: { articleId: string }) => {
      expect(entry).not.toHaveProperty("readerId");
      sent.push(entry.articleId);
    };

    expect(queuedPlace("ann-article", "ben")).toBeNull();
    await drainCheckpoints(send, "ben");
    expect(sent).toEqual(["ben-article"]);
    expect(queuedPlace("ann-article", "ann")?.percent).toBe(40);
    await drainCheckpoints(send, "ann");
    expect(sent).toEqual(["ben-article", "ann-article"]);
  });

  it("drops a place in a deleted article and still sends the rest", async () => {
    queueCheckpoints([visit(1, "deleted"), visit(2, "kept")], "ann");
    const send = vi.fn(async (entry: { articleId: string }) => {
      if (entry.articleId === "deleted") throw gone();
    });
    await drainCheckpoints(send, "ann");
    await drainCheckpoints(send, "ann");
    expect(send.mock.calls.map(([entry]) => entry.articleId)).toEqual([
      "deleted",
      "kept",
    ]);
  });

  it("keeps a reader's places when another reader signs in while they are sent", async () => {
    setTokenSession("ann-session");
    queueCheckpoints([visit(1, "first"), visit(2, "second")], "ann");
    const asBen = vi.fn(async () => {
      setTokenSession("ben-session");
      throw gone();
    });
    await expect(drainCheckpoints(asBen, "ann")).rejects.toThrow();
    expect(asBen).toHaveBeenCalledTimes(1);

    const sent: string[] = [];
    await drainCheckpoints(async (entry) => {
      sent.push(entry.articleId);
    }, "ann");
    expect(sent).toEqual(["first", "second"]);
  });

  it("sends nothing once the session has changed", async () => {
    setTokenSession("ann-session");
    queueCheckpoints([visit(1, "first")], "ann");
    const send = vi.fn(async () => {});
    const waiting = drainCheckpoints(send, "ann");
    setTokenSession("ben-session");
    await waiting;
    expect(send).not.toHaveBeenCalled();
    expect(queuedPlace("first", "ann")?.percent).toBe(40);
  });

  it("keeps an older place with no name on it for the reader it belongs to", async () => {
    stored.set(
      "marginalia-reading-checkpoints-v2",
      JSON.stringify([visit(1, "ann-article")]),
    );
    queueCheckpoints([visit(2, "ben-article")], "ben");
    const sendAs = (own: string) =>
      vi.fn(async (entry: { articleId: string }) => {
        if (entry.articleId !== own) throw gone();
      });
    const ben = sendAs("ben-article");
    await drainCheckpoints(ben, "ben");
    await drainCheckpoints(ben, "ben");
    expect(ben).toHaveBeenCalledTimes(2);
    const ann = sendAs("ann-article");
    await drainCheckpoints(ann, "ann");
    await drainCheckpoints(ann, "ann");
    expect(ann).toHaveBeenCalledTimes(1);
  });
});
