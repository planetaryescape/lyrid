import { Effect, Layer, Struct } from "effect";
import { LocalAccountKey } from "../../src/library/AccountKey";
import {
  type AccountStoryDocument,
  type AcknowledgeAccountParagraphNoteInput,
  type PreparedAccountParagraphNote,
  type PrepareAccountParagraphNoteInput,
} from "../../src/library/LibraryModels";
import {
  LibraryPersistence,
  LibraryPersistenceError,
  StoreRevision,
  type LibraryCommitRequest,
  type PersistedStoryRow,
  type LibraryStoreSnapshot,
} from "../../src/library/LibraryPersistence";
import { ReadingLibraryLive } from "../../src/library/ReadingLibrary";
import {
  decodeStory,
  encodeStoredStoryRow,
  type Story,
} from "../../src/story/StoryCodec";
import { StoryId, SwiftUuid } from "../../src/story/SwiftPrimitives";
import type { NoteRow } from "../../src/sync/NoteQueries";

export const account = LocalAccountKey.make("qa142-reader");
export const other = LocalAccountKey.make(
  "https://qa142.example.invalid|qa142-reader",
);
export const storyId = StoryId.make("142AAAAA-1234-4234-8234-123456789ABC");
export const twinId = StoryId.make("142BBBBB-1234-4234-8234-123456789ABC");
export const scope = {
  articleId: "qa142-article",
  unitIndex: 0,
  unitKey: "qa142-unit",
};
export const key = SwiftUuid.make("142abcde-1234-4234-8234-123456789abc");
export const nextKey = SwiftUuid.make("142FEDCB-5678-4678-8678-987654321ABC");
export const row = (words: string, id = "note"): NoteRow => ({
  ...scope,
  _id: id,
  selectedText: "First verse.",
  contentPlain: words,
  content: `<p>${words}</p>`,
  paragraphIndex: 0,
});

export const prepareInput = (
  document: AccountStoryDocument,
  rows: ReadonlyArray<NoteRow> = [],
): PrepareAccountParagraphNoteInput => ({
  storyId,
  paragraphIndex: 0,
  expectedGeneration: document.generation,
  expectedAccountEpoch: document.accountEpoch,
  scope,
  rows,
  nextKey: key,
});

export function receipt(prepared: PreparedAccountParagraphNote) {
  if (prepared.acknowledgement === undefined)
    throw new Error("Expected actionable receipt");
  return prepared.acknowledgement;
}

export const created = (
  content = "<p>A</p>",
  noteId = "note",
): Extract<
  AcknowledgeAccountParagraphNoteInput["outcome"],
  { readonly _tag: "Created" }
> => ({
  _tag: "Created",
  noteId,
  body: { content },
  nextKey,
});

export const makeNoteFixture = Effect.fn("NoteFixture.make")(function* (
  local: string = "A",
  baseline?: string,
) {
  const story = yield* decodeStory(
    JSON.stringify({
      id: storyId,
      title: "Synthetic note",
      paragraphs: ["First verse.", "Second verse."],
      position: 0,
      audioPosition: 0,
      finished: false,
      favorite: false,
      marks: [],
      notes: { "0": local },
      summary: "",
      accountID: account,
      remoteID: scope.articleId,
      scripture: { reference: "Synthetic 1:1" },
      sync: {
        article: scope.articleId,
        unit: scope.unitIndex,
        unitKey: scope.unitKey,
        notes: baseline === undefined ? {} : { "0": baseline },
        noteIDs: baseline === undefined ? {} : { "0": "note" },
        marks: {},
        answers: {},
        answerIDs: {},
        otherMarks: [],
        favorite: false,
        saved: false,
        finished: false,
        position: 0,
        visit: "142EEEEE-1234-4234-8234-123456789ABC",
        started: 0,
      },
    }),
  );
  const initial = yield* Effect.all([
    encodeStoredStoryRow(story, 70),
    encodeStoredStoryRow(Struct.assign(story, { id: twinId }), 60),
    encodeStoredStoryRow(
      Struct.assign(story, {
        id: StoryId.make("142CCCCC-1234-4234-8234-123456789ABC"),
        accountID: other,
      }),
      90,
    ),
    encodeStoredStoryRow(
      Struct.assign(Struct.omit(story, ["accountID", "remoteID", "sync"]), {
        id: StoryId.make("142DDDDD-1234-4234-8234-123456789ABC"),
      }),
      100,
    ),
  ]);
  const originals = initial.map((value) => ({
    ...value,
    id: value.id.toLowerCase(),
  }));
  const rows = new Map<string, PersistedStoryRow>(
    originals.map((value) => [value.id, value]),
  );
  let revision = StoreRevision.make(3);
  let hook = Effect.void;
  let loseReply = false;
  const commits: Array<LibraryCommitRequest> = [];
  const layer = Layer.succeed(
    LibraryPersistence,
    LibraryPersistence.of({
      read: Effect.sync((): LibraryStoreSnapshot => ({
        _tag: "sqlite",
        userVersion: 1,
        revision,
        rows: [...rows.values()],
      })),
      commit: Effect.fn("NoteFixture.commit")(function* (request) {
        const waiting = hook;
        hook = Effect.void;
        yield* waiting;
        commits.push(request);
        if (request.expectedRevision !== revision) {
          return yield* new LibraryPersistenceError({ reason: "stale_commit" });
        }
        for (const value of request.rows) rows.set(value.id, value);
        revision = StoreRevision.make(revision + 1);
        if (loseReply) {
          loseReply = false;
          return yield* new LibraryPersistenceError({ reason: "unavailable" });
        }
        return { revision };
      }),
    }),
  );
  return {
    layer: ReadingLibraryLive.pipe(Layer.provide(layer)),
    commits,
    originals,
    rows,
    story: () =>
      decodeStory(rows.get(storyId.toLowerCase())?.body ?? new Uint8Array()),
    pause: (waiting: Effect.Effect<void>) => {
      hook = waiting;
    },
    loseReply: () => {
      loseReply = true;
    },
    replace: Effect.fn("NoteFixture.replace")(function* (updated: Story) {
      const value = yield* encodeStoredStoryRow(updated, 70);
      rows.set(storyId.toLowerCase(), { ...value, id: storyId.toLowerCase() });
      revision = StoreRevision.make(revision + 1);
    }),
  };
});
