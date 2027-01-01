import { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import { Context, Effect, Layer, Schema } from "effect";
import { NonNegativeInt, SwiftInt, UnixMillis } from "../story/SwiftPrimitives";

const Id = Schema.String.check(Schema.isMinLength(1));
const encoder = new TextEncoder();
const NoteContent = Schema.Struct({
  content: Schema.String.check(
    Schema.makeFilter((value) => encoder.encode(value).byteLength <= 192_000),
  ),
  contentPlain: Schema.String.check(
    Schema.makeFilter((value) => encoder.encode(value).byteLength <= 96_000),
  ),
});

export const ListArticleNotes = Schema.Struct({
  articleId: Id,
  unitIndex: Schema.NullOr(Schema.Natural),
});
export interface ListArticleNotes extends Schema.Schema.Type<
  typeof ListArticleNotes
> {}

export const GetNoteBody = Schema.Struct({ noteId: Id });
export interface GetNoteBody extends Schema.Schema.Type<typeof GetNoteBody> {}

const NoteRow = Schema.Struct({
  _id: Id,
  articleId: Id,
  unitIndex: Schema.optionalKey(Schema.Natural),
  selectedText: Schema.String,
  ...NoteContent.fields,
  clientKey: Schema.optionalKey(Schema.String),
  annotationId: Schema.optionalKey(Id),
  paragraphIndex: Schema.optionalKey(SwiftInt),
  highlightId: Schema.optionalKey(Id),
  occurrence: Schema.optionalKey(NonNegativeInt),
  createdAt: Schema.optionalKey(UnixMillis),
});
export interface NoteRow extends Schema.Schema.Type<typeof NoteRow> {}

const NoteBody = Schema.Struct({
  _id: Id,
  ...NoteContent.fields,
  legacyOversized: Schema.Literal(false),
});
export interface NoteBody extends Schema.Schema.Type<typeof NoteBody> {}

const NoteRows = Schema.Array(NoteRow).check(
  Schema.isMaxLength(500),
  Schema.makeFilter(
    (rows) => encoder.encode(JSON.stringify(rows)).byteLength <= 2_000_000,
  ),
  Schema.makeFilter(
    (rows) => new Set(rows.map((row) => row._id)).size === rows.length,
  ),
);

export class NoteQueryInputError extends Schema.TaggedError<
  NoteQueryInputError,
  { readonly brand: unique symbol }
>()("NoteQuery.InputError", {}) {}

export class NoteQueryUncertain extends Schema.TaggedError<
  NoteQueryUncertain,
  { readonly brand: unique symbol }
>()("NoteQuery.Uncertain", {
  reason: Schema.Literals([
    "sdk_failure",
    "malformed_result",
    "scope_mismatch",
    "empty_unconfirmed",
    "body_unavailable",
  ]),
}) {}

export type NoteQueryError = NoteQueryInputError | NoteQueryUncertain;

export class NoteQueries extends Context.Service<
  NoteQueries,
  {
    readonly listByArticle: (
      input: ListArticleNotes,
    ) => Effect.Effect<ReadonlyArray<NoteRow>, NoteQueryError>;
    readonly getBody: (
      input: GetNoteBody,
    ) => Effect.Effect<NoteBody, NoteQueryError>;
  }
>()("@lyrid/ios/NoteQueries") {}

const listByArticle = makeFunctionReference<
  "query",
  { articleId: string; unitIndex?: number },
  unknown
>("userNotes:listByArticle");
const getBody = makeFunctionReference<"query", GetNoteBody, unknown>(
  "userNotes:getBody",
);

export const makeNoteQueriesLayer = (
  convexUrl: string,
  privateFetch: typeof globalThis.fetch,
): Layer.Layer<NoteQueries> =>
  Layer.effect(
    NoteQueries,
    Effect.sync(() => {
      const client = new ConvexHttpClient(convexUrl, {
        skipConvexDeploymentUrlCheck: true,
        logger: false,
        fetch: (input, init) => privateFetch(input, init),
      });
      const invoke = <A>(
        send: () => Promise<unknown>,
        result: Schema.Codec<A, unknown>,
      ) =>
        Effect.tryPromise({
          try: send,
          catch: () => new NoteQueryUncertain({ reason: "sdk_failure" }),
        }).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(result)),
          Effect.mapError((error) =>
            error instanceof NoteQueryUncertain
              ? error
              : new NoteQueryUncertain({ reason: "malformed_result" }),
          ),
        );
      return NoteQueries.of({
        listByArticle: Effect.fn("NoteQueries.listByArticle")(
          function* (input) {
            const scope = yield* Schema.decodeEffect(ListArticleNotes)(
              input,
            ).pipe(Effect.mapError(() => new NoteQueryInputError()));
            const args =
              scope.unitIndex === null
                ? { articleId: scope.articleId }
                : { articleId: scope.articleId, unitIndex: scope.unitIndex };
            const rows = yield* invoke(
              () => client.query(listByArticle, args),
              NoteRows,
            );
            if (
              rows.some(
                (row) =>
                  row.articleId !== scope.articleId ||
                  (row.unitIndex ?? null) !== scope.unitIndex,
              )
            ) {
              return yield* new NoteQueryUncertain({
                reason: "scope_mismatch",
              });
            }
            if (rows.length === 0) {
              return yield* new NoteQueryUncertain({
                reason: "empty_unconfirmed",
              });
            }
            return rows;
          },
        ),
        getBody: Effect.fn("NoteQueries.getBody")(function* (input) {
          const args = yield* Schema.decodeEffect(GetNoteBody)(input).pipe(
            Effect.mapError(() => new NoteQueryInputError()),
          );
          const body = yield* invoke(
            () => client.query(getBody, args),
            Schema.NullOr(NoteBody),
          );
          if (body === null) {
            return yield* new NoteQueryUncertain({
              reason: "body_unavailable",
            });
          }
          if (body._id !== args.noteId) {
            return yield* new NoteQueryUncertain({ reason: "scope_mismatch" });
          }
          return body;
        }),
      });
    }),
  );
