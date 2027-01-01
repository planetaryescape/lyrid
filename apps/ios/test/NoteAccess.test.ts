import { describe, expect, it } from "@effect/vitest";
import { Cause, Effect, Exit, Layer, Logger, Schema } from "effect";
import { makeNoteAccessLayer, NoteAccess } from "../src/sync/NoteAccess";

const secret = "synthetic-private-title-text-and-credential";
const article = { articleId: "article-1" };
const unit = { ...article, unitIndex: 0, unitKey: "unit-1" };
const header = { ...article, article: { title: secret, url: secret } };
const book = {
  article: { _id: article.articleId, content: secret, contentHtml: secret },
  isBook: true,
  unitIndex: unit.unitIndex,
  unitKey: unit.unitKey,
  missingUnit: false,
  feed: { title: secret },
};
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
  makeNoteAccessLayer("https://synthetic.convex.cloud", fetch);

describe("NoteAccess over Convex 1.46.0", () => {
  it.effect(
    "confirms only the requested identities through private fetch",
    () => {
      const requests: Array<unknown> = [];
      return Effect.gen(function* () {
        const access = yield* NoteAccess;
        expect(yield* access.confirmArticle(article)).toEqual(article);
        expect(yield* access.confirmBookUnit(unit)).toEqual(unit);
        expect(requests).toEqual([
          {
            path: "articleMetadata:headers",
            format: "convex_encoded_json",
            args: [{ articleIds: [article.articleId] }],
          },
          {
            path: "readerBootstrap:get",
            format: "convex_encoded_json",
            args: [{ articleId: article.articleId, unitIndex: 0 }],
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
              request.path === "articleMetadata:headers" ? [header] : book,
            );
          }),
        ),
      );
    },
  );

  it.effect("rejects invalid targets before dispatch", () => {
    let calls = 0;
    return Effect.gen(function* () {
      const access = yield* NoteAccess;
      for (const operation of [
        access.confirmArticle({ articleId: "" }),
        access.confirmBookUnit({ ...unit, articleId: "" }),
        access.confirmBookUnit({ ...unit, unitKey: "" }),
        ...[-1, 0.5, NaN, Infinity, 2 ** 53].map((unitIndex) =>
          access.confirmBookUnit({ ...unit, unitIndex }),
        ),
      ]) {
        expect(yield* operation.pipe(Effect.flip)).toMatchObject({
          _tag: "NoteAccess.InputError",
        });
      }
      expect(calls).toBe(0);
    }).pipe(
      Effect.provide(
        layer(async () => {
          calls++;
          return reply(null);
        }),
      ),
    );
  });

  for (const [name, value, tag, reason] of [
    ["missing header", [], "NoteAccess.ReadFailure", "malformed_result"],
    [
      "duplicate header",
      [header, header],
      "NoteAccess.ReadFailure",
      "malformed_result",
    ],
    [
      "foreign header",
      [{ ...header, articleId: "article-2" }],
      "NoteAccess.Unconfirmed",
      "scope_mismatch",
    ],
    [
      "unavailable article",
      [{ ...article, article: null }],
      "NoteAccess.Unconfirmed",
      "article_unavailable",
    ],
    [
      "malformed heading",
      [{ ...article, article: { title: secret } }],
      "NoteAccess.ReadFailure",
      "malformed_result",
    ],
  ] as const) {
    it.effect(`does not confirm ${name}`, () =>
      Effect.gen(function* () {
        const access = yield* NoteAccess;
        expect(
          yield* access.confirmArticle(article).pipe(Effect.flip),
        ).toMatchObject({ _tag: tag, reason });
      }).pipe(Effect.provide(layer(async () => reply(value)))),
    );
  }

  for (const [name, value, tag, reason] of [
    ["absent parent", null, "NoteAccess.Unconfirmed", "article_unavailable"],
    [
      "absent unit",
      { ...book, article: null, unitKey: null, missingUnit: true },
      "NoteAccess.Unconfirmed",
      "unit_unavailable",
    ],
    [
      "missing unit marked despite populated identity",
      { ...book, missingUnit: true },
      "NoteAccess.Unconfirmed",
      "unit_unavailable",
    ],
    [
      "absent unit identity",
      { ...book, unitKey: null },
      "NoteAccess.Unconfirmed",
      "unit_unavailable",
    ],
    [
      "absent parent identity",
      { ...book, article: null },
      "NoteAccess.Unconfirmed",
      "unit_unavailable",
    ],
    [
      "foreign parent",
      { ...book, article: { _id: "article-2" } },
      "NoteAccess.Unconfirmed",
      "scope_mismatch",
    ],
    [
      "remapped unit at the same index",
      { ...book, unitKey: "replacement-unit" },
      "NoteAccess.Unconfirmed",
      "scope_mismatch",
    ],
    [
      "different index with the same identity",
      { ...book, unitIndex: 1 },
      "NoteAccess.Unconfirmed",
      "scope_mismatch",
    ],
    [
      "non-book result with matching unit identity",
      { ...book, isBook: false },
      "NoteAccess.Unconfirmed",
      "scope_mismatch",
    ],
    [
      "missing unit status",
      { ...book, missingUnit: undefined },
      "NoteAccess.ReadFailure",
      "malformed_result",
    ],
    [
      "empty unit identity",
      { ...book, unitKey: "" },
      "NoteAccess.ReadFailure",
      "malformed_result",
    ],
    [
      "malformed parent identity",
      { ...book, article: { _id: 12 } },
      "NoteAccess.ReadFailure",
      "malformed_result",
    ],
    [
      "fractional unit index",
      { ...book, unitIndex: 0.5 },
      "NoteAccess.ReadFailure",
      "malformed_result",
    ],
  ] as const) {
    it.effect(`does not confirm ${name}`, () =>
      Effect.gen(function* () {
        const access = yield* NoteAccess;
        expect(
          yield* access.confirmBookUnit(unit).pipe(Effect.flip),
        ).toMatchObject({ _tag: tag, reason });
      }).pipe(Effect.provide(layer(async () => reply(value)))),
    );
  }

  it.effect(
    "does not reuse an earlier confirmation after a unit changes",
    () => {
      let calls = 0;
      return Effect.gen(function* () {
        const access = yield* NoteAccess;
        expect(yield* access.confirmBookUnit(unit)).toEqual(unit);
        expect(
          yield* access.confirmBookUnit(unit).pipe(Effect.flip),
        ).toMatchObject({
          _tag: "NoteAccess.Unconfirmed",
          reason: "scope_mismatch",
        });
        expect(calls).toBe(2);
      }).pipe(
        Effect.provide(
          layer(async () => {
            calls++;
            return reply(calls === 1 ? book : { ...book, unitKey: "new-unit" });
          }),
        ),
      );
    },
  );

  for (const failure of [
    "lost_response",
    "invalid_json",
    "server_error",
    "http_error",
    "malformed_result",
  ] as const) {
    it.effect(`keeps ${failure} separate from unconfirmed access`, () => {
      let calls = 0;
      const diagnostics: Array<unknown> = [];
      return Effect.gen(function* () {
        const access = yield* NoteAccess;
        for (const operation of [
          access.confirmArticle(article).pipe(Effect.asVoid),
          access.confirmBookUnit(unit).pipe(Effect.asVoid),
        ]) {
          const exit = yield* operation.pipe(Effect.exit);
          expect(Exit.isFailure(exit)).toBe(true);
          if (Exit.isFailure(exit)) {
            const error = yield* Effect.failCause(exit.cause).pipe(Effect.flip);
            expect(error).toMatchObject({
              _tag: "NoteAccess.ReadFailure",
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
                  return Response.json({
                    status: "error",
                    errorMessage: secret,
                    errorData: secret,
                    logLines: [secret],
                  });
                case "http_error":
                  return new Response(secret, { status: 503 });
                case "malformed_result":
                  return reply({ private: secret });
              }
            }),
            Logger.layer([
              Logger.make((options) => {
                diagnostics.push(options);
              }),
            ]),
          ),
        ),
      );
    });
  }
});
