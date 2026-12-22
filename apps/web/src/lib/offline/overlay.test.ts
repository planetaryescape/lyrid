import { describe, expect, it } from "vitest";
import {
  applyArticleFinishOverlay,
  applyBookProgressOverlay,
  applyHighlightOverlay,
  applyNoteOverlay,
  applyThreadOverlay,
  compactOutbox,
  forgetArticleInOutbox,
  offlineTempId,
  resolveOfflineNoteBody,
  unsentWork,
  withReadPlace,
} from "./overlay";
import type {
  OfflineArticleRecord,
  OfflineHighlight,
  OfflineMutation,
  OfflineMutationPayload,
  OfflineNote,
  OfflineThread,
} from "./types";

function mutation(
  payload: OfflineMutationPayload,
  createdAt = 1000,
): OfflineMutation {
  return {
    ...payload,
    id: `m-${createdAt}-${Math.random()}`,
    readerId: "default_user",
    createdAt,
    attempts: 0,
  };
}

describe("offline outbox compaction and overlays", () => {
  it("counts the reader's own unsent work in one article", () => {
    const note = {
      type: "note.create" as const,
      clientKey: "k",
      selectedText: "",
      content: "<p>Mine</p>",
      contentPlain: "Mine",
    };
    const entries = [
      mutation({ ...note, articleId: "a1" }),
      mutation({ ...note, articleId: "a2" }),
      mutation({ type: "article.restore", articleId: "a1" }),
    ];
    expect(unsentWork(entries, "a1")).toBe(1);
  });

  it("drops only the deleted article's unsent changes", () => {
    const kept = mutation({ type: "article.restore", articleId: "a2" });
    const state = {
      entries: [mutation({ type: "article.restore", articleId: "a1" }), kept],
      ids: {},
    };
    expect(forgetArticleInOutbox(state, "a1")).toEqual({
      entries: [kept],
      ids: {},
    });
  });

  it("keeps the latest transcript in its book part across reloads and discards unsent removals", () => {
    const place = { articleId: "a1", unitIndex: 3 };
    const answer = {
      answerId: "q1",
      mode: "define" as const,
      selection: "bass",
      paragraphIndex: 2,
      occurrence: 1,
      model: "device:browser",
      turns: [{ role: "assistant" as const, content: "A musical instrument." }],
    };
    const threadId = offlineTempId("answer", answer.answerId);
    const initial = mutation({ type: "answer.keep", ...place, answer });
    const next = mutation({
      type: "answer.update",
      ...place,
      threadId,
      model: answer.model,
      turns: [
        ...answer.turns,
        { role: "user", content: "Which clue?" },
        { role: "assistant", content: "Played." },
      ],
    });
    const pending = compactOutbox([initial], next);
    expect(pending).toHaveLength(1);
    const queue = structuredClone(pending);
    expect(applyThreadOverlay([], queue, "a1", 2)).toEqual([]);
    expect(applyThreadOverlay([], queue, "a2", 3)).toEqual([]);
    const shown = applyThreadOverlay<OfflineThread>([], queue, "a1", 3);
    expect(shown).toMatchObject([
      {
        _id: threadId,
        ...place,
        answerId: "q1",
        model: answer.model,
        questionCount: 2,
        turnCount: 3,
        paragraphIndex: 2,
        occurrence: 1,
        preview: "A musical instrument.",
      },
    ]);
    expect(shown[0].turns.at(-1)?.content).toEqual("Played.");
    expect(applyThreadOverlay(shown, queue, "a1", 3)).toHaveLength(1);
    expect(
      compactOutbox(
        queue,
        mutation({ type: "answer.remove", ...place, threadId }),
      ),
    ).toEqual([]);
  });

  it("compacts create, recolour, and delete on offline highlights cleanly", () => {
    const created = mutation(
      {
        type: "highlight.create",
        clientKey: "h1",
        articleId: "a1",
        kind: "highlight",
        color: "yellow",
        text: "Important sentence",
      },
      100,
    );
    const tempId = offlineTempId("highlight", "h1");
    let queue = compactOutbox([], created);
    queue = compactOutbox(
      queue,
      mutation(
        {
          type: "highlight.setColor",
          highlightId: tempId,
          articleId: "a1",
          color: "blue",
        },
        200,
      ),
    );
    expect(queue).toHaveLength(1);
    expect(queue[0]?.type).toBe("highlight.create");
    if (queue[0]?.type === "highlight.create") {
      expect(queue[0].color).toBe("blue");
    }

    const overlaid = applyHighlightOverlay(
      [] as OfflineHighlight[],
      queue,
      "a1",
      undefined,
    );
    expect(overlaid).toHaveLength(1);
    expect(overlaid[0]?.color).toBe("blue");

    queue = compactOutbox(
      queue,
      mutation(
        {
          type: "highlight.remove",
          highlightId: tempId,
          articleId: "a1",
        },
        300,
      ),
    );
    expect(queue).toHaveLength(0);
  });

  it("overlays server highlights with recolour and remove", () => {
    const base: OfflineHighlight[] = [
      {
        _id: "srv-1",
        articleId: "a1",
        kind: "highlight",
        color: "yellow",
        text: "First",
        createdAt: 50,
      },
      {
        _id: "srv-2",
        articleId: "a1",
        kind: "underline",
        color: "cobalt",
        text: "Second",
        createdAt: 60,
      },
    ];
    const outbox = [
      mutation(
        {
          type: "highlight.setColor",
          highlightId: "srv-1",
          articleId: "a1",
          color: "green",
        },
        100,
      ),
      mutation(
        {
          type: "highlight.remove",
          highlightId: "srv-2",
          articleId: "a1",
        },
        110,
      ),
    ];
    const result = applyHighlightOverlay(base, outbox, "a1", undefined);
    expect(result).toHaveLength(1);
    expect(result[0]?._id).toBe("srv-1");
    expect(result[0]?.color).toBe("green");
  });

  it("compacts offline note create, update, and body resolution", () => {
    const created = mutation(
      {
        type: "note.create",
        clientKey: "n1",
        articleId: "a1",
        selectedText: "Quote",
        content: "<p>Draft 1</p>",
        contentPlain: "Draft 1",
      },
      100,
    );
    const tempId = offlineTempId("note", "n1");
    let queue = compactOutbox([], created);
    queue = compactOutbox(
      queue,
      mutation(
        {
          type: "note.update",
          noteId: tempId,
          articleId: "a1",
          content: "<p>Draft 2</p>",
          contentPlain: "Draft 2",
        },
        200,
      ),
    );
    expect(queue).toHaveLength(1);

    const list = applyNoteOverlay([] as OfflineNote[], queue, "a1", undefined);
    expect(list).toHaveLength(1);
    expect(list[0]?.contentPlain).toBe("Draft 2");

    const body = resolveOfflineNoteBody(tempId, [], queue);
    expect(body?.content).toBe("<p>Draft 2</p>");

    const cachedNotes: OfflineNote[] = [
      {
        _id: "srv-note",
        articleId: "a1",
        selectedText: "Old",
        contentPlain: "Old",
        content: "<p>Old</p>",
        fullContentPlain: "Old",
        createdAt: 10,
        updatedAt: 10,
      },
    ];
    const editedQueue = compactOutbox(
      queue,
      mutation(
        {
          type: "note.update",
          noteId: "srv-note",
          articleId: "a1",
          content: "<p>Updated offline</p>",
          contentPlain: "Updated offline",
        },
        250,
      ),
    );
    expect(
      resolveOfflineNoteBody("srv-note", cachedNotes, editedQueue)?.content,
    ).toBe("<p>Updated offline</p>");
  });

  describe("a margin note kept offline", () => {
    const keep = (changes: Partial<OfflineMutation> = {}) =>
      ({
        ...mutation({
          type: "marginNote.keep",
          clientKey: "k1",
          annotationId: "n1",
          articleId: "a1",
          paragraphIndex: 2,
          kind: "fallacy",
          fallacyName: "straw man",
          selection: "Critics say more.",
          content: "Critics say less.",
        }),
        ...changes,
      }) as OfflineMutation;
    const tempId = offlineTempId("answer", "k1");
    const remove = mutation({
      type: "answer.remove",
      threadId: tempId,
      articleId: "a1",
    });
    const shown = (base: OfflineThread[], outbox: OfflineMutation[]) =>
      applyThreadOverlay(base, outbox, "a1", undefined);
    const [saved] = shown([], [keep()]).map((thread) => ({
      ...thread,
      _id: "srv-t-1",
    }));

    it("is listed with its words until the saved copy arrives", () => {
      expect(shown([], [keep()])).toMatchObject([
        {
          _id: tempId,
          selection: "Critics say more.",
          annotation: { id: "n1", type: "fallacy", fallacyName: "straw man" },
          turns: [{ role: "assistant", content: "Critics say less." }],
        },
      ]);
      expect(shown([saved], [keep()])).toEqual([saved]);
      expect(applyThreadOverlay([], [keep()], "a1", 4)).toEqual([]);
    });

    it("is never sent when it is deleted before it was sent", () => {
      expect(compactOutbox([keep()], remove)).toEqual([]);
    });

    it("stays hidden after a delete when the server may already have it", () => {
      const outbox = compactOutbox([keep({ attempts: 1 })], remove);
      expect(outbox.map((entry) => entry.type)).toEqual([
        "marginNote.keep",
        "answer.remove",
      ]);
      expect(shown([], outbox)).toEqual([]);
      expect(shown([saved], outbox)).toEqual([]);
    });
  });

  it("applies article finish/restore and monotonic book progress overlays", () => {
    const article = { _id: "a1", finishedAt: undefined as number | undefined };
    const finishQueue = compactOutbox(
      [],
      mutation(
        {
          type: "article.finish",
          articleId: "a1",
          finishedAt: 500,
          checkpoints: [],
        },
        500,
      ),
    );
    expect(applyArticleFinishOverlay(article, finishQueue).finishedAt).toBe(
      500,
    );

    const restoreQueue = compactOutbox(
      finishQueue,
      mutation({ type: "article.restore", articleId: "a1" }, 600),
    );
    expect(restoreQueue).toHaveLength(1);
    expect(
      applyArticleFinishOverlay({ _id: "a1", finishedAt: 500 }, restoreQueue)
        .finishedAt,
    ).toBeUndefined();

    let bookQueue = compactOutbox(
      [],
      mutation(
        {
          type: "book.recordProgress",
          articleId: "b1",
          unitIndex: 0,
          scrollPercent: 40,
          paragraphIndex: 3,
        },
        100,
      ),
    );
    bookQueue = compactOutbox(
      bookQueue,
      mutation(
        {
          type: "book.recordProgress",
          articleId: "b1",
          unitIndex: 0,
          scrollPercent: 95,
          paragraphIndex: 9,
        },
        200,
      ),
    );
    expect(bookQueue).toHaveLength(1);
    const progress = applyBookProgressOverlay(null, bookQueue, "b1", 3);
    expect(progress?.finishedThrough).toBe(0);
    expect(progress?.nextUnit).toBe(1);
    expect(progress?.scroll).toBe(95);
    expect(progress?.paragraph).toBe(9);
  });

  it("moves to a new book part by the same rule as the server", () => {
    const at = (unitIndex: number, scrollPercent: number) =>
      applyBookProgressOverlay(
        { unit: 0, scroll: 60, finishedThrough: -1, nextUnit: 0 },
        [
          mutation({
            type: "book.recordProgress",
            articleId: "b1",
            unitIndex,
            scrollPercent,
          }),
        ],
        "b1",
        5,
      );
    expect(at(2, 1)).toMatchObject({ unit: 0, scroll: 60, nextUnit: 0 });
    expect(at(2, 30)).toMatchObject({ unit: 2, scroll: 30, nextUnit: 2 });
  });
});

describe("the place kept on this device", () => {
  const record = (fields: Partial<OfflineArticleRecord>) =>
    ({
      articleId: "a1",
      isBook: false,
      resume: null,
      bookProgress: null,
      article: { bookUnitCount: 3 },
      ...fields,
    }) as OfflineArticleRecord;

  it("moves forward with reading and never back", () => {
    const at40 = withReadPlace(record({}), {
      percent: 40,
      paragraphIndex: 4,
      readAt: 10,
    });
    expect(at40.resume).toEqual({
      percent: 40,
      paragraphIndex: 4,
      lastActivityAt: 10,
    });
    expect(
      withReadPlace(at40, { percent: 5, paragraphIndex: 0, readAt: 20 }).resume,
    ).toEqual({ percent: 40, paragraphIndex: 4, lastActivityAt: 20 });
    expect(
      withReadPlace(at40, { percent: 40, paragraphIndex: 6, readAt: 20 })
        .resume,
    ).toEqual({ percent: 40, paragraphIndex: 6, lastActivityAt: 20 });
    expect(withReadPlace(at40, { percent: 40, readAt: 20 }).resume).toEqual({
      percent: 40,
      paragraphIndex: 4,
      lastActivityAt: 20,
    });
    expect(withReadPlace(at40, { percent: 90, readAt: 5 })).toBe(at40);
  });

  it("opens the next part of a book once this one is read", () => {
    const book = record({ isBook: true });
    const next = withReadPlace(book, { unitIndex: 0, percent: 95, readAt: 10 });
    expect(next.bookProgress).toMatchObject({
      unit: 0,
      finishedThrough: 0,
      nextUnit: 1,
      lastReadAt: 10,
    });
    expect(withReadPlace(book, { percent: 95, readAt: 10 })).toBe(book);
  });
});
