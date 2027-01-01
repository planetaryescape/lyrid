import {
  Context,
  Effect,
  FiberHandle,
  Layer,
  Option,
  Redacted,
  Schema,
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

export class SavedServerHost extends Context.Service<
  SavedServerHost,
  {
    readonly changes: Stream.Stream<SavedServerState>;
    readonly retry: Effect.Effect<void>;
  }
>()("@lyrid/ios/SavedServerHost") {}

export const SavedServerHostLive = Layer.effect(
  SavedServerHost,
  Effect.gen(function* () {
    const store = yield* SelectedServerStore;
    const reader = yield* FiberHandle.make<void, never>();
    const state = yield* SubscriptionRef.make<SavedServerState>(
      SavedServerState.Loading(),
    );
    const read = Effect.fn("SavedServerHost.read")(function* () {
      yield* SubscriptionRef.set(state, SavedServerState.Loading());
      const result = yield* store.read.pipe(
        Effect.match({
          onSuccess: Option.match({
            onNone: () => SavedServerState.Missing(),
            onSome: (origin) =>
              SavedServerState.Saved({ origin: Redacted.make(origin) }),
          }),
          onFailure: ({ reason }) => SavedServerState.ReadFailed({ reason }),
        }),
      );
      yield* SubscriptionRef.set(state, result);
    });

    const retry = FiberHandle.run(reader, read(), {
      onlyIfMissing: true,
    }).pipe(Effect.asVoid);
    yield* retry;
    return SavedServerHost.of({
      changes: SubscriptionRef.changes(state),
      retry,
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
