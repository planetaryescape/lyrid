import { Native } from "@effect/ui-native";
import {
  Context,
  Effect,
  Exit,
  Layer,
  Option,
  PubSub,
  Redacted,
  Ref,
  Schema,
  Scope,
  Semaphore,
  Stream,
} from "effect";
import { Subscription } from "effect/ui";
import { makeAccountServicesLayer } from "../auth/AccountServices";
import { AuthStorageError } from "../auth/AuthModels";
import {
  AuthSession,
  type AuthSessionInterface,
  DeviceOwnerAuthentication,
} from "../auth/AuthSession";
import { DiscoveredServer } from "../discovery/MobileServerConfig";
import { ServerOrigin } from "../discovery/ServerOrigin";

/** UI-safe identity for the currently active verified server account scope. */
export const ActiveAccountSummary = Schema.Struct({
  id: Schema.Int,
  serverOrigin: Schema.Redacted(ServerOrigin),
  isDefaultServer: Schema.Boolean,
});
export interface ActiveAccountSummary extends Schema.Schema.Type<
  typeof ActiveAccountSummary
> {}

/** Typed failure returned when a requested account binding is no longer active. */
export class AccountBindingUnavailable extends Schema.TaggedError<
  AccountBindingUnavailable,
  { readonly brand: unique symbol }
>()("App.AccountBindingUnavailable", {}) {}

/** App-level owner for the active server-scoped `AuthSession` lifetime. */
export interface AccountSessionHostInterface {
  readonly currentBinding: Effect.Effect<Option.Option<ActiveAccountSummary>>;
  readonly changes: Stream.Stream<Option.Option<ActiveAccountSummary>>;
  readonly selectServer: (
    server: DiscoveredServer,
  ) => Effect.Effect<ActiveAccountSummary, AuthStorageError>;
  readonly sessionFor: (
    bindingId: number,
  ) => Effect.Effect<AuthSessionInterface, AccountBindingUnavailable>;
}

export class AccountSessionHost extends Context.Service<
  AccountSessionHost,
  AccountSessionHostInterface
>()("@lyrid/ios/AccountSessionHost") {}

interface ActiveAccountEntry {
  readonly id: number;
  readonly server: DiscoveredServer;
  readonly scope: Scope.Closeable;
  readonly session: AuthSessionInterface;
  readonly summary: ActiveAccountSummary;
}

const sameDiscoveredServer = Schema.toEquivalence(DiscoveredServer);

/**
 * Subscribes a UI component to the current and future active account binding
 * without missing transitions between reading initial state and pulling events.
 */
export function watchActiveAccount<Msg>(
  key: string,
  map: (account: ActiveAccountSummary | null) => Msg,
): Subscription.Subscription<Msg, AccountSessionHost> {
  return Subscription.make(
    key,
    Stream.unwrap(
      Effect.gen(function* () {
        const host = yield* AccountSessionHost;
        const pull = yield* Stream.toPull(host.changes);
        const initial = yield* host.currentBinding;
        return Stream.concat(
          Stream.make(initial),
          Stream.fromPull(Effect.succeed(pull)),
        );
      }),
    ).pipe(Stream.map((account) => map(Option.getOrNull(account)))),
  );
}

/**
 * Live `AccountSessionHost` owning one fresh scoped `makeAccountServicesLayer`
 * instance at a time for a verified `DiscoveredServer`.
 *
 * Switching servers closes the previous account scope before building the next
 * one. Selecting the already-active server preserves its scope and session.
 */
export const AccountSessionHostLive: Layer.Layer<
  AccountSessionHost,
  never,
  DeviceOwnerAuthentication
> = Layer.effect(
  AccountSessionHost,
  Effect.gen(function* () {
    const device = yield* Native.Device;
    const deviceOwnerAuth = yield* DeviceOwnerAuthentication;
    const activeRef = yield* Ref.make<Option.Option<ActiveAccountEntry>>(
      Option.none(),
    );
    const events =
      yield* PubSub.sliding<Option.Option<ActiveAccountSummary>>(16);
    const switchLock = yield* Semaphore.make(1);
    let nextId = 0;
    let closed = false;

    yield* Effect.addFinalizer((exit) =>
      switchLock.withPermits(1)(
        Effect.gen(function* () {
          closed = true;
          const previous = yield* Ref.getAndSet(activeRef, Option.none());
          if (Option.isSome(previous)) {
            yield* Scope.close(previous.value.scope, exit);
          }
          yield* PubSub.shutdown(events);
        }),
      ),
    );

    return AccountSessionHost.of({
      currentBinding: Ref.get(activeRef).pipe(
        Effect.map(Option.map((entry) => entry.summary)),
      ),
      changes: Stream.fromPubSub(events),
      // Keep spans on the allowlisted auth and native adapter operations in PrivacySerialization.
      selectServer: Effect.fnUntraced(function* (server: DiscoveredServer) {
        return yield* switchLock.withPermits(1)(
          Effect.gen(function* () {
            if (closed) {
              return yield* new AuthStorageError({ reason: "unavailable" });
            }

            const previous = yield* Ref.get(activeRef);
            if (
              Option.isSome(previous) &&
              sameDiscoveredServer(previous.value.server, server)
            ) {
              return previous.value.summary;
            }

            if (Option.isSome(previous)) {
              yield* Effect.uninterruptible(
                Effect.gen(function* () {
                  yield* Ref.set(activeRef, Option.none());
                  yield* PubSub.publish(events, Option.none());
                  yield* Scope.close(previous.value.scope, Exit.void);
                }),
              );
            }

            return yield* Effect.uninterruptibleMask((restore) =>
              Effect.gen(function* () {
                const nextScope = yield* Scope.make();
                const accountLayer = makeAccountServicesLayer(server).pipe(
                  Layer.provide(
                    Layer.succeed(DeviceOwnerAuthentication, deviceOwnerAuth),
                  ),
                );
                const context = yield* restore(
                  Layer.buildWithScope(accountLayer, nextScope).pipe(
                    Effect.provideService(Native.Device, device),
                  ),
                ).pipe(
                  Effect.onError((cause) =>
                    Scope.close(nextScope, Exit.failCause(cause)),
                  ),
                );

                const session = Context.get(context, AuthSession);
                const id = ++nextId;
                const summary = ActiveAccountSummary.make({
                  id,
                  serverOrigin: Redacted.make(server.serverOrigin),
                  isDefaultServer: server.isDefaultServer,
                });
                yield* Ref.set(
                  activeRef,
                  Option.some({
                    id,
                    server,
                    scope: nextScope,
                    session,
                    summary,
                  }),
                );
                yield* PubSub.publish(events, Option.some(summary));
                return summary;
              }),
            );
          }),
        );
      }),
      sessionFor: Effect.fnUntraced(function* (bindingId: number) {
        const active = yield* Ref.get(activeRef);
        if (Option.isNone(active) || active.value.id !== bindingId) {
          return yield* new AccountBindingUnavailable();
        }
        return active.value.session;
      }),
    });
  }),
);
