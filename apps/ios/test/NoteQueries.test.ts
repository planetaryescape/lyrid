import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { Cause, Effect, Exit, Layer, Logger, Schema, Struct } from "effect";
import {
  decodeLibrarySnapshot,
  decodeStoredStoryRow,
  encodeStoredStoryRow,
} from "../src/story/StoryCodec";
import {
  ListArticleNotes,
  makeNoteQueriesLayer,
  NoteQueries,
  type NoteRow,
} from "../src/sync/NoteQueries";

const secret = "synthetic-private-note-and-credential";
const scope = { articleId: "article-1", unitIndex: 0 };
const row: NoteRow = {
  _id: "note-1",
  articleId: "article-1",
  unitIndex: 0,
  selectedText: "selected passage",
  content: "<p>private writing 🪶</p>",
  contentPlain: "private writing 🪶",
  clientKey: "DURABLE-CLIENT-KEY",
};
const body = {
  _id: row._id,
  content: row.content,
  contentPlain: row.contentPlain,
  legacyOversized: false,
};
const articleRow = Struct.omit(row, ["unitIndex", "clientKey"]);
const reply = (value: unknown) =>
  Response.json({ status: "success", value, logLines: [secret] });
const decodeRequest = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      path: Schema.String,
      format: Schema.Literal("convex_encoded_json"),
      args: Schema.Array(Schema.Unknown),
    }),
  ),
);
const layer = (fetch: typeof globalThis.fetch) =>
  makeNoteQueriesLayer("https://synthetic.convex.cloud", fetch);

describe("NoteQueries over Convex 1.46.0", () => {
  it.effect(
    "preserves full notes and identities through only private fetch",
    () => {
      const requests: Array<unknown> = [];
      return Effect.gen(function* () {
        const queries = yield* NoteQueries;
        expect(yield* queries.listByArticle(scope)).toEqual([row]);
        expect(yield* queries.getBody({ noteId: row._id })).toEqual(body);
        expect(requests).toEqual([
          {
            path: "userNotes:listByArticle",
            format: "convex_encoded_json",
            args: [scope],
          },
          {
            path: "userNotes:getBody",
            format: "convex_encoded_json",
            args: [{ noteId: row._id }],
          },
        ]);
      }).pipe(
        Effect.provide(
          layer(async (url, init) => {
            expect(url).toBe("https://synthetic.convex.cloud/api/query");
            expect(init?.method).toBe("POST");
            expect(new Headers(init?.headers).get("Convex-Client")).toBe(
              "npm-1.46.0",
            );
            expect(new Headers(init?.headers).get("Authorization")).toBeNull();
            const request = decodeRequest(init?.body);
            requests.push(request);
            return reply(
              request.path === "userNotes:listByArticle"
                ? [
                    {
                      ...row,
                      embedding: [1, 2],
                      userId: secret,
                      updatedAt: 123,
                    },
                  ]
                : { ...body, embedding: [1, 2], userId: secret },
            );
          }),
        ),
      );
    },
  );

  it.effect(
    "keeps reply and placement metadata through SDK projection and persisted story bytes",
    () => {
      const expected = [
        {
          ...row,
          _id: "reply-1",
          clientKey: "REPLY-CLIENT-KEY",
          annotationId: "annotation-1",
          paragraphIndex: 1,
          highlightId: "highlight-1",
          occurrence: 1,
          createdAt: 1_767_261_600_000,
        },
        {
          ...row,
          _id: "placed-1",
          clientKey: "PLACED-CLIENT-KEY",
          paragraphIndex: 0,
          highlightId: "highlight-2",
          occurrence: 0,
          createdAt: 1_767_261_600_001,
        },
        row,
      ];
      return Effect.gen(function* () {
        const queries = yield* NoteQueries;
        const rows = yield* queries.listByArticle(scope);
        expect(rows).toEqual(expected);
        const stories = yield* decodeLibrarySnapshot({
          _tag: "legacyJson",
          userVersion: 0,
          payload: readFileSync(
            new URL("./fixtures/swift-story-library.json", import.meta.url),
          ),
        });
        const original = stories.find((story) => story.sync !== undefined);
        if (original?.sync === undefined) {
          return yield* Effect.die("Missing account story fixture");
        }
        const story = Struct.assign(original, {
          paragraphs: [row.selectedText, row.selectedText],
          sync: Struct.assign(original.sync, {
            article: scope.articleId,
            unit: scope.unitIndex,
            noteRows: rows,
          }),
        });
        const encoded = yield* encodeStoredStoryRow(story, 7);
        const directory = yield* Effect.acquireRelease(
          Effect.sync(() =>
            mkdtempSync(join(tmpdir(), "lyrid-note-placement-")),
          ),
          (path) => Effect.sync(() => rmSync(path, { recursive: true })),
        );
        const path = join(directory, "story.json");
        writeFileSync(path, encoded.body);
        const persisted = readFileSync(path, "utf8");
        expect(persisted).not.toContain(secret);
        expect(persisted).not.toContain('"embedding"');
        const restored = yield* decodeStoredStoryRow({
          ...encoded,
          body: persisted,
        });
        expect(restored.story.sync?.noteRows).toEqual(
          expected.map((note) => Struct.omit(note, ["articleId", "unitIndex"])),
        );
        expect(
          restored.story.sync?.noteRows
            ?.filter((note) => note.annotationId === undefined)
            .map((note) => note._id),
        ).toEqual(["placed-1", row._id]);
      }).pipe(
        Effect.provide(
          layer(async (_url, init) => {
            expect(decodeRequest(init?.body).path).toBe(
              "userNotes:listByArticle",
            );
            return reply(
              expected.map((note) => ({
                ...note,
                embedding: [1, 2],
                userId: secret,
                noteIndex: { input: secret },
                importedDocument: secret,
                prompt: secret,
                selectedStartOffset: 3,
                selectedEndOffset: 8,
              })),
            );
          }),
        ),
      );
    },
  );

  it.effect(
    "requires an explicit no-unit choice and omits it on the wire",
    () =>
      Effect.gen(function* () {
        const queries = yield* NoteQueries;
        expect(
          yield* queries.listByArticle({
            articleId: scope.articleId,
            unitIndex: null,
          }),
        ).toEqual([articleRow]);
        const missingChoice = yield* Schema.decodeUnknownEffect(
          ListArticleNotes,
        )({ articleId: scope.articleId }).pipe(Effect.result);
        expect(missingChoice._tag).toBe("Failure");
      }).pipe(
        Effect.provide(
          layer(async (_url, init) => {
            expect(decodeRequest(init?.body).args).toEqual([
              { articleId: scope.articleId },
            ]);
            return reply([articleRow]);
          }),
        ),
      ),
  );

  it.effect(
    "rejects invalid query inputs without dispatch or raw values",
    () => {
      let calls = 0;
      return Effect.gen(function* () {
        const queries = yield* NoteQueries;
        for (const unitIndex of [-1, 0.5, NaN, Infinity, 2 ** 53]) {
          const error = yield* queries
            .listByArticle({ articleId: secret, unitIndex })
            .pipe(Effect.flip);
          expect(error._tag).toBe("NoteQuery.InputError");
          expect(JSON.stringify(error)).not.toContain(secret);
        }
        expect(
          (yield* queries.getBody({ noteId: "" }).pipe(Effect.flip))._tag,
        ).toBe("NoteQuery.InputError");
        expect(calls).toBe(0);
      }).pipe(
        Effect.provide(
          layer(async () => {
            calls++;
            return reply([]);
          }),
        ),
      );
    },
  );

  for (const [name, value, reason] of [
    ["empty", [], "empty_unconfirmed"],
    [
      "preview",
      [{ ...row, content: undefined, bodyDeferred: true }],
      "malformed_result",
    ],
    ["wrong article", [{ ...row, articleId: "article-2" }], "scope_mismatch"],
    ["wrong unit", [{ ...row, unitIndex: 1 }], "scope_mismatch"],
    ["absent unit", [{ ...row, unitIndex: undefined }], "scope_mismatch"],
    ["duplicate identity", [row, row], "malformed_result"],
    ["invalid reply ID", [{ ...row, annotationId: 1 }], "malformed_result"],
    [
      "fractional paragraph",
      [{ ...row, paragraphIndex: 0.5 }],
      "malformed_result",
    ],
    ["invalid highlight ID", [{ ...row, highlightId: 1 }], "malformed_result"],
    ["negative occurrence", [{ ...row, occurrence: -1 }], "malformed_result"],
    [
      "invalid creation date",
      [{ ...row, createdAt: secret }],
      "malformed_result",
    ],
    [
      "oversized metadata",
      [{ ...row, annotationId: "x".repeat(2_000_001) }],
      "malformed_result",
    ],
    [
      "oversized HTML bytes",
      [{ ...row, content: "🪶".repeat(48_001) }],
      "malformed_result",
    ],
    [
      "oversized plain bytes",
      [{ ...row, contentPlain: "🪶".repeat(24_001) }],
      "malformed_result",
    ],
    [
      "too many rows",
      Array.from({ length: 501 }, (_, i) => ({ ...row, _id: `note-${i}` })),
      "malformed_result",
    ],
    [
      "oversized collection",
      Array.from({ length: 30 }, (_, i) => ({
        ...row,
        _id: `note-${i}`,
        content: "x".repeat(96_000),
      })),
      "malformed_result",
    ],
    ["paged envelope", { page: [row], isDone: false }, "malformed_result"],
  ] as const) {
    it.effect(`rejects ${name} lists without a partial success`, () => {
      let calls = 0;
      return Effect.gen(function* () {
        const queries = yield* NoteQueries;
        const error = yield* queries.listByArticle(scope).pipe(Effect.flip);
        expect(error).toMatchObject({ _tag: "NoteQuery.Uncertain", reason });
        expect(calls).toBe(1);
      }).pipe(
        Effect.provide(
          layer(async () => {
            calls++;
            return reply(value);
          }),
        ),
      );
    });
  }

  it.effect("does not accept book rows in the explicit no-unit scope", () =>
    Effect.gen(function* () {
      const queries = yield* NoteQueries;
      expect(
        yield* queries
          .listByArticle({ articleId: scope.articleId, unitIndex: null })
          .pipe(Effect.flip),
      ).toMatchObject({
        _tag: "NoteQuery.Uncertain",
        reason: "scope_mismatch",
      });
    }).pipe(Effect.provide(layer(async () => reply([row])))),
  );

  for (const [name, value, reason] of [
    ["missing", null, "body_unavailable"],
    ["wrong identity", { ...body, _id: "note-2" }, "scope_mismatch"],
    [
      "legacy oversized",
      { ...body, legacyOversized: true },
      "malformed_result",
    ],
    ["truncated shape", { ...body, content: undefined }, "malformed_result"],
  ] as const) {
    it.effect(`keeps ${name} bodies unconfirmed`, () =>
      Effect.gen(function* () {
        const queries = yield* NoteQueries;
        expect(
          yield* queries.getBody({ noteId: row._id }).pipe(Effect.flip),
        ).toMatchObject({ _tag: "NoteQuery.Uncertain", reason });
      }).pipe(Effect.provide(layer(async () => reply(value)))),
    );
  }

  for (const failure of [
    "lost_response",
    "invalid_json",
    "server_error",
    "http_error",
    "malformed_result",
  ] as const) {
    it.effect(`sanitizes ${failure} without retry or fallback`, () => {
      let calls = 0;
      const diagnostics: Array<unknown> = [];
      return Effect.gen(function* () {
        const queries = yield* NoteQueries;
        for (const request of [
          queries.listByArticle(scope).pipe(Effect.asVoid),
          queries.getBody({ noteId: row._id }).pipe(Effect.asVoid),
        ]) {
          const exit = yield* request.pipe(Effect.exit);
          expect(Exit.isFailure(exit)).toBe(true);
          if (Exit.isFailure(exit)) {
            const error = yield* Effect.failCause(exit.cause).pipe(Effect.flip);
            expect(error).toMatchObject({
              _tag: "NoteQuery.Uncertain",
              reason:
                failure === "malformed_result"
                  ? "malformed_result"
                  : "sdk_failure",
            });
            expect(Cause.pretty(exit.cause)).not.toContain(secret);
            expect(JSON.stringify(error)).not.toContain(secret);
          }
        }
        expect(calls).toBe(2);
        expect(JSON.stringify(diagnostics)).not.toContain(secret);
      }).pipe(
        Effect.provide(
          Layer.merge(
            layer(async () => {
              calls++;
              switch (failure) {
                case "lost_response":
                  throw new Error(secret);
                case "invalid_json":
                  return new Response(`{"status":"success","value":"${secret}`);
                case "server_error":
                  return Response.json(
                    {
                      status: "error",
                      errorMessage: secret,
                      errorData: secret,
                      logLines: [secret],
                    },
                    { status: 560 },
                  );
                case "http_error":
                  return new Response(secret, { status: 503 });
                case "malformed_result":
                  return reply({ private: secret });
              }
            }),
            Logger.layer([
              Logger.make((entry) => diagnostics.push(entry.message)),
            ]),
          ),
        ),
      );
    });
  }
});
