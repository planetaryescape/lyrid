import {
  Context,
  Effect,
  Fiber,
  FiberHandle,
  FiberSet,
  Layer,
  Match,
  Option,
  Redacted,
  Schema,
  Semaphore,
  Stream,
  SubscriptionRef,
} from "effect";
import { Command, Subscription, UiSchema } from "effect/ui";
import {
  SelectedServerStorageError,
  SelectedServerStore,
} from "../discovery/NativeSelectedServerStore";
import { PersistedServerOrigin } from "../discovery/PersistedServerOrigin";

export const SavedServerState = UiSchema.TaggedEnum({
  Loading: {},
  Missing: {},
  Saved: { origin: Schema.Redacted(PersistedServerOrigin) },
  ReadFailed: { reason: SelectedServerStorageError.fields.reason },
});
export type SavedServerState = typeof SavedServerState.Type;

export class SavedServerSaveRejected extends Schema.TaggedError<
  SavedServerSaveRejected,
  { readonly brand: unique symbol }
>()("App.SavedServerSaveRejected", {
  reason: Schema.Literals(["read_required", "changed"]),
}) {}

export class SavedServerWriteUncertain extends Schema.TaggedError<
  SavedServerWriteUncertain,
  { readonly brand: unique symbol }
>()("App.SavedServerWriteUncertain", {
  reason: SelectedServerStorageError.fields.reason,
  readback: Schema.Literals([
    "candidate",
    "prior",
    "unexpected",
    "missing",
    "unknown",
  ]),
}) {}

export interface SavedServerSave {
  readonly expected: Option.Option<PersistedServerOrigin>;
  readonly origin: PersistedServerOrigin;
}

const checkPrior = (
  state: SavedServerState,
  expected: Option.Option<PersistedServerOrigin>,
) =>
  SavedServerState.match(state, {
    Loading: () =>
      Effect.fail(new SavedServerSaveRejected({ reason: "read_required" })),
    ReadFailed: () =>
      Effect.fail(new SavedServerSaveRejected({ reason: "read_required" })),
    Missing: () =>
      Option.isNone(expected)
        ? Effect.void
        : Effect.fail(new SavedServerSaveRejected({ reason: "changed" })),
    Saved: ({ origin }) =>
      Option.contains(expected, Redacted.value(origin))
        ? Effect.void
        : Effect.fail(new SavedServerSaveRejected({ reason: "changed" })),
  });

export class SavedServerHost extends Context.Service<
  SavedServerHost,
  {
    readonly changes: Stream.Stream<SavedServerState>;
    readonly retry: Effect.Effect<void>;
    readonly save: (
      input: SavedServerSave,
    ) => Effect.Effect<
      void,
      SavedServerSaveRejected | SavedServerWriteUncertain
    >;
  }
>()("@lyrid/ios/SavedServerHost") {}

export const SavedServerHostLive = Layer.effect(
  SavedServerHost,
  Effect.gen(function* () {
    const store = yield* SelectedServerStore;
    const reader = yield* FiberHandle.make<void, never>();
    const writers = yield* FiberSet.make<
      void,
      SavedServerSaveRejected | SavedServerWriteUncertain
    >();
    const lock = yield* Semaphore.make(1);
    let readRequired = false;
    const state = yield* SubscriptionRef.make<SavedServerState>(
      SavedServerState.Loading(),
    );
    const read = Effect.fn("SavedServerHost.read")(() =>
      store.read.pipe(
        Effect.match({
          onSuccess: Option.match({
            onNone: () => SavedServerState.Missing(),
            onSome: (origin) =>
              SavedServerState.Saved({ origin: Redacted.make(origin) }),
          }),
          onFailure: ({ reason }) => SavedServerState.ReadFailed({ reason }),
        }),
      ),
    );

    const retry = Effect.gen(function* () {
      const resolvesUncertainty = readRequired;
      yield* FiberHandle.run(
        reader,
        lock.withPermits(1)(
          Effect.gen(function* () {
            yield* SubscriptionRef.set(state, SavedServerState.Loading());
            const result = yield* read();
            yield* SubscriptionRef.set(state, result);
            if (resolvesUncertainty && result._tag !== "ReadFailed") {
              readRequired = false;
            }
          }),
        ),
        { onlyIfMissing: true },
      );
    }).pipe(Effect.withSpan("SavedServerHost.retry"));

    const save = Effect.fn("SavedServerHost.save")(function* ({
      expected,
      origin,
    }: SavedServerSave) {
      return yield* Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const writer = yield* FiberSet.run(
            writers,
            lock.withPermits(1)(
              Effect.gen(function* () {
                if (readRequired) {
                  return yield* new SavedServerSaveRejected({
                    reason: "read_required",
                  });
                }
                yield* checkPrior(yield* SubscriptionRef.get(state), expected);
                const prior = yield* read();
                yield* SubscriptionRef.set(state, prior);
                yield* checkPrior(prior, expected);
                if (Option.contains(expected, origin)) return;

                return yield* Effect.uninterruptible(
                  Effect.gen(function* () {
                    yield* store.write(origin).pipe(
                      Effect.catch((error) =>
                        Effect.gen(function* () {
                          readRequired = true;
                          const observed = yield* read();
                          yield* SubscriptionRef.set(state, observed);
                          const readback = Match.value(observed).pipe(
                            Match.tagsExhaustive({
                              Saved: ({ origin: actual }) => {
                                const value = Redacted.value(actual);
                                if (value === origin)
                                  return "candidate" as const;
                                return Option.contains(expected, value)
                                  ? ("prior" as const)
                                  : ("unexpected" as const);
                              },
                              Missing: () =>
                                Option.isNone(expected)
                                  ? ("prior" as const)
                                  : ("missing" as const),
                              ReadFailed: () => "unknown" as const,
                            }),
                          );
                          return yield* new SavedServerWriteUncertain({
                            reason: error.reason,
                            readback,
                          });
                        }),
                      ),
                    );
                    yield* SubscriptionRef.set(
                      state,
                      SavedServerState.Saved({
                        origin: Redacted.make(origin),
                      }),
                    );
                  }),
                );
              }),
            ),
            { startImmediately: false },
          );
          return yield* restore(Fiber.join(writer)).pipe(
            Effect.onInterrupt(() => Fiber.interrupt(writer)),
          );
        }),
      );
    });

    yield* retry;
    return SavedServerHost.of({
      changes: SubscriptionRef.changes(state),
      retry,
      save,
    });
  }),
);

export class RetrySavedServer extends Command.Service<RetrySavedServer>()(
  "App.retrySavedServer",
  { success: Schema.Void, mode: "switch" },
) {
  static readonly layer = this.toLayer(
    Effect.map(SavedServerHost, (host) => () => host.retry),
  );
}

export function watchSavedServer<Msg>(
  key: string,
  map: (state: SavedServerState) => Msg,
): Subscription.Subscription<Msg, SavedServerHost> {
  return Subscription.make(
    key,
    Stream.unwrap(Effect.map(SavedServerHost, (host) => host.changes)).pipe(
      Stream.map(map),
    ),
  );
}
