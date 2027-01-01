import { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import { Context, Effect, Layer, Schema } from "effect";

export const CreateNote = Schema.Struct({
  articleId: Schema.String,
  selectedText: Schema.String,
  selectedStartOffset: Schema.optionalKey(Schema.Finite),
  selectedEndOffset: Schema.optionalKey(Schema.Finite),
  unitIndex: Schema.optionalKey(Schema.Natural),
  annotationId: Schema.optionalKey(Schema.String),
  prompt: Schema.optionalKey(Schema.String),
  content: Schema.String,
  contentPlain: Schema.String,
  clientKey: Schema.optionalKey(Schema.String),
});
export interface CreateNote extends Schema.Schema.Type<typeof CreateNote> {}

export const UpdateNote = Schema.Struct({
  noteId: Schema.String,
  content: Schema.String,
  contentPlain: Schema.String,
});
export interface UpdateNote extends Schema.Schema.Type<typeof UpdateNote> {}

export const RemoveNote = Schema.Struct({ noteId: Schema.String });
export interface RemoveNote extends Schema.Schema.Type<typeof RemoveNote> {}

export class NoteMutationInputError extends Schema.TaggedError<
  NoteMutationInputError,
  { readonly brand: unique symbol }
>()("NoteMutation.InputError", {}) {}

export class NoteMutationUncertain extends Schema.TaggedError<
  NoteMutationUncertain,
  { readonly brand: unique symbol }
>()("NoteMutation.Uncertain", {
  reason: Schema.Literals(["sdk_failure", "malformed_result"]),
}) {}

export type NoteMutationError = NoteMutationInputError | NoteMutationUncertain;

export class NoteMutations extends Context.Service<
  NoteMutations,
  {
    readonly create: (
      input: CreateNote,
    ) => Effect.Effect<string, NoteMutationError>;
    readonly update: (
      input: UpdateNote,
    ) => Effect.Effect<null, NoteMutationError>;
    readonly remove: (
      input: RemoveNote,
    ) => Effect.Effect<null, NoteMutationError>;
  }
>()("@lyrid/ios/NoteMutations") {}

const create = makeFunctionReference<"mutation", CreateNote, unknown>(
  "userNotes:create",
);
const update = makeFunctionReference<"mutation", UpdateNote, unknown>(
  "userNotes:update",
);
const remove = makeFunctionReference<"mutation", RemoveNote, unknown>(
  "userNotes:remove",
);

export const makeNoteMutationsLayer = (
  convexUrl: string,
  privateFetch: typeof globalThis.fetch,
): Layer.Layer<NoteMutations> =>
  Layer.effect(
    NoteMutations,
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
          catch: () => new NoteMutationUncertain({ reason: "sdk_failure" }),
        }).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(result)),
          Effect.mapError((error) =>
            error instanceof NoteMutationUncertain
              ? error
              : new NoteMutationUncertain({ reason: "malformed_result" }),
          ),
        );
      return NoteMutations.of({
        create: Effect.fn("NoteMutations.create")(function* (input) {
          const args = yield* Schema.decodeEffect(CreateNote)(input).pipe(
            Effect.mapError(() => new NoteMutationInputError()),
          );
          return yield* invoke(
            () => client.mutation(create, args, { skipQueue: true }),
            Schema.String.check(Schema.isMinLength(1)),
          );
        }),
        update: Effect.fn("NoteMutations.update")(function* (input) {
          const args = yield* Schema.decodeEffect(UpdateNote)(input).pipe(
            Effect.mapError(() => new NoteMutationInputError()),
          );
          return yield* invoke(
            () => client.mutation(update, args, { skipQueue: true }),
            Schema.Null,
          );
        }),
        remove: Effect.fn("NoteMutations.remove")(function* (input) {
          const args = yield* Schema.decodeEffect(RemoveNote)(input).pipe(
            Effect.mapError(() => new NoteMutationInputError()),
          );
          return yield* invoke(
            () => client.mutation(remove, args, { skipQueue: true }),
            Schema.Null,
          );
        }),
      });
    }),
  );
