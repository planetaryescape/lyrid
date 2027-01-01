import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option, Result, Schema, Struct } from "effect";
import {
  DEFAULT_SERVER_ORIGIN,
  parseServerOrigin,
} from "../src/discovery/ServerOrigin";
import { ReaderId } from "../src/identity/ReaderModels";
import { localAccountKey } from "../src/library/AccountKey";
import {
  canReleaseStory,
  hasPendingSync,
  holdsUnsentWords,
  storyShelfKey,
} from "../src/library/UnsentChanges";
import { decodeStory, type Story } from "../src/story/StoryCodec";
import type {
  AnswerThread,
  DefinitionRecord,
  KeptDraft,
  PassageInk,
  ReaderSync,
  ReadingTime,
} from "../src/story/StoryParts";
import {
  StoryId,
  SwiftDate,
  SwiftUuid,
  UnixMillis,
} from "../src/story/SwiftPrimitives";

const SWIFT_FIXTURE_PATH = resolve(
  process.cwd(),
  "test/fixtures/swift-story-library.json",
);
const FIXTURE_WIRE = Schema.decodeUnknownSync(
  Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
)(JSON.parse(readFileSync(SWIFT_FIXTURE_PATH, "utf8")));

const ACCOUNT_A = Result.getOrThrow(
  localAccountKey(DEFAULT_SERVER_ORIGIN, ReaderId.make("synthetic_reader")),
);
const ACCOUNT_B = Result.getOrThrow(
  localAccountKey(DEFAULT_SERVER_ORIGIN, ReaderId.make("other_reader")),
);
const STORY_ID = StoryId.make("A1111111-1111-4111-8111-111111111111");
const TWIN_ID = StoryId.make("B2222222-2222-4222-8222-222222222222");
const INK_ID_UPPER = SwiftUuid.make("DEADBEEF-DEAD-4EEF-8EEF-DEADBEEF0001");
const INK_ID_LOWER = SwiftUuid.make("deadbeef-dead-4eef-8eef-deadbeef0001");
const VISIT_ID = SwiftUuid.make("11223344-5566-4777-8888-99AABBCCDDEE");
const LOOKUP_ID = SwiftUuid.make("44444444-4444-4444-8444-444444444444");
const TIME_ID = SwiftUuid.make("C1111111-1111-4111-8111-111111111111");
const REPLY_ID = SwiftUuid.make("12345678-1234-4123-8123-1234567890AB");
const ATTEMPT_ID = SwiftUuid.make("66666666-6666-4666-8666-666666666666");
const STAMP_DATE = SwiftDate.make(799125000);
const REPLY_TIME = UnixMillis.make(1_778_430_500_000);

function makeInk(overrides: Partial<PassageInk> = {}): PassageInk {
  return {
    id: INK_ID_UPPER,
    remote: "h1",
    paragraph: 0,
    text: "First",
    offset: 0,
    kind: "highlight",
    color: "yellow",
    imported: false,
    ...overrides,
  };
}

function makeLookup(
  overrides: Partial<DefinitionRecord> = {},
): DefinitionRecord {
  return {
    id: LOOKUP_ID,
    word: "first",
    sentence: "First paragraph.",
    occurrence: 0,
    paragraph: 0,
    sense: "Coming before all others.",
    date: STAMP_DATE,
    ...overrides,
  };
}

function makeThread(overrides: Partial<AnswerThread> = {}): AnswerThread {
  return {
    id: "thread-1",
    remoteID: "remote-thread-1",
    mode: "ask",
    selection: "First",
    turns: [{ role: "user", content: "Why?" }],
    onDevice: false,
    kept: true,
    dirty: false,
    ...overrides,
  };
}

function makeDraft(): KeptDraft {
  return {
    words: "Unfinished note",
    quote: "First",
    attempt: { id: ATTEMPT_ID, seen: new Set(), sent: [] },
    date: STAMP_DATE,
  };
}

function makeReadingTime(): ReadingTime {
  return {
    id: TIME_ID,
    start: STAMP_DATE,
    end: SwiftDate.make(799125030),
    active: 25_000,
    visible: 30_000,
  };
}

function makeSync(overrides: Partial<ReaderSync> = {}): ReaderSync {
  return {
    article: "article-1",
    unitKey: "unit-0",
    notes: { "0": "Synced note" },
    noteIDs: { "0": "n0" },
    marks: { "0": "m0" },
    answers: { "0": "Synced answer" },
    answerIDs: { "0": "a0" },
    otherMarks: new Set(),
    favorite: false,
    saved: false,
    finished: false,
    position: 1,
    visit: VISIT_ID,
    started: STAMP_DATE,
    ...overrides,
  };
}

function makeSyncedAccountStory(
  storyOverrides: Partial<Story> = {},
  syncOverrides: Partial<ReaderSync> = {},
): Story {
  return {
    id: STORY_ID,
    title: "Synced Account Story",
    paragraphs: ["First paragraph.", "Second paragraph."],
    remoteID: "article-1?unit=0",
    accountID: ACCOUNT_A,
    position: 1,
    audioPosition: 0,
    finished: false,
    favorite: false,
    marks: new Set([0]),
    notes: { "0": "Synced note" },
    summary: "",
    keptAnswers: { "0": "Synced answer" },
    sync: makeSync(syncOverrides),
    ...storyOverrides,
  };
}

describe("UnsentChanges", () => {
  it.effect(
    "evaluates Swift fixture stories for pending sync, unsent words, shelf keys, and release",
    () =>
      Effect.gen(function* () {
        const [minimalWire, ferryWire, accountWire] = FIXTURE_WIRE;
        const minimal = yield* decodeStory(JSON.stringify(minimalWire));
        const ferry = yield* decodeStory(JSON.stringify(ferryWire));
        const account = yield* decodeStory(JSON.stringify(accountWire));

        expect(hasPendingSync(minimal)).toBe(false);
        expect(holdsUnsentWords(minimal)).toBe(false);
        expect(storyShelfKey(minimal)).toEqual(Option.none());
        expect(canReleaseStory(minimal, ACCOUNT_A, new Set(), [])).toBe(false);

        expect(hasPendingSync(ferry)).toBe(false);
        expect(holdsUnsentWords(ferry)).toBe(true);
        expect(storyShelfKey(ferry)).toEqual(Option.none());
        expect(canReleaseStory(ferry, ACCOUNT_A, new Set(), [])).toBe(false);

        expect(hasPendingSync(account)).toBe(true);
        expect(holdsUnsentWords(account)).toBe(true);
        expect(storyShelfKey(account)).toEqual(Option.none());
        expect(canReleaseStory(account, ACCOUNT_A, new Set(), [])).toBe(false);
      }),
  );

  it("treats reconciled stories, empty/absent equivalents, and case-variant ink UUIDs as clean", () => {
    const clean = makeSyncedAccountStory(
      {
        ink: new Map([[INK_ID_UPPER, makeInk({ id: INK_ID_UPPER })]]),
        threads: [
          makeThread(),
          makeThread({ id: "t-local", localOnly: true, dirty: true }),
        ],
        pencil: { "0": "Local sketch" },
        audioPosition: 2,
      },
      {
        ink: new Map([[INK_ID_LOWER, makeInk({ id: INK_ID_LOWER })]]),
        sendingNotes: {},
        impressions: [],
        droppedThreads: [],
        hiddenRemarks: [],
        queuedReplies: [],
      },
    );

    expect(hasPendingSync(clean)).toBe(false);
    expect(holdsUnsentWords(clean)).toBe(false);
    expect(canReleaseStory(clean, ACCOUNT_A, new Set(), [])).toBe(true);

    const emptyEquivalent = Struct.omit(
      makeSyncedAccountStory(
        {
          marks: new Set(),
          notes: {},
          ink: new Map(),
          readingTimes: new Map(),
          drafts: {},
        },
        {
          marks: {},
          notes: {},
          answers: {},
          saved: false,
          impressions: [],
        },
      ),
      ["keptAnswers"],
    );

    expect(hasPendingSync(emptyEquivalent)).toBe(false);
    expect(holdsUnsentWords(emptyEquivalent)).toBe(false);
    expect(canReleaseStory(emptyEquivalent, ACCOUNT_A, new Set(), [])).toBe(
      true,
    );
  });

  it("detects every ReaderSync.pending condition and matches Swift nil/localOnly semantics", () => {
    const pendingCases: ReadonlyArray<readonly [string, Story]> = [
      [
        "sendingNotes",
        makeSyncedAccountStory({}, { sendingNotes: { "1": "In flight" } }),
      ],
      [
        "readingTimes",
        makeSyncedAccountStory({
          readingTimes: new Map([[TIME_ID, makeReadingTime()]]),
        }),
      ],
      [
        "notes edited",
        makeSyncedAccountStory({ notes: { "0": "Edited note" } }),
      ],
      [
        "notes empty string vs absent",
        makeSyncedAccountStory({ notes: { "0": "Synced note", "1": "" } }),
      ],
      [
        "dictionaryLookups without localOnly",
        makeSyncedAccountStory({ dictionaryLookups: [makeLookup()] }),
      ],
      [
        "dictionaryLookups localOnly false",
        makeSyncedAccountStory({
          dictionaryLookups: [makeLookup({ localOnly: false })],
        }),
      ],
      [
        "sendingStroke",
        makeSyncedAccountStory({}, { sendingStroke: makeInk() }),
      ],
      [
        "ink added",
        makeSyncedAccountStory({ ink: new Map([[INK_ID_UPPER, makeInk()]]) }),
      ],
      [
        "ink color changed",
        makeSyncedAccountStory(
          { ink: new Map([[INK_ID_UPPER, makeInk({ color: "pink" })]]) },
          { ink: new Map([[INK_ID_UPPER, makeInk({ color: "yellow" })]]) },
        ),
      ],
      [
        "ink pieces undefined vs empty array",
        makeSyncedAccountStory(
          { ink: new Map([[INK_ID_UPPER, makeInk({ pieces: [] })]]) },
          { ink: new Map([[INK_ID_UPPER, makeInk()]]) },
        ),
      ],
      [
        "ink pieces content changed",
        makeSyncedAccountStory(
          {
            ink: new Map([
              [
                INK_ID_UPPER,
                makeInk({ pieces: [{ paragraph: 0, offset: 0, length: 4 }] }),
              ],
            ]),
          },
          {
            ink: new Map([
              [
                INK_ID_UPPER,
                makeInk({ pieces: [{ paragraph: 0, offset: 0, length: 5 }] }),
              ],
            ]),
          },
        ),
      ],
      ["marks added", makeSyncedAccountStory({ marks: new Set([0, 1]) })],
      ["marks removed", makeSyncedAccountStory({ marks: new Set() })],
      ["favorite changed", makeSyncedAccountStory({ favorite: true })],
      ["saved true vs false", makeSyncedAccountStory({ saved: true })],
      [
        "saved absent vs sync true",
        makeSyncedAccountStory({}, { saved: true }),
      ],
      ["finished changed", makeSyncedAccountStory({ finished: true })],
      ["position changed", makeSyncedAccountStory({ position: 0 })],
      ["reflection nil vs empty", makeSyncedAccountStory({ reflection: "" })],
      ["rating nil vs zero", makeSyncedAccountStory({ rating: 0 })],
      [
        "keptAnswers mismatch",
        makeSyncedAccountStory({ keptAnswers: { "0": "Changed" } }),
      ],
      [
        "impressions added",
        makeSyncedAccountStory({ impressions: ["calm"] }, { impressions: [] }),
      ],
      [
        "impressions reordered",
        makeSyncedAccountStory(
          { impressions: ["bright", "calm"] },
          { impressions: ["calm", "bright"] },
        ),
      ],
      ["response nil vs empty", makeSyncedAccountStory({ response: "" })],
      [
        "droppedThreads",
        makeSyncedAccountStory({}, { droppedThreads: ["t-old"] }),
      ],
      [
        "kept dirty remote thread",
        makeSyncedAccountStory({ threads: [makeThread({ dirty: true })] }),
      ],
      ["hiddenRemarks", makeSyncedAccountStory({}, { hiddenRemarks: ["r1"] })],
      [
        "queuedReplies",
        makeSyncedAccountStory(
          {},
          {
            queuedReplies: [
              {
                id: REPLY_ID,
                annotationId: "r1",
                anchorText: "First",
                words: "Reply",
                createdAt: REPLY_TIME,
              },
            ],
          },
        ),
      ],
    ];

    for (const [label, story] of pendingCases) {
      expect(hasPendingSync(story), label).toBe(true);
    }

    const nonPendingCases: ReadonlyArray<readonly [string, Story]> = [
      [
        "dictionaryLookups localOnly true",
        makeSyncedAccountStory({
          dictionaryLookups: [makeLookup({ localOnly: true })],
        }),
      ],
      [
        "unkept dirty thread",
        makeSyncedAccountStory({
          threads: [makeThread({ kept: false, dirty: true })],
        }),
      ],
      ["drafts only", makeSyncedAccountStory({ drafts: { d1: makeDraft() } })],
      [
        "sync absent",
        Struct.omit(makeSyncedAccountStory({ notes: { "0": "Local" } }), [
          "sync",
        ]),
      ],
    ];

    for (const [label, story] of nonPendingCases) {
      expect(hasPendingSync(story), label).toBe(false);
    }
  });

  it("matches Swift Story.holdsUnsentWords including local-only lookups, non-account threads, drafts, and missing sync baseline", () => {
    const unsentCases: ReadonlyArray<readonly [string, Story]> = [
      [
        "localOnly dictionary lookup",
        makeSyncedAccountStory({
          dictionaryLookups: [makeLookup({ localOnly: true })],
        }),
      ],
      [
        "sendingNotes",
        makeSyncedAccountStory({}, { sendingNotes: { "1": "Sending" } }),
      ],
      [
        "sendingStroke",
        makeSyncedAccountStory({}, { sendingStroke: makeInk() }),
      ],
      ["notes diff", makeSyncedAccountStory({ notes: {} })],
      [
        "ink diff",
        makeSyncedAccountStory({ ink: new Map([[INK_ID_UPPER, makeInk()]]) }),
      ],
      ["marks diff", makeSyncedAccountStory({ marks: new Set([0, 1]) })],
      [
        "keptAnswers diff",
        Struct.omit(makeSyncedAccountStory(), ["keptAnswers"]),
      ],
      ["reflection diff", makeSyncedAccountStory({ reflection: "Thought" })],
      ["response diff", makeSyncedAccountStory({ response: "Answer" })],
      [
        "droppedThreads",
        makeSyncedAccountStory({}, { droppedThreads: ["t1"] }),
      ],
      [
        "kept dirty thread",
        makeSyncedAccountStory({ threads: [makeThread({ dirty: true })] }),
      ],
      [
        "thread without remoteID",
        makeSyncedAccountStory({
          threads: [Struct.omit(makeThread(), ["remoteID"])],
        }),
      ],
      [
        "unkept thread with remoteID",
        makeSyncedAccountStory({ threads: [makeThread({ kept: false })] }),
      ],
      [
        "refused thread",
        makeSyncedAccountStory({ threads: [makeThread({ refused: true })] }),
      ],
      ["drafts", makeSyncedAccountStory({ drafts: { k1: makeDraft() } })],
      [
        "no sync with local notes",
        Struct.omit(
          makeSyncedAccountStory({
            notes: { "0": "Written without sync" },
            marks: new Set(),
          }),
          ["sync", "keptAnswers"],
        ),
      ],
    ];

    for (const [label, story] of unsentCases) {
      expect(holdsUnsentWords(story), label).toBe(true);
    }

    const syncOnlyStory = makeSyncedAccountStory(
      {
        favorite: true,
        saved: true,
        finished: true,
        position: 0,
        rating: 5,
        impressions: ["calm"],
        readingTimes: new Map([[TIME_ID, makeReadingTime()]]),
      },
      {
        hiddenRemarks: ["r1"],
        queuedReplies: [
          {
            id: REPLY_ID,
            annotationId: "r1",
            anchorText: "First",
            words: "Reply",
            createdAt: REPLY_TIME,
          },
        ],
      },
    );
    expect(hasPendingSync(syncOnlyStory)).toBe(true);
    expect(holdsUnsentWords(syncOnlyStory)).toBe(false);

    const bareWithoutSync = Struct.omit(
      makeSyncedAccountStory({
        marks: new Set(),
        notes: {},
      }),
      ["sync", "keptAnswers"],
    );
    expect(holdsUnsentWords(bareWithoutSync)).toBe(false);
  });

  it.effect(
    "builds collision-free StoryShelfKey values and omits parted or unowned stories",
    () =>
      Effect.gen(function* () {
        const custom = yield* parseServerOrigin("https://read.example.org");
        const customAccount = Result.getOrThrow(
          localAccountKey(custom, ReaderId.make("synthetic_reader")),
        );

        const base = makeSyncedAccountStory();
        const same = makeSyncedAccountStory({ id: TWIN_ID, parted: false });
        const diffAccount = makeSyncedAccountStory({
          accountID: customAccount,
        });
        const diffRemote = makeSyncedAccountStory({
          remoteID: "article-1?unit=1",
        });
        const diffUnitKey = makeSyncedAccountStory({}, { unitKey: "unit-1" });
        const absentUnitKey = makeSyncedAccountStory({
          sync: Struct.omit(makeSync(), ["unitKey"]),
        });
        const emptyUnitKey = makeSyncedAccountStory({}, { unitKey: "" });

        expect(storyShelfKey(base)).toEqual(storyShelfKey(same));
        expect(Option.isSome(storyShelfKey(base))).toBe(true);
        expect(storyShelfKey(base)).not.toEqual(storyShelfKey(diffAccount));
        expect(storyShelfKey(base)).not.toEqual(storyShelfKey(diffRemote));
        expect(storyShelfKey(base)).not.toEqual(storyShelfKey(diffUnitKey));
        expect(storyShelfKey(absentUnitKey)).toEqual(
          storyShelfKey(emptyUnitKey),
        );

        const leftPipe = makeSyncedAccountStory(
          { accountID: "a|b", remoteID: "c" },
          { unitKey: "" },
        );
        const rightPipe = makeSyncedAccountStory(
          { accountID: "a", remoteID: "b|c" },
          { unitKey: "" },
        );
        expect(storyShelfKey(leftPipe)).not.toEqual(storyShelfKey(rightPipe));

        expect(storyShelfKey(makeSyncedAccountStory({ parted: true }))).toEqual(
          Option.none(),
        );
        expect(storyShelfKey(Struct.omit(base, ["accountID"]))).toEqual(
          Option.none(),
        );
        expect(storyShelfKey(Struct.omit(base, ["remoteID"]))).toEqual(
          Option.none(),
        );
      }),
  );

  it.effect(
    "enforces every Library.canRelease guard including account/server ownership, active reading, and twin shelf matching",
    () =>
      Effect.gen(function* () {
        const custom = yield* parseServerOrigin("https://read.example.org");
        const customAccount = Result.getOrThrow(
          localAccountKey(custom, ReaderId.make("synthetic_reader")),
        );

        const clean = makeSyncedAccountStory();
        const sameShelfTwin = makeSyncedAccountStory({ id: TWIN_ID });
        const otherShelfTwin = makeSyncedAccountStory(
          { id: TWIN_ID },
          { unitKey: "unit-other" },
        );
        const partedTwin = makeSyncedAccountStory({
          id: TWIN_ID,
          parted: true,
        });

        expect(
          canReleaseStory(clean, ACCOUNT_A, new Set(), [
            otherShelfTwin,
            partedTwin,
          ]),
        ).toBe(true);

        expect(canReleaseStory(clean, null, new Set(), [])).toBe(false);
        expect(canReleaseStory(clean, ACCOUNT_B, new Set(), [])).toBe(false);
        expect(canReleaseStory(clean, customAccount, new Set(), [])).toBe(
          false,
        );
        expect(
          canReleaseStory(
            Struct.omit(clean, ["accountID"]),
            ACCOUNT_A,
            new Set(),
            [],
          ),
        ).toBe(false);
        expect(
          canReleaseStory(
            Struct.omit(clean, ["sync"]),
            ACCOUNT_A,
            new Set(),
            [],
          ),
        ).toBe(false);
        expect(
          canReleaseStory(
            makeSyncedAccountStory({ parted: true }),
            ACCOUNT_A,
            new Set(),
            [],
          ),
        ).toBe(false);
        expect(
          canReleaseStory(
            makeSyncedAccountStory({ favorite: true }),
            ACCOUNT_A,
            new Set(),
            [],
          ),
        ).toBe(false);
        expect(
          canReleaseStory(
            makeSyncedAccountStory({ drafts: { d1: makeDraft() } }),
            ACCOUNT_A,
            new Set(),
            [],
          ),
        ).toBe(false);
        expect(canReleaseStory(clean, ACCOUNT_A, new Set([STORY_ID]), [])).toBe(
          false,
        );
        expect(
          canReleaseStory(
            clean,
            ACCOUNT_A,
            new Set([StoryId.make(STORY_ID.toLowerCase())]),
            [],
          ),
        ).toBe(false);
        expect(
          canReleaseStory(clean, ACCOUNT_A, new Set(), [sameShelfTwin]),
        ).toBe(false);

        const noRemote = Struct.omit(clean, ["remoteID"]);
        expect(
          canReleaseStory(noRemote, ACCOUNT_A, new Set(), [sameShelfTwin]),
        ).toBe(true);
        expect(
          canReleaseStory(noRemote, ACCOUNT_A, new Set(), [partedTwin]),
        ).toBe(false);
      }),
  );
});
