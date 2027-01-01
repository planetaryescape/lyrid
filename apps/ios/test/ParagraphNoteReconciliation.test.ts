import { describe, expect, it } from "@effect/vitest";
import { Effect, Struct } from "effect";
import {
  decodeStory,
  encodeStoryJson,
  type Story,
} from "../src/story/StoryCodec";
import type { ReaderSync } from "../src/story/StoryParts";
import {
  NonNegativeInt,
  StoryId,
  SwiftDate,
  SwiftInt,
  SwiftUuid,
} from "../src/story/SwiftPrimitives";
import {
  acknowledgeParagraphNote,
  reconcileParagraphNote,
} from "../src/sync/ParagraphNoteReconciliation";

const KEY = SwiftUuid.make("ABCDEFAB-1234-4234-8234-123456789ABC");
const NEXT_KEY = SwiftUuid.make("FEDCBAFE-5678-4678-8678-987654321ABC");
const SPARE_KEY = SwiftUuid.make("11111111-2222-4333-8444-555555555555");
type AccountStory = Story & { readonly sync: ReaderSync };
type NoteRow = NonNullable<ReaderSync["noteRows"]>[number];

function story(
  notes: Story["notes"] = { "0": "Hello" },
  sync: Partial<ReaderSync> = {},
): AccountStory {
  return {
    id: StoryId.make("A1111111-1111-4111-8111-111111111111"),
    title: "Synthetic tea",
    paragraphs: ["Line", "Another line"],
    remoteID: "article",
    accountID: "synthetic_reader",
    position: 0,
    audioPosition: 0,
    finished: false,
    favorite: false,
    marks: new Set(),
    notes,
    summary: "",
    sync: {
      article: "article",
      notes: {},
      noteIDs: {},
      marks: {},
      answers: {},
      answerIDs: {},
      otherMarks: new Set(),
      favorite: false,
      saved: false,
      finished: false,
      position: 0,
      visit: KEY,
      started: SwiftDate.make(799125000),
      ...sync,
    },
  };
}

function row(words = "Hello", content = `<p>${words}</p>`): NoteRow {
  return {
    _id: "note",
    selectedText: "Line",
    contentPlain: words,
    content,
  };
}

function reloadAccountStory(value: AccountStory) {
  return Effect.gen(function* () {
    const decoded = yield* decodeStory(yield* encodeStoryJson(value));
    if (decoded.sync === undefined) throw new Error("Expected sync state");
    return Struct.assign(decoded, { sync: decoded.sync });
  });
}

describe("paragraph note reconciliation", () => {
  it.effect(
    "keeps equal-text replies separate from initial and pending paragraph notes",
    () =>
      Effect.gen(function* () {
        const reply = {
          ...row(),
          _id: "reply",
          annotationId: "annotation",
          paragraphIndex: SwiftInt.make(0),
          occurrence: NonNegativeInt.make(0),
          highlightId: "highlight",
        };
        for (const pending of [false, true]) {
          for (const cached of [false, true]) {
            const original = story();
            const started = pending
              ? reconcileParagraphNote(original, 0, [], KEY).story
              : original;
            const restored = yield* reloadAccountStory(
              Struct.assign(started, {
                sync: Struct.assign(started.sync, {
                  noteRows: cached ? [reply] : [],
                }),
              }),
            );
            const rows = cached ? (restored.sync.noteRows ?? []) : [reply];
            const decision = reconcileParagraphNote(
              restored,
              0,
              rows,
              pending ? NEXT_KEY : KEY,
            );
            expect(decision).toMatchObject({
              _tag: "Create",
              clientKey: KEY,
              retry: pending,
              story: {
                notes: { "0": "Hello" },
                sync: { noteIDs: {}, noteRows: [reply] },
              },
            });
            const pendingReload = yield* reloadAccountStory(decision.story);
            expect(pendingReload.sync.noteRows).toEqual([reply]);
            const own = { ...row(), _id: "legacy" };
            const recovered = reconcileParagraphNote(
              restored,
              0,
              [...rows, own],
              NEXT_KEY,
            );
            expect(recovered).toMatchObject({
              _tag: "Settled",
              story: {
                sync: { noteIDs: { "0": "legacy" }, noteRows: [reply] },
              },
            });
            const saved = yield* reloadAccountStory(recovered.story);
            const deletion = reconcileParagraphNote(
              Struct.assign(saved, { notes: {} }),
              0,
              [reply, own],
              NEXT_KEY,
            );
            expect(deletion).toMatchObject({
              _tag: "Remove",
              noteId: "legacy",
            });
            if (deletion._tag !== "Remove") throw new Error("Expected remove");
            const removed = acknowledgeParagraphNote(deletion.story, {
              _tag: "Removed",
              decision: deletion,
            });
            expect(removed.story.sync.noteRows).toEqual([reply]);
          }
        }
      }),
  );

  it.effect(
    "releases stale reply IDs without replacing local writing or deleting replies",
    () =>
      Effect.gen(function* () {
        const reply = { ...row(), annotationId: "annotation" };
        for (const notes of [{ "0": "Hello" }, { "0": "Edited" }, {}]) {
          const current = yield* reloadAccountStory(
            story(notes, {
              notes: { "0": "Hello" },
              noteIDs: { "0": "note", "1": "note" },
              sendingNotes: { "0": "Hello" },
              noteRows: [reply],
            }),
          );
          const decision = reconcileParagraphNote(current, 0, [reply], KEY);
          expect(decision._tag).toBe("0" in notes ? "Create" : "Settled");
          expect(decision.story.notes).toEqual(notes);
          expect(decision.story.sync.noteIDs["0"]).toBeUndefined();
          expect(decision.story.sync.noteRows).toEqual([reply]);
        }
      }),
  );

  it.effect(
    "replaces reply key collisions and rejects reply IDs in create acknowledgements",
    () =>
      Effect.gen(function* () {
        for (const identity of [{}, { clientKey: KEY }]) {
          for (const retry of [false, true]) {
            const reply = {
              ...row(),
              _id: "reply",
              annotationId: "annotation",
              ...identity,
            };
            const first = reconcileParagraphNote(story(), 0, [], KEY);
            const decision = retry
              ? reconcileParagraphNote(first.story, 0, [], NEXT_KEY)
              : first;
            if (decision._tag !== "Create") throw new Error("Expected create");
            const current = yield* reloadAccountStory(
              Struct.assign(decision.story, {
                sync: Struct.assign(decision.story.sync, { noteRows: [reply] }),
              }),
            );
            if ("clientKey" in identity) {
              const collision = reconcileParagraphNote(
                current,
                0,
                [reply],
                NEXT_KEY,
              );
              expect(collision).toMatchObject({
                _tag: "Create",
                clientKey: NEXT_KEY,
                retry: false,
              });
              expect(collision.story.sync.noteRows).toEqual([reply]);
            }
            for (const content of ["<p>Hello</p>", "<p>Foreign</p>"]) {
              const replacement = acknowledgeParagraphNote(current, {
                _tag: "Created",
                decision,
                noteId: "reply",
                body: { content },
                nextKey: NEXT_KEY,
              });
              expect(replacement).toMatchObject({
                _tag: "Create",
                clientKey: NEXT_KEY,
                retry: false,
                story: {
                  sync: {
                    noteIDs: {},
                    noteRows: [reply],
                    noteTries: { "0": ["Hello"] },
                  },
                },
              });
              if (replacement._tag !== "Create")
                throw new Error("Expected replacement");
              const reopened = yield* reloadAccountStory(replacement.story);
              const late = acknowledgeParagraphNote(reopened, {
                _tag: "Created",
                decision,
                noteId: "reply",
                body: { content },
                nextKey: SPARE_KEY,
              });
              expect(late.story).toEqual(reopened);
              const accepted = acknowledgeParagraphNote(reopened, {
                _tag: "Created",
                decision: replacement,
                noteId: "own",
                body: null,
                nextKey: SPARE_KEY,
              });
              expect(accepted.story.sync.noteRows).toEqual([reply]);
              const own = { ...row(), _id: "own", clientKey: NEXT_KEY };
              const deleted = reconcileParagraphNote(
                Struct.assign(accepted.story, { notes: {} }),
                0,
                [reply, own],
                SPARE_KEY,
              );
              expect(deleted).toMatchObject({ _tag: "Remove", noteId: "own" });
            }
            const deleted = acknowledgeParagraphNote(
              Struct.assign(current, { notes: {} }),
              {
                _tag: "Created",
                decision,
                noteId: "reply",
                body: null,
                nextKey: NEXT_KEY,
              },
            );
            expect(deleted).toMatchObject({
              _tag: "Settled",
              story: { sync: { noteIDs: {}, noteRows: [reply] } },
            });
          }
        }
      }),
  );

  it.effect(
    "does not let update or removal replies consume a newly identified annotation reply",
    () =>
      Effect.gen(function* () {
        const original = story(
          { "0": "Edited" },
          { notes: { "0": "Hello" }, noteIDs: { "0": "note" } },
        );
        const update = reconcileParagraphNote(original, 0, [row()], KEY);
        const removal = reconcileParagraphNote(
          Struct.assign(original, { notes: {} }),
          0,
          [row()],
          KEY,
        );
        if (update._tag !== "Update" || removal._tag !== "Remove")
          throw new Error("Expected writes");
        const reply = { ...row(), annotationId: "annotation" };
        for (const decision of [update, removal]) {
          const current = yield* reloadAccountStory(
            Struct.assign(decision.story, {
              sync: Struct.assign(decision.story.sync, { noteRows: [reply] }),
            }),
          );
          const acknowledged =
            decision._tag === "Update"
              ? acknowledgeParagraphNote(current, { _tag: "Updated", decision })
              : acknowledgeParagraphNote(current, {
                  _tag: "Removed",
                  decision,
                });
          expect(acknowledged.story).toEqual(current);
          const next = reconcileParagraphNote(
            acknowledged.story,
            0,
            [reply],
            NEXT_KEY,
          );
          expect(next._tag).toBe(
            decision._tag === "Update" ? "Create" : "Settled",
          );
          expect(next.story.sync.noteRows).toEqual([reply]);
        }
      }),
  );

  it.effect(
    "respects explicit paragraph placement without rejecting legacy standalone rows",
    () =>
      Effect.gen(function* () {
        for (const paragraphIndex of [0, 1, -1, 99]) {
          const placed = {
            ...row(),
            paragraphIndex: SwiftInt.make(paragraphIndex),
            occurrence: NonNegativeInt.make(1),
          };
          const restored = yield* reloadAccountStory(
            story(undefined, { noteRows: [placed] }),
          );
          const decision = reconcileParagraphNote(restored, 0, [placed], KEY);
          expect(decision._tag).toBe(
            paragraphIndex === 1 ? "Create" : "Settled",
          );
          if (paragraphIndex === 1)
            expect(decision.story.sync.noteRows).toEqual([placed]);
        }
        const source = {
          sourceId: "source",
          paragraphWords: [],
          nativeIndices: [SwiftInt.make(1), SwiftInt.make(0)],
          coverage: "whole",
          timeZone: "UTC",
        };
        const mapped = { ...row(), paragraphIndex: SwiftInt.make(1) };
        const original = yield* reloadAccountStory(
          Struct.assign(story(), { pageSource: source }),
        );
        expect(reconcileParagraphNote(original, 0, [mapped], KEY)._tag).toBe(
          "Settled",
        );
        const highlight = {
          ...row(),
          selectedText: "",
          highlightId: "highlight",
        };
        const scripture = yield* reloadAccountStory(
          Struct.assign(story(undefined, { noteRows: [highlight] }), {
            scripture: { reference: "Synthetic" },
          }),
        );
        const sent = reconcileParagraphNote(scripture, 0, [], KEY);
        expect(
          reconcileParagraphNote(
            sent.story,
            0,
            [{ ...highlight, clientKey: KEY }],
            NEXT_KEY,
          ),
        ).toMatchObject({
          _tag: "Create",
          clientKey: NEXT_KEY,
        });
      }),
  );

  it("records escaped attempted words and Swift key spelling before create", () => {
    const original = story({ "0": "<Tea & water>\nYes" });
    const decision = reconcileParagraphNote(original, 0, [], KEY);
    expect(decision).toMatchObject({
      _tag: "Create",
      clientKey: "ABCDEFAB-1234-4234-8234-123456789ABC",
      content: "<p>&lt;Tea &amp; water&gt;<br>Yes</p>",
      retry: false,
      story: {
        sync: {
          notes: {},
          sendingNotes: { "0": "<Tea & water>\nYes" },
          noteKeys: { "0": KEY },
          noteTries: { "0": ["<Tea & water>\nYes"] },
        },
      },
    });
    expect(original.sync.sendingNotes).toBeUndefined();
  });

  it("recognizes a lost create reply without duplicating the note", () => {
    const sent = reconcileParagraphNote(story(), 0, [], KEY);
    const recovered = reconcileParagraphNote(sent.story, 0, [row()], NEXT_KEY);
    expect(recovered._tag).toBe("Settled");
    expect(recovered.story.sync.notes).toEqual({ "0": "Hello" });
    expect(recovered.story.sync.noteIDs).toEqual({ "0": "note" });
    expect(recovered.story.sync.noteRows).toEqual([]);
    expect(recovered.story.sync.noteKeys).toEqual({});
  });

  it("uses Swift UUID spelling for a lowercase persisted key without rewriting it", () => {
    const lowerKey = SwiftUuid.make(KEY.toLowerCase());
    const original = story(
      { "0": "AB" },
      {
        noteKeys: { "0": lowerKey },
        sendingNotes: { "0": "A" },
        noteTries: { "0": ["A"] },
      },
    );
    const retry = reconcileParagraphNote(original, 0, [], NEXT_KEY);
    expect(retry).toMatchObject({
      _tag: "Create",
      clientKey: KEY,
      story: { sync: { noteKeys: { "0": lowerKey } } },
    });
    const accepted = reconcileParagraphNote(
      original,
      0,
      [{ ...row("A"), clientKey: KEY }],
      NEXT_KEY,
    );
    expect(accepted).toMatchObject({
      _tag: "Update",
      noteId: "note",
      story: { sync: { notes: { "0": "A" }, noteKeys: {} } },
    });
  });

  it("keeps attempted history and the same identity when no row confirms a create", () => {
    const sent = reconcileParagraphNote(story({ "0": "A" }), 0, [], KEY);
    const changed = Struct.assign(sent.story, { notes: { "0": "AB" } });
    const retried = reconcileParagraphNote(changed, 0, [], NEXT_KEY);
    expect(retried).toMatchObject({
      _tag: "Create",
      clientKey: KEY,
      earlier: ["A"],
      retry: true,
      story: { sync: { notes: {}, noteTries: { "0": ["A", "AB"] } } },
    });
    if (retried._tag !== "Create") throw new Error("Expected create");
    const inspected = acknowledgeParagraphNote(retried.story, {
      _tag: "Created",
      decision: retried,
      noteId: "note",
      body: { content: "<p>A</p>" },
      nextKey: NEXT_KEY,
    });
    expect(inspected).toMatchObject({
      _tag: "Update",
      noteId: "note",
      words: "AB",
      story: {
        sync: {
          notes: { "0": "A" },
          noteIDs: { "0": "note" },
          sendingNotes: { "0": "AB" },
          noteKeys: {},
          noteTries: {},
        },
      },
    });
    if (inspected._tag !== "Update") throw new Error("Expected update");
    const acknowledged = acknowledgeParagraphNote(inspected.story, {
      _tag: "Updated",
      decision: inspected,
    });
    expect(acknowledged.story.sync.notes).toEqual({ "0": "AB" });
    expect(acknowledged.story.sync.noteIDs).toEqual({ "0": "note" });
  });

  it.effect(
    "keeps a replacement create separate from foreign writing and late replies",
    () =>
      Effect.gen(function* () {
        const sent = reconcileParagraphNote(story({ "0": "A" }), 0, [], KEY);
        const retried = reconcileParagraphNote(
          Struct.assign(sent.story, { notes: { "0": "AB" } }),
          0,
          [],
          NEXT_KEY,
        );
        if (retried._tag !== "Create") throw new Error("Expected create");
        const separate = acknowledgeParagraphNote(retried.story, {
          _tag: "Created",
          decision: retried,
          noteId: "note",
          body: { content: "<p>Edited on web</p>" },
          nextKey: NEXT_KEY,
        });
        expect(separate).toMatchObject({
          _tag: "Create",
          clientKey: NEXT_KEY,
          retry: false,
          words: "AB",
          story: {
            sync: {
              notes: {},
              sendingNotes: { "0": "AB" },
              noteKeys: { "0": NEXT_KEY },
              noteTries: { "0": ["AB"] },
            },
          },
        });
        if (separate._tag !== "Create") throw new Error("Expected create");
        const reloaded = yield* decodeStory(
          yield* encodeStoryJson(separate.story),
        );
        if (reloaded.sync === undefined) throw new Error("Expected sync state");
        const restored = Struct.assign(reloaded, { sync: reloaded.sync });
        const foreign = { ...row("Edited on web"), clientKey: KEY };
        const refreshed = reconcileParagraphNote(restored, 0, [foreign], KEY);
        expect(refreshed).toMatchObject({
          _tag: "Create",
          clientKey: NEXT_KEY,
          retry: true,
          story: { notes: { "0": "AB" }, sync: { noteTries: { "0": ["AB"] } } },
        });
        if (refreshed._tag !== "Create") throw new Error("Expected create");
        const stale = acknowledgeParagraphNote(refreshed.story, {
          _tag: "Created",
          decision: retried,
          noteId: "note",
          body: { content: "<p>A</p>" },
          nextKey: KEY,
        });
        expect(stale.story).toEqual(refreshed.story);
        const deleted = reconcileParagraphNote(
          Struct.assign(restored, { notes: {} }),
          0,
          [foreign],
          KEY,
        );
        expect(deleted._tag).toBe("Uncertain");
        const own = { ...row("AB"), _id: "replacement", clientKey: NEXT_KEY };
        const late = reconcileParagraphNote(
          deleted.story,
          0,
          [foreign, own],
          KEY,
        );
        expect(late).toMatchObject({ _tag: "Remove", noteId: "replacement" });
        const acknowledged = acknowledgeParagraphNote(
          Struct.assign(refreshed.story, { notes: { "0": "ABC" } }),
          {
            _tag: "Created",
            decision: refreshed,
            noteId: "replacement",
            body: { content: "<p>AB</p>" },
            nextKey: KEY,
          },
        );
        expect(acknowledged).toMatchObject({
          _tag: "Pending",
          story: {
            notes: { "0": "ABC" },
            sync: { notes: { "0": "AB" }, noteIDs: { "0": "replacement" } },
          },
        });
        expect(acknowledged.story.sync.noteRows).toEqual([foreign]);
        const afterReload = yield* decodeStory(
          yield* encodeStoryJson(acknowledged.story),
        );
        if (afterReload.sync === undefined)
          throw new Error("Expected sync state");
        const next = reconcileParagraphNote(
          Struct.assign(afterReload, { sync: afterReload.sync }),
          0,
          [foreign, own],
          KEY,
        );
        expect(next).toMatchObject({
          _tag: "Update",
          noteId: "replacement",
          words: "ABC",
        });
      }),
  );

  it.effect(
    "reconciles a lost update followed by deletion without waiting for a create",
    () =>
      Effect.gen(function* () {
        const original = story(
          { "0": "New" },
          { notes: { "0": "Old" }, noteIDs: { "0": "note" } },
        );
        const update = reconcileParagraphNote(original, 0, [row("Old")], KEY);
        if (update._tag !== "Update") throw new Error("Expected update");
        expect(update.story.sync.noteKeys?.["0"]).toBeUndefined();
        const reloaded = yield* decodeStory(
          yield* encodeStoryJson(update.story),
        );
        if (reloaded.sync === undefined) throw new Error("Expected sync state");
        const deleted = Struct.assign(reloaded, {
          sync: reloaded.sync,
          notes: {},
        });
        const legacy = { ...row("New"), _id: "other-note" };
        for (const rows of [[row("Old")], [row("New")], [legacy, row("Old")]]) {
          const remove = reconcileParagraphNote(deleted, 0, rows, NEXT_KEY);
          expect(remove).toMatchObject({ _tag: "Remove", noteId: "note" });
          if (remove._tag !== "Remove") throw new Error("Expected remove");
          const acknowledged = acknowledgeParagraphNote(remove.story, {
            _tag: "Removed",
            decision: remove,
          });
          expect(acknowledged.story.sync.noteIDs).toEqual({});
          expect(acknowledged.story.sync.noteRows).toEqual(
            rows.filter((remote) => remote._id !== "note"),
          );
          const late = acknowledgeParagraphNote(acknowledged.story, {
            _tag: "Updated",
            decision: update,
          });
          expect(late.story).toEqual(acknowledged.story);
        }
        const foreign = row("Changed on web");
        const preserved = reconcileParagraphNote(
          deleted,
          0,
          [foreign],
          NEXT_KEY,
        );
        expect(preserved._tag).toBe("Settled");
        expect(preserved.story.sync.noteRows).toEqual([foreign]);
        const gone = reconcileParagraphNote(deleted, 0, [], NEXT_KEY);
        expect(gone._tag).toBe("Settled");
        expect(gone.story.sync.noteIDs).toEqual({});
      }),
  );

  it.effect(
    "keeps a reverted update uncertain until its reply without blocking deletion",
    () =>
      Effect.gen(function* () {
        const original = story(
          { "0": "AB" },
          { notes: { "0": "A" }, noteIDs: { "0": "note" } },
        );
        const sent = reconcileParagraphNote(original, 0, [row("A")], KEY);
        if (sent._tag !== "Update") throw new Error("Expected update");
        const reverted = yield* reloadAccountStory(
          Struct.assign(sent.story, { notes: { "0": "A" } }),
        );
        const uncertain = reconcileParagraphNote(
          reverted,
          0,
          [row("A")],
          NEXT_KEY,
        );
        expect(uncertain).toMatchObject({
          _tag: "Uncertain",
          story: {
            notes: { "0": "A" },
            sync: {
              notes: { "0": "A" },
              noteIDs: { "0": "note" },
              sendingNotes: { "0": "AB" },
            },
          },
        });
        const reopened = yield* reloadAccountStory(uncertain.story);
        expect(
          reconcileParagraphNote(reopened, 0, [row("A")], NEXT_KEY)._tag,
        ).toBe("Uncertain");
        expect(
          reconcileParagraphNote(reopened, 0, [row("AB")], NEXT_KEY),
        ).toMatchObject({ _tag: "Update", noteId: "note", words: "A" });
        const deleted = reconcileParagraphNote(
          Struct.assign(reopened, { notes: {} }),
          0,
          [row("A")],
          NEXT_KEY,
        );
        expect(deleted).toMatchObject({ _tag: "Remove", noteId: "note" });
        if (deleted._tag !== "Remove") throw new Error("Expected remove");
        const removed = acknowledgeParagraphNote(deleted.story, {
          _tag: "Removed",
          decision: deleted,
        });
        expect(removed.story.sync.noteIDs).toEqual({});
        expect(
          acknowledgeParagraphNote(removed.story, {
            _tag: "Updated",
            decision: sent,
          }).story,
        ).toEqual(removed.story);
        const acknowledged = acknowledgeParagraphNote(reopened, {
          _tag: "Updated",
          decision: sent,
        });
        expect(acknowledged).toMatchObject({
          _tag: "Pending",
          story: { notes: { "0": "A" }, sync: { notes: { "0": "AB" } } },
        });
        const retry = reconcileParagraphNote(
          acknowledged.story,
          0,
          [row("AB")],
          NEXT_KEY,
        );
        expect(retry).toMatchObject({
          _tag: "Update",
          noteId: "note",
          words: "A",
        });
        if (retry._tag !== "Update") throw new Error("Expected update");
        const retried = yield* reloadAccountStory(retry.story);
        const stale = acknowledgeParagraphNote(retried, {
          _tag: "Updated",
          decision: sent,
        });
        expect(stale.story).toEqual(retried);
        const settled = acknowledgeParagraphNote(retried, {
          _tag: "Updated",
          decision: retry,
        });
        expect(settled._tag).toBe("Settled");
        expect(settled.story.sync.notes).toEqual({ "0": "A" });
      }),
  );

  it.effect(
    "does not acknowledge an older payload after a same-key create retry",
    () =>
      Effect.gen(function* () {
        const first = reconcileParagraphNote(story({ "0": "A" }), 0, [], KEY);
        const repeated = reconcileParagraphNote(first.story, 0, [], SPARE_KEY);
        if (repeated._tag !== "Create") throw new Error("Expected create");
        const replacement = acknowledgeParagraphNote(repeated.story, {
          _tag: "Created",
          decision: repeated,
          noteId: "foreign",
          body: { content: "<p>Changed</p>" },
          nextKey: NEXT_KEY,
        });
        if (replacement._tag !== "Create") throw new Error("Expected create");
        const foreign = { ...row("Changed"), _id: "foreign", clientKey: KEY };
        for (const sent of [repeated, replacement]) {
          const rows = sent.clientKey === KEY ? [] : [foreign];
          const typed = yield* reloadAccountStory(
            Struct.assign(sent.story, { notes: { "0": "AB" } }),
          );
          const retry = reconcileParagraphNote(typed, 0, rows, SPARE_KEY);
          expect(retry).toMatchObject({
            _tag: "Create",
            clientKey: sent.clientKey,
            words: "AB",
            story: {
              sync: {
                sendingNotes: { "0": "AB" },
                noteTries: { "0": ["A", "AB"] },
              },
            },
          });
          if (retry._tag !== "Create") throw new Error("Expected create");
          const retried = yield* reloadAccountStory(retry.story);
          for (const content of ["<p>A</p>", "<p>Changed</p>"]) {
            const stale = acknowledgeParagraphNote(retried, {
              _tag: "Created",
              decision: sent,
              noteId: "own",
              body: { content },
              nextKey: SPARE_KEY,
            });
            expect(stale._tag).toBe("Pending");
            expect(stale.story).toEqual(retried);
          }
          const acknowledged = acknowledgeParagraphNote(retried, {
            _tag: "Created",
            decision: retry,
            noteId: "own",
            body: { content: "<p>A</p>" },
            nextKey: SPARE_KEY,
          });
          expect(acknowledged).toMatchObject({
            _tag: "Update",
            noteId: "own",
            words: "AB",
            story: {
              sync: {
                notes: { "0": "A" },
                noteKeys: {},
                sendingNotes: { "0": "AB" },
              },
            },
          });
          if (acknowledged._tag !== "Update")
            throw new Error("Expected update");
          const known = yield* reloadAccountStory(acknowledged.story);
          const own = { ...row("A"), _id: "own", clientKey: sent.clientKey };
          const deleted = reconcileParagraphNote(
            Struct.assign(known, { notes: {} }),
            0,
            [...rows, own],
            SPARE_KEY,
          );
          expect(deleted).toMatchObject({ _tag: "Remove", noteId: "own" });
          if (deleted._tag !== "Remove") throw new Error("Expected remove");
          const removed = acknowledgeParagraphNote(deleted.story, {
            _tag: "Removed",
            decision: deleted,
          });
          expect(removed.story.sync.noteRows).toEqual(rows);
          expect(
            acknowledgeParagraphNote(removed.story, {
              _tag: "Updated",
              decision: acknowledged,
            }).story,
          ).toEqual(removed.story);
        }
      }),
  );

  it("uses a keyed acknowledgement baseline without adopting another client's newer words", () => {
    const original = story(
      { "0": "AB" },
      {
        sendingNotes: { "0": "AB" },
        noteKeys: { "0": KEY },
        noteTries: { "0": ["A", "AB"] },
      },
    );
    const foreign = { ...row("AB"), _id: "foreign-note", clientKey: NEXT_KEY };
    const decision = reconcileParagraphNote(
      original,
      0,
      [foreign, { ...row("A"), clientKey: KEY }],
      NEXT_KEY,
    );
    expect(decision).toMatchObject({
      _tag: "Update",
      noteId: "note",
      words: "AB",
      story: { sync: { notes: { "0": "A" }, noteIDs: { "0": "note" } } },
    });
    if (decision._tag !== "Update") throw new Error("Expected update");
    const acknowledged = acknowledgeParagraphNote(decision.story, {
      _tag: "Updated",
      decision,
    });
    expect(acknowledged.story.sync.noteRows).toEqual([foreign]);
  });

  it("pulls remote edits and deletion only when local words equal the baseline", () => {
    const original = story(
      { "0": "Old" },
      { notes: { "0": "Old" }, noteIDs: { "0": "note" } },
    );
    const pulled = reconcileParagraphNote(original, 0, [row("Remote")], KEY);
    expect(pulled.story.notes).toEqual({ "0": "Remote" });
    expect(pulled.story.sync.notes).toEqual({ "0": "Remote" });
    const deleted = reconcileParagraphNote(original, 0, [], KEY);
    expect(deleted.story.notes).toEqual({});
    expect(deleted.story.sync.noteIDs).toEqual({});
  });

  it.effect(
    "preserves concurrent remote writing as a separate row after reload",
    () =>
      Effect.gen(function* () {
        const remote = row("Edited on web");
        const original = story(
          { "0": "Local" },
          { notes: { "0": "Old" }, noteIDs: { "0": "note" }, noteRows: [] },
        );
        const decision = reconcileParagraphNote(original, 0, [remote], KEY);
        expect(decision._tag).toBe("Create");
        if (decision._tag !== "Create") throw new Error("Expected create");
        const reloaded = yield* decodeStory(
          yield* encodeStoryJson(decision.story),
        );
        if (reloaded.sync === undefined) throw new Error("Expected sync state");
        const current = Struct.assign(reloaded, { sync: reloaded.sync });
        const acknowledged = acknowledgeParagraphNote(current, {
          _tag: "Created",
          decision,
          noteId: "separate-note",
          body: { content: decision.content },
          nextKey: NEXT_KEY,
        });
        expect(acknowledged.story.notes).toEqual({ "0": "Local" });
        expect(acknowledged.story.sync.noteRows).toEqual([remote]);
        expect(acknowledged.story.sync.noteIDs).toEqual({
          "0": "separate-note",
        });
      }),
  );

  it("does not erase a remotely changed or rich note when local text is deleted", () => {
    const original = story(
      {},
      { notes: { "0": "Hello" }, noteIDs: { "0": "note" } },
    );
    for (const remote of [
      row("Edited on web"),
      row("Hello", "<p><b>Hello</b></p>"),
    ]) {
      const decision = reconcileParagraphNote(original, 0, [remote], KEY);
      expect(decision._tag).toBe("Settled");
      expect(decision.story.sync.noteIDs).toEqual({});
      expect(decision.story.sync.noteRows).toEqual([remote]);
    }
  });

  it("retains an uncertain create after local deletion until its row appears", () => {
    const sent = reconcileParagraphNote(story(), 0, [], KEY);
    const deleted = Struct.assign(sent.story, { notes: {} });
    const uncertain = reconcileParagraphNote(deleted, 0, [], NEXT_KEY);
    expect(uncertain).toMatchObject({
      _tag: "Uncertain",
      story: {
        sync: {
          sendingNotes: { "0": "Hello" },
          noteKeys: { "0": KEY },
          noteTries: { "0": ["Hello"] },
        },
      },
    });
    const resolved = reconcileParagraphNote(
      uncertain.story,
      0,
      [{ ...row(), clientKey: KEY }],
      NEXT_KEY,
    );
    expect(resolved._tag).toBe("Remove");
    if (resolved._tag !== "Remove") throw new Error("Expected remove");
    expect(resolved.story.sync.notes).toEqual({ "0": "Hello" });
    const acknowledged = acknowledgeParagraphNote(resolved.story, {
      _tag: "Removed",
      decision: resolved,
    });
    expect(acknowledged.story.notes).toEqual({});
    expect(acknowledged.story.sync.notes).toEqual({});
    expect(acknowledged.story.sync.noteRows).toEqual([]);
  });

  it.effect(
    "keeps an existing-baseline create pending after deletion and reload without removing foreign edits",
    () =>
      Effect.gen(function* () {
        const old = { ...row("Old"), _id: "old-note" };
        const web = { ...row("Edited on web"), _id: "old-note" };
        const original = story(
          { "0": "Local" },
          { notes: { "0": "Old" }, noteIDs: { "0": "old-note" } },
        );
        const sent = reconcileParagraphNote(original, 0, [web], KEY);
        expect(sent._tag).toBe("Create");
        const deleted = Struct.assign(sent.story, { notes: {} });
        const sameWords = { ...row("Local"), _id: "old-note" };
        const other = { ...sameWords, _id: "other-note", clientKey: NEXT_KEY };
        for (const rows of [[], [web], [old], [sameWords], [other]]) {
          const uncertain = reconcileParagraphNote(deleted, 0, rows, NEXT_KEY);
          expect(uncertain).toMatchObject({
            _tag: "Uncertain",
            story: {
              notes: {},
              sync: {
                notes: { "0": "Old" },
                noteIDs: { "0": "old-note" },
                sendingNotes: { "0": "Local" },
                noteKeys: { "0": KEY },
                noteTries: { "0": ["Local"] },
              },
            },
          });
          const json = yield* encodeStoryJson(uncertain.story);
          const reloaded = yield* decodeStory(json);
          if (reloaded.sync === undefined)
            throw new Error("Expected sync state");
          const restored = Struct.assign(reloaded, { sync: reloaded.sync });
          const foreign = rows[0] ?? web;
          const own = { ...row("Local"), _id: "late-note", clientKey: KEY };
          const resolved = reconcileParagraphNote(
            restored,
            0,
            [foreign, own],
            NEXT_KEY,
          );
          expect(resolved).toMatchObject({
            _tag: "Remove",
            noteId: "late-note",
          });
          if (resolved._tag !== "Remove") throw new Error("Expected remove");
          const removed = acknowledgeParagraphNote(resolved.story, {
            _tag: "Removed",
            decision: resolved,
          });
          expect(removed.story.notes).toEqual({});
          expect(removed.story.sync.noteIDs).toEqual({});
          expect(removed.story.sync.noteRows).toEqual([foreign]);
          const edited = {
            ...own,
            contentPlain: "Changed",
            content: "<p>Changed</p>",
          };
          const preserved = reconcileParagraphNote(
            restored,
            0,
            [foreign, edited],
            NEXT_KEY,
          );
          expect(preserved._tag).toBe("Settled");
          expect(preserved.story.sync.noteRows).toEqual([foreign, edited]);
        }
      }),
  );

  it.effect(
    "keeps another client's identical note separate through reload and late creation",
    () =>
      Effect.gen(function* () {
        const web = { ...row("Edited on web"), _id: "old-note" };
        const foreign = {
          ...row("Local"),
          _id: "foreign-note",
          clientKey: NEXT_KEY,
        };
        const original = story(
          { "0": "Local" },
          { notes: { "0": "Old" }, noteIDs: { "0": "old-note" } },
        );
        const sent = reconcileParagraphNote(original, 0, [web], KEY);
        expect(sent._tag).toBe("Create");
        const reloaded = yield* decodeStory(yield* encodeStoryJson(sent.story));
        if (reloaded.sync === undefined) throw new Error("Expected sync state");
        const restored = Struct.assign(reloaded, { sync: reloaded.sync });
        const retry = reconcileParagraphNote(
          restored,
          0,
          [foreign, web],
          NEXT_KEY,
        );
        expect(retry).toMatchObject({
          _tag: "Create",
          clientKey: KEY,
          retry: true,
          story: {
            sync: {
              notes: { "0": "Old" },
              noteIDs: { "0": "old-note" },
              sendingNotes: { "0": "Local" },
              noteKeys: { "0": KEY },
              noteTries: { "0": ["Local"] },
            },
          },
        });
        const saved = yield* decodeStory(yield* encodeStoryJson(retry.story));
        if (saved.sync === undefined) throw new Error("Expected sync state");
        const resumed = Struct.assign(saved, { sync: saved.sync });
        const own = { ...row("Local"), _id: "own-note", clientKey: KEY };
        const rows = [foreign, web, own];
        const accepted = reconcileParagraphNote(resumed, 0, rows, NEXT_KEY);
        expect(accepted).toMatchObject({
          _tag: "Settled",
          story: {
            sync: { notes: { "0": "Local" }, noteIDs: { "0": "own-note" } },
          },
        });
        const reopened = yield* decodeStory(
          yield* encodeStoryJson(accepted.story),
        );
        if (reopened.sync === undefined) throw new Error("Expected sync state");
        const removed = reconcileParagraphNote(
          Struct.assign(reopened, { sync: reopened.sync, notes: {} }),
          0,
          rows,
          NEXT_KEY,
        );
        expect(removed).toMatchObject({ _tag: "Remove", noteId: "own-note" });
        if (removed._tag !== "Remove") throw new Error("Expected remove");
        const acknowledged = acknowledgeParagraphNote(removed.story, {
          _tag: "Removed",
          decision: removed,
        });
        expect(acknowledged.story.sync.noteRows).toEqual([foreign, web]);
        expect(acknowledged.story.sync.noteKeys).toEqual({});
      }),
  );

  it("matches text for legacy rows and known owned rows, not unrelated keyed rows", () => {
    const original = story(
      { "0": "Local" },
      { notes: { "0": "Old" }, noteIDs: { "0": "old-note" } },
    );
    const foreign = {
      ...row("Local"),
      _id: "foreign-note",
      clientKey: NEXT_KEY,
    };
    const rejected = reconcileParagraphNote(original, 0, [foreign], KEY);
    expect(rejected).toMatchObject({ _tag: "Create", clientKey: KEY });
    for (const compatible of [
      { ...row("Local"), _id: "legacy-note" },
      { ...row("Local"), _id: "old-note", clientKey: NEXT_KEY },
    ]) {
      const accepted = reconcileParagraphNote(original, 0, [compatible], KEY);
      expect(accepted._tag).toBe("Settled");
      expect(accepted.story.sync.noteIDs).toEqual({ "0": compatible._id });
    }
  });

  it.effect(
    "acknowledges only sent words while preserving typing or deletion during flight",
    () =>
      Effect.gen(function* () {
        const decision = reconcileParagraphNote(
          story({ "0": "A" }),
          0,
          [],
          KEY,
        );
        if (decision._tag !== "Create") throw new Error("Expected create");
        for (const notes of [{ "0": "AB", "1": "New" }, { "1": "New" }]) {
          const current = yield* reloadAccountStory(
            Struct.assign(decision.story, { notes, position: 1 }),
          );
          const acknowledged = acknowledgeParagraphNote(current, {
            _tag: "Created",
            decision,
            noteId: "note",
            body: { content: "<p>A</p>" },
            nextKey: NEXT_KEY,
          });
          expect(acknowledged._tag).toBe("Pending");
          expect(acknowledged.story.notes).toEqual(notes);
          expect(acknowledged.story.position).toBe(1);
          expect(acknowledged.story.sync.notes).toEqual({ "0": "A" });
          expect(acknowledged.story.sync.noteIDs).toEqual({ "0": "note" });
        }
      }),
  );

  it("does not replace account-note rows edited while a write was in flight", () => {
    const decision = reconcileParagraphNote(story(), 0, [], KEY);
    if (decision._tag !== "Create") throw new Error("Expected create");
    const other = { ...row("Other writing"), _id: "other" };
    const changedRows = [other, { ...row(), clientKey: KEY }];
    const current = Struct.assign(decision.story, {
      sync: Struct.assign(decision.story.sync, { noteRows: changedRows }),
    });
    const acknowledged = acknowledgeParagraphNote(current, {
      _tag: "Created",
      decision,
      noteId: "note",
      body: { content: decision.content },
      nextKey: NEXT_KEY,
    });
    expect(acknowledged.story.sync.noteRows).toEqual([other]);
  });

  it("keeps writing restored during a removal pending after acknowledgement", () => {
    const original = story(
      {},
      { notes: { "0": "Hello" }, noteIDs: { "0": "note" } },
    );
    const decision = reconcileParagraphNote(original, 0, [row()], KEY);
    if (decision._tag !== "Remove") throw new Error("Expected remove");
    const current = Struct.assign(decision.story, {
      notes: { "0": "Restored" },
    });
    const acknowledged = acknowledgeParagraphNote(current, {
      _tag: "Removed",
      decision,
    });
    expect(acknowledged._tag).toBe("Pending");
    expect(acknowledged.story.notes).toEqual({ "0": "Restored" });
    expect(acknowledged.story.sync.notes).toEqual({});
    expect(acknowledged.story.sync.noteIDs).toEqual({});
  });

  it("keeps other paragraph attempts and multiple remote notes intact", () => {
    const original = story(
      { "0": "Hello" },
      { noteKeys: { "1": NEXT_KEY }, sendingNotes: { "1": "Another" } },
    );
    const rows = [row(), { ...row("Second"), _id: "second" }];
    const decision = reconcileParagraphNote(original, 0, rows, KEY);
    expect(decision._tag).toBe("Settled");
    expect(decision.story.sync.noteKeys).toEqual({ "1": NEXT_KEY });
    expect(decision.story.sync.sendingNotes).toEqual({ "1": "Another" });
    expect(decision.story.sync.noteRows).toEqual([rows[1]]);
  });
});
