import { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import { Context, Effect, Layer, Schema } from "effect";

const Id = Schema.String.check(Schema.isMinLength(1));

export const ArticleAccess = Schema.Struct({ articleId: Id });
export interface ArticleAccess extends Schema.Schema.Type<
  typeof ArticleAccess
> {}

export const BookUnitAccess = Schema.Struct({
  ...ArticleAccess.fields,
  unitIndex: Schema.Natural,
  unitKey: Id,
});
export interface BookUnitAccess extends Schema.Schema.Type<
  typeof BookUnitAccess
> {}

export class NoteAccessInputError extends Schema.TaggedError<
  NoteAccessInputError,
  { readonly brand: unique symbol }
>()("NoteAccess.InputError", {}) {}

export class NoteAccessReadFailure extends Schema.TaggedError<
  NoteAccessReadFailure,
  { readonly brand: unique symbol }
>()("NoteAccess.ReadFailure", {
  reason: Schema.Literals(["sdk_failure", "malformed_result"]),
}) {}

export class NoteAccessUnconfirmed extends Schema.TaggedError<
  NoteAccessUnconfirmed,
  { readonly brand: unique symbol }
>()("NoteAccess.Unconfirmed", {
  reason: Schema.Literals([
    "article_unavailable",
    "unit_unavailable",
    "scope_mismatch",
  ]),
}) {}

export type NoteAccessError =
  | NoteAccessInputError
  | NoteAccessReadFailure
  | NoteAccessUnconfirmed;

export class NoteAccess extends Context.Service<
  NoteAccess,
  {
    readonly confirmArticle: (
      input: ArticleAccess,
    ) => Effect.Effect<ArticleAccess, NoteAccessError>;
    readonly confirmBookUnit: (
      input: BookUnitAccess,
    ) => Effect.Effect<BookUnitAccess, NoteAccessError>;
  }
>()("@lyrid/ios/NoteAccess") {}

const Headers = Schema.Tuple([
  Schema.Struct({
    articleId: Id,
    article: Schema.NullOr(
      Schema.Struct({ title: Schema.String, url: Schema.String }),
    ),
  }),
]);
const Bootstrap = Schema.NullOr(
  Schema.Struct({
    article: Schema.NullOr(Schema.Struct({ _id: Id })),
    isBook: Schema.Boolean,
    unitIndex: Schema.NullOr(Schema.Natural),
    unitKey: Schema.NullOr(Id),
    missingUnit: Schema.Boolean,
  }),
);
const headers = makeFunctionReference<
  "query",
  { articleIds: string[] },
  unknown
>("articleMetadata:headers");
const bootstrap = makeFunctionReference<
  "query",
  { articleId: string; unitIndex: number },
  unknown
>("readerBootstrap:get");

export const makeNoteAccessLayer = (
  convexUrl: string,
  privateFetch: typeof globalThis.fetch,
): Layer.Layer<NoteAccess> =>
  Layer.sync(NoteAccess, () => {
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
        catch: () => new NoteAccessReadFailure({ reason: "sdk_failure" }),
      }).pipe(
        Effect.flatMap((value) =>
          Schema.decodeUnknownEffect(result)(value).pipe(
            Effect.mapError(
              () => new NoteAccessReadFailure({ reason: "malformed_result" }),
            ),
          ),
        ),
      );
    return NoteAccess.of({
      confirmArticle: Effect.fn("NoteAccess.confirmArticle")(function* (input) {
        const scope = yield* Schema.decodeEffect(ArticleAccess)(input).pipe(
          Effect.mapError(() => new NoteAccessInputError()),
        );
        const [header] = yield* invoke(
          () => client.query(headers, { articleIds: [scope.articleId] }),
          Headers,
        );
        if (header.articleId !== scope.articleId) {
          return yield* new NoteAccessUnconfirmed({
            reason: "scope_mismatch",
          });
        }
        if (header.article === null) {
          return yield* new NoteAccessUnconfirmed({
            reason: "article_unavailable",
          });
        }
        return scope;
      }),
      confirmBookUnit: Effect.fn("NoteAccess.confirmBookUnit")(
        function* (input) {
          const scope = yield* Schema.decodeEffect(BookUnitAccess)(input).pipe(
            Effect.mapError(() => new NoteAccessInputError()),
          );
          const current = yield* invoke(
            () =>
              client.query(bootstrap, {
                articleId: scope.articleId,
                unitIndex: scope.unitIndex,
              }),
            Bootstrap,
          );
          if (current === null) {
            return yield* new NoteAccessUnconfirmed({
              reason: "article_unavailable",
            });
          }
          if (!current.isBook || current.unitIndex !== scope.unitIndex) {
            return yield* new NoteAccessUnconfirmed({
              reason: "scope_mismatch",
            });
          }
          if (
            current.missingUnit ||
            current.article === null ||
            current.unitKey === null
          ) {
            return yield* new NoteAccessUnconfirmed({
              reason: "unit_unavailable",
            });
          }
          if (
            current.article._id !== scope.articleId ||
            current.unitKey !== scope.unitKey
          ) {
            return yield* new NoteAccessUnconfirmed({
              reason: "scope_mismatch",
            });
          }
          return scope;
        },
      ),
    });
  });
