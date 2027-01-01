import { expect, it } from "@effect/vitest";
import { Effect, Result } from "effect";
import { PersistedServerOrigin } from "../src/discovery/PersistedServerOrigin";
import { DEFAULT_SERVER_ORIGIN } from "../src/discovery/ServerOrigin";
import { ReaderId } from "../src/identity/ReaderModels";
import { localAccountKey } from "../src/library/AccountKey";
import {
  type LibraryStoreSnapshot,
  StoreRevision,
} from "../src/library/LibraryPersistence";
import {
  ServerUnsentSummaryUnknown,
  summarizeServerUnsent,
} from "../src/library/ServerUnsentSummary";
import { hasPendingSync, holdsUnsentWords } from "../src/library/UnsentChanges";
import {
  encodeLegacyLibrary,
  encodeStoredStoryRow,
  type Story,
  type StoryCodecError,
} from "../src/story/StoryCodec";
import type { ReaderSync } from "../src/story/StoryParts";
import {
  StoryId,
  SwiftDate,
  SwiftUuid,
  UnixMillis,
} from "../src/story/SwiftPrimitives";

const hosted = PersistedServerOrigin.make(DEFAULT_SERVER_ORIGIN);
const custom = PersistedServerOrigin.make("https://custom.example.test");
const hostedPort = PersistedServerOrigin.make(`${hosted}:8443`);
const unrelated = PersistedServerOrigin.make("https://unrelated.example.test");
const origins = [hosted, custom, hostedPort, unrelated];
const revision = StoreRevision.make(17);
const first = "A1111111-1111-4111-8111-111111111111";
const second = "B2222222-2222-4222-8222-222222222222";
const third = "C3333333-3333-4333-8333-333333333333";
const fourth = "D4444444-4444-4444-8444-444444444444";
const privateText = "synthetic private writing";
const ambiguousOwners = [
  Result.getOrThrow(localAccountKey(custom, ReaderId.make("reader|part"))),
  Result.getOrThrow(localAccountKey(custom, ReaderId.make("reader"))),
  `${hosted}|reader`,
  "https://custom.example.test:8443|reader",
  "https://custom.example.test.evil.test|reader",
  "https://other.example.test|reader",
  "HTTPS://CUSTOM.EXAMPLE.TEST/|reader",
  "reader|legacy",
  "|leading",
  "trailing|",
];

function story(id: string, overrides: Partial<Story> = {}): Story {
  return {
    id: StoryId.make(id),
    title: "Synthetic private title",
    paragraphs: ["Synthetic private paragraph"],
    position: 0,
    audioPosition: 0,
    finished: false,
    favorite: false,
    marks: new Set(),
    notes: {},
    summary: "",
    ...overrides,
  };
}

function sync(overrides: Partial<ReaderSync> = {}): ReaderSync {
  return {
    article: "synthetic-remote-story",
    unitKey: "unit-0",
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
    visit: SwiftUuid.make(first),
    started: SwiftDate.make(799125000),
    ...overrides,
  };
}

const snapshot = Effect.fnUntraced(function* (
  kind: LibraryStoreSnapshot["_tag"],
  stories: ReadonlyArray<Story>,
): Effect.fn.Return<LibraryStoreSnapshot, StoryCodecError> {
  if (kind === "legacyJson") {
    const json = yield* encodeLegacyLibrary(stories);
    return {
      _tag: kind,
      userVersion: 0,
      revision,
      payload: new TextEncoder().encode(json),
    };
  }
  const rows = yield* Effect.forEach(stories, (item, index) =>
    encodeStoredStoryRow(item, index),
  );
  return { _tag: kind, userVersion: 1, revision, rows };
});

for (const kind of ["legacyJson", "sqlite"] as const) {
  it.effect(
    `returns only revision and zero for an empty ${kind} snapshot`,
    () =>
      Effect.gen(function* () {
        const input = yield* snapshot(kind, []);
        for (const origin of [hosted, custom, hostedPort]) {
          expect(yield* summarizeServerUnsent(input, origin)).toEqual({
            revision,
            storyCount: 0,
          });
        }
      }),
  );

  it.effect(
    `counts all hosted users, hidden twins and parted copies in ${kind}`,
    () =>
      Effect.gen(function* () {
        const account = Result.getOrThrow(
          localAccountKey(hosted, ReaderId.make("reader-a")),
        );
        const base = {
          accountID: account,
          remoteID: "synthetic-remote-story",
          sync: sync(),
        };
        const input = yield* snapshot(kind, [
          story(first, { ...base, favorite: true }),
          story(second, { ...base, notes: { "0": privateText } }),
          story(third, {
            ...base,
            accountID: "reader-b",
            parted: true,
            notes: { "0": privateText },
          }),
          story(fourth, { notes: { "0": privateText } }),
        ]);
        const before = structuredClone(input);
        expect(yield* summarizeServerUnsent(input, hosted)).toEqual({
          revision,
          storyCount: 3,
        });
        expect(input).toEqual(before);
        for (const origin of [custom, hostedPort]) {
          expect(yield* summarizeServerUnsent(input, origin)).toEqual({
            revision,
            storyCount: 0,
          });
        }
      }),
  );

  it.effect(
    `counts each ${kind} story once and includes in-flight changes`,
    () =>
      Effect.gen(function* () {
        const input = yield* snapshot(kind, [
          story(first, {
            accountID: "reader-a",
            favorite: true,
            notes: { "0": privateText },
            sync: sync(),
          }),
          story(second, {
            accountID: "reader-b",
            sync: sync({ sendingNotes: { "0": privateText } }),
          }),
          story(third, {
            accountID: "reader-c",
            sync: sync({
              hiddenRemarks: ["remote-note"],
              queuedReplies: [
                {
                  id: SwiftUuid.make(fourth),
                  annotationId: "synthetic-annotation",
                  anchorText: "Synthetic anchor",
                  words: privateText,
                  createdAt: UnixMillis.make(1778430500000),
                },
              ],
            }),
          }),
          story(fourth, { accountID: "reader-d", sync: sync() }),
        ]);
        expect(yield* summarizeServerUnsent(input, hosted)).toEqual({
          revision,
          storyCount: 3,
        });
      }),
  );

  it.effect(
    `does not mistake URL-shaped hosted reader IDs for server ownership in ${kind}`,
    () =>
      Effect.gen(function* () {
        const input = yield* snapshot(kind, [
          story(first, {
            accountID: custom,
            notes: { "0": privateText },
          }),
        ]);
        expect(yield* summarizeServerUnsent(input, hosted)).toEqual({
          revision,
          storyCount: 1,
        });
        expect(yield* summarizeServerUnsent(input, custom)).toEqual({
          revision,
          storyCount: 0,
        });
      }),
  );

  it.effect(
    `refuses pending ambiguous ${kind} ownership for every target without prefix guesses`,
    () =>
      Effect.gen(function* () {
        for (const accountID of [...ambiguousOwners, ""]) {
          const input = yield* snapshot(kind, [
            story(first, {
              accountID,
              notes: { "0": privateText },
            }),
          ]);
          for (const origin of origins) {
            expect(
              yield* Effect.flip(summarizeServerUnsent(input, origin)),
            ).toEqual(
              new ServerUnsentSummaryUnknown({
                reason: "unresolved_ownership",
              }),
            );
          }
        }
      }),
  );

  it.effect(
    `skips provably clean ambiguous ${kind} rows for every origin`,
    () =>
      Effect.gen(function* () {
        for (const accountID of ambiguousOwners) {
          const input = yield* snapshot(kind, [
            story(first, {
              accountID,
              remoteID: "synthetic-remote-story",
              sync: sync(),
            }),
          ]);
          for (const origin of origins) {
            expect(yield* summarizeServerUnsent(input, origin)).toEqual({
              revision,
              storyCount: 0,
            });
          }
        }
      }),
  );

  it.effect(
    `counts pending hosted work beside clean ambiguous ${kind} rows`,
    () =>
      Effect.gen(function* () {
        const input = yield* snapshot(kind, [
          story(first, { accountID: `${custom}|reader`, sync: sync() }),
          story(second, {
            accountID: "hosted-reader",
            notes: { "0": privateText },
          }),
          story(third, { accountID: `${custom}|reader|part`, sync: sync() }),
        ]);
        const before = structuredClone(input);
        for (const origin of origins) {
          expect(yield* summarizeServerUnsent(input, origin)).toEqual({
            revision,
            storyCount: origin === hosted ? 1 : 0,
          });
        }
        expect(input).toEqual(before);
      }),
  );

  it.effect(
    `uses the pending predicates within their actual ${kind} applicability`,
    () =>
      Effect.gen(function* () {
        const cases = [
          {
            item: story(first, {
              accountID: `${custom}|reader`,
              favorite: true,
              position: 1,
            }),
            pendingSync: false,
            unsentWords: false,
          },
          {
            item: story(first, {
              accountID: `${custom}|reader`,
              notes: { "0": privateText },
              favorite: true,
              position: 1,
              sync: sync({
                notes: { "0": privateText },
                favorite: true,
                position: 1,
              }),
            }),
            pendingSync: false,
            unsentWords: false,
          },
          {
            item: story(first, {
              accountID: `${custom}|reader`,
              favorite: true,
              sync: sync(),
            }),
            pendingSync: true,
            unsentWords: false,
          },
          {
            item: story(first, {
              accountID: `${custom}|reader`,
              notes: { "0": privateText },
            }),
            pendingSync: false,
            unsentWords: true,
          },
        ];
        for (const { item, pendingSync, unsentWords } of cases) {
          expect(hasPendingSync(item)).toBe(pendingSync);
          expect(holdsUnsentWords(item)).toBe(unsentWords);
          const input = yield* snapshot(kind, [item]);
          for (const origin of origins) {
            if (pendingSync || unsentWords) {
              expect(
                yield* Effect.flip(summarizeServerUnsent(input, origin)),
              ).toEqual(
                new ServerUnsentSummaryUnknown({
                  reason: "unresolved_ownership",
                }),
              );
            } else {
              expect(yield* summarizeServerUnsent(input, origin)).toEqual({
                revision,
                storyCount: 0,
              });
            }
          }
        }
      }),
  );

  it.effect(
    `refuses ${kind} account-linked rows without an owner and returns no partial count`,
    () =>
      Effect.gen(function* () {
        for (const orphan of [
          story(second, { remoteID: "remote-story" }),
          story(second, { sync: sync() }),
          story(second, { accountID: "" }),
        ]) {
          const input = yield* snapshot(kind, [
            story(first, {
              accountID: "reader-a",
              notes: { "0": privateText },
            }),
            orphan,
          ]);
          const result = yield* Effect.flip(
            summarizeServerUnsent(input, hosted),
          );
          expect(result).toEqual(
            new ServerUnsentSummaryUnknown({ reason: "unresolved_ownership" }),
          );
          expect(JSON.stringify(result)).not.toContain("storyCount");
        }
      }),
  );

  it.effect(`refuses duplicate case-variant story IDs in ${kind}`, () =>
    Effect.gen(function* () {
      const input = yield* snapshot(kind, [
        story(first),
        story(first.toLowerCase()),
      ]);
      expect(yield* Effect.flip(summarizeServerUnsent(input, hosted))).toEqual(
        new ServerUnsentSummaryUnknown({ reason: "invalid_snapshot" }),
      );
    }),
  );

  it.effect(
    `validates all ${kind} duplicate IDs before resolving pending ownership`,
    () =>
      Effect.gen(function* () {
        const input = yield* snapshot(kind, [
          story(first, {
            accountID: `${custom}|reader`,
            notes: { "0": privateText },
          }),
          story(second, { accountID: `${custom}|clean`, sync: sync() }),
          story(second.toLowerCase(), {
            accountID: `${custom}|clean`,
            sync: sync(),
          }),
        ]);
        for (const origin of origins) {
          expect(
            yield* Effect.flip(summarizeServerUnsent(input, origin)),
          ).toEqual(
            new ServerUnsentSummaryUnknown({ reason: "invalid_snapshot" }),
          );
        }
      }),
  );
  it.effect(
    `refuses unsupported ${kind} format versions without exposing input`,
    () =>
      Effect.gen(function* () {
        const input = { ...(yield* snapshot(kind, [])), userVersion: 23 };
        expect(
          yield* Effect.flip(summarizeServerUnsent(input, hosted)),
        ).toEqual(
          new ServerUnsentSummaryUnknown({ reason: "unsupported_snapshot" }),
        );
      }),
  );

  it.effect(
    `keeps ${kind} runtime revision separate from format version and does not cache`,
    () =>
      Effect.gen(function* () {
        const input = yield* snapshot(kind, [
          story(first, { accountID: "reader", notes: { "0": privateText } }),
        ]);
        for (const current of [
          StoreRevision.make(99),
          StoreRevision.make(0),
          revision,
        ]) {
          expect(
            yield* summarizeServerUnsent(
              { ...input, revision: current },
              hosted,
            ),
          ).toEqual({
            revision: current,
            storyCount: 1,
          });
        }
        for (const invalid of [-1, -0, 0.5, NaN, Infinity]) {
          expect(
            yield* Effect.flip(
              summarizeServerUnsent(
                {
                  ...input,
                  revision: StoreRevision.make(invalid, {
                    disableChecks: true,
                  }),
                },
                hosted,
              ),
            ),
          ).toEqual(
            new ServerUnsentSummaryUnknown({ reason: "invalid_snapshot" }),
          );
        }
      }),
  );

  it.effect(
    `exposes no accounts, origin, contents or codec causes from ${kind}`,
    () =>
      Effect.gen(function* () {
        const input = yield* snapshot(kind, [
          story(first, {
            accountID: "private-reader",
            notes: { "0": privateText },
          }),
        ]);
        const summary = yield* summarizeServerUnsent(input, hosted);
        expect(Object.keys(summary).sort()).toEqual(["revision", "storyCount"]);
        const error = yield* Effect.flip(
          summarizeServerUnsent(
            yield* snapshot(kind, [
              story(first, {
                accountID: `${custom}|private-reader`,
                notes: { "0": privateText },
              }),
            ]),
            hosted,
          ),
        );
        const serialized = JSON.stringify([summary, error]);
        for (const secret of [
          privateText,
          "private-reader",
          "Synthetic private",
          custom,
          hosted,
          first,
        ]) {
          expect(serialized).not.toContain(secret);
        }
        expect(error).not.toHaveProperty("cause");
      }),
  );
}

it.effect(
  "accepts an empty SQLite revision-zero snapshot without migration",
  () =>
    Effect.gen(function* () {
      expect(
        yield* summarizeServerUnsent(
          {
            _tag: "sqlite",
            userVersion: 0,
            revision,
            rows: [],
          },
          hosted,
        ),
      ).toEqual({ revision, storyCount: 0 });
    }),
);

it.effect(
  "refuses malformed snapshots rather than counting only the readable rows",
  () =>
    Effect.gen(function* () {
      const row = yield* encodeStoredStoryRow(
        story(first, {
          accountID: "reader",
          notes: { "0": privateText },
        }),
        0,
      );
      const malformed: ReadonlyArray<LibraryStoreSnapshot> = [
        {
          _tag: "legacyJson",
          userVersion: 0,
          revision,
          payload: new TextEncoder().encode("not JSON"),
        },
        {
          _tag: "legacyJson",
          userVersion: 0,
          revision,
          payload: new Uint8Array([0xff]),
        },
        {
          _tag: "legacyJson",
          userVersion: 0,
          revision,
          payload: new TextEncoder().encode(
            JSON.stringify([{ private: privateText }]),
          ),
        },
        { _tag: "sqlite", userVersion: 0, revision, rows: [row] },
        {
          _tag: "sqlite",
          userVersion: 1,
          revision,
          rows: [{ ...row, id: second }],
        },
        {
          _tag: "sqlite",
          userVersion: 1,
          revision,
          rows: [{ ...row, rank: 0.5 }],
        },
        {
          _tag: "sqlite",
          userVersion: 1,
          revision,
          rows: [
            row,
            {
              id: second,
              rank: 1,
              body: new TextEncoder().encode(privateText),
            },
          ],
        },
      ];
      for (const input of malformed) {
        const result = yield* Effect.flip(summarizeServerUnsent(input, hosted));
        expect(result).toEqual(
          new ServerUnsentSummaryUnknown({ reason: "invalid_snapshot" }),
        );
        expect(JSON.stringify(result)).not.toContain(privateText);
      }
    }),
);
