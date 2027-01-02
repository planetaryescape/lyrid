import { Native } from "@effect/ui-native";
import {
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  FiberSet,
  Layer,
  Option,
  Ref,
  Schema,
  Scope,
  Semaphore,
  Stream,
} from "effect";
import { publishGlance } from "../app/Glance";
import type { DiscoveredServer } from "../discovery/MobileServerConfig";
import {
  clearShareAccount,
  readShareAccount,
  setShareAccount,
} from "../intake/ShareInbox";
import { NativeIdentityTransportLive } from "../identity/NativeIdentityTransport";
import {
  IdentityProtocolError,
  ReaderIdentity,
  ReaderIdentityLayer,
} from "../identity/ReaderIdentity";
import {
  AccountScope,
  AuthScopeChanged,
  type AuthState,
  AuthStorageError,
  INITIAL_SESSION_EPOCH,
  type SessionHandle,
  SessionRequired,
  sessionHandleFor,
} from "./AuthModels";
import {
  AuthSession,
  type AuthSessionOptions,
  DeviceOwnerAuthentication,
  makeAuthSessionLayer,
} from "./AuthSession";
import { makePrivateAuthTransportLayer } from "./AuthTransport";
import { makeNativeAuthTransport } from "./NativeAuthTransport";
import {
  NativeOfflineReaderStoreLive,
  OfflineReaderStore,
} from "./NativeOfflineReaderStore";

function sameDiscoveredServer(
  left: DiscoveredServer,
  right: DiscoveredServer,
): boolean {
  return (
    left.serverOrigin === right.serverOrigin &&
    left.sessionContainerKey === right.sessionContainerKey &&
    left.authBaseUrl === right.authBaseUrl &&
    left.convexUrl === right.convexUrl &&
    left.convexSiteUrl === right.convexSiteUrl
  );
}

const AllowCancelClear = Context.Reference<boolean>(
  "@lyrid/ios/AccountServices/AllowCancelClear",
  { defaultValue: () => false },
);

/**
 * Composes server-scoped iOS authentication services for one `DiscoveredServer`.
 *
 * Acquires fresh `NativeAuthTransport`, `NativeOfflineReaderStoreLive`,
 * `NativeIdentityTransportLive`, `ReaderIdentityLayer`, `PrivateAuthTransport`,
 * and `AuthSession` capabilities bound to `server` and the owning scope.
 * Requires an injected `DeviceOwnerAuthentication` layer, prevents requests or
 * state mutations from crossing servers or changed backends, and cancels
 * in-flight native work when the scope closes or switches away.
 */
export function makeAccountServicesLayer(
  server: DiscoveredServer,
  options: AuthSessionOptions = {},
): Layer.Layer<AuthSession, AuthStorageError, DeviceOwnerAuthentication> {
  const expectedHandle = sessionHandleFor(server);

  return Layer.fresh(
    Layer.unwrap(
      Effect.gen(function* () {
        const device = yield* Native.Device;
        const shareAccount = yield* readShareAccount(device);
        const localScope =
          shareAccount !== null &&
          shareAccount.serverOrigin === server.serverOrigin &&
          shareAccount.sessionHandle === expectedHandle
            ? Schema.decodeOption(AccountScope)({
                serverOrigin: server.serverOrigin,
                sessionHandle: expectedHandle,
                authUserId: shareAccount.authUserId,
                readerId: shareAccount.readerId,
                sessionId: shareAccount.sessionId,
                isOwner: shareAccount.isOwner ?? false,
                epoch: INITIAL_SESSION_EPOCH,
                locallyRestored: true,
              })
            : Option.none();
        const layerScope = yield* Effect.scope;
        const capabilityScope = yield* Scope.fork(layerScope);
        const inFlight = yield* Scope.provide(FiberSet.make(), capabilityScope);
        const disposalLock = yield* Semaphore.make(1);
        const activeCancels = new Set<Deferred.Deferred<void>>();
        const activeClears = new Set<Deferred.Deferred<void>>();
        let closed = false;
        let capabilitiesClosed = false;
        let switchedTo: DiscoveredServer | undefined;

        const trackPending = <A, E>(
          set: Set<Deferred.Deferred<void>>,
          restore: <A2, E2, R2>(
            effect: Effect.Effect<A2, E2, R2>,
          ) => Effect.Effect<A2, E2, R2>,
          effect: Effect.Effect<A, E>,
        ) => {
          const done = Deferred.makeUnsafe<void>();
          set.add(done);
          return restore(effect).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                set.delete(done);
                Deferred.doneUnsafe(done, Exit.void);
              }),
            ),
          );
        };

        // Tracing spans remain on the underlying service/adapter Effect.fn operations
        // allowlisted by PrivacySerialization.
        const runScoped = Effect.fnUntraced(function* <A, E>(
          effect: Effect.Effect<A, E>,
        ) {
          return yield* Effect.uninterruptibleMask((restore) =>
            Effect.gen(function* () {
              const fiber = yield* FiberSet.run(inFlight, effect, {
                startImmediately: false,
              });
              return yield* restore(Fiber.join(fiber)).pipe(
                Effect.onInterrupt(() => Fiber.interrupt(fiber)),
              );
            }),
          );
        });

        const runOffline = Effect.fnUntraced(function* <A, E>(
          sessionHandle: SessionHandle,
          effect: Effect.Effect<A, E>,
        ) {
          if (sessionHandle !== expectedHandle) {
            return yield* new AuthStorageError({ reason: "unavailable" });
          }
          return yield* runScoped(effect);
        });

        const guardOpen = Effect.fnUntraced(function* <A, E>(
          effect: Effect.Effect<A, E>,
          closedReason: "epoch_stale" | "server_switched" = "epoch_stale",
        ) {
          if (switchedTo !== undefined) {
            return yield* new AuthScopeChanged({ reason: "server_switched" });
          }
          if (closed) {
            return yield* new AuthScopeChanged({ reason: closedReason });
          }
          return yield* effect;
        });

        const nativeAuth = yield* makeNativeAuthTransport(server);
        const deviceOwnerAuth = yield* DeviceOwnerAuthentication;
        const offlineStore = yield* OfflineReaderStore;

        const scopedIdentityLayer = Layer.effect(
          ReaderIdentity,
          Effect.gen(function* () {
            const identity = yield* ReaderIdentity;
            return ReaderIdentity.of({
              resolveReader: Effect.fnUntraced(
                function* (targetServer, convexJwt) {
                  if (!sameDiscoveredServer(targetServer, server)) {
                    return yield* new IdentityProtocolError({
                      reason: "sdk_response",
                    });
                  }
                  return yield* runScoped(
                    identity.resolveReader(targetServer, convexJwt),
                  );
                },
              ),
            });
          }),
        ).pipe(
          Layer.provide(ReaderIdentityLayer),
          Layer.provide(NativeIdentityTransportLive),
        );

        const privateTransportLayer = makePrivateAuthTransportLayer({
          send: (sessionHandle, request) =>
            runScoped(Effect.scoped(nativeAuth.send(sessionHandle, request))),
          clearCredentials: (sessionHandle) =>
            Effect.uninterruptibleMask((restore) =>
              Effect.gen(function* () {
                const allowedForCancel = yield* AllowCancelClear;
                if (
                  capabilitiesClosed ||
                  ((closed || switchedTo !== undefined) && !allowedForCancel)
                ) {
                  return yield* Effect.interrupt;
                }
                return yield* trackPending(
                  activeClears,
                  restore,
                  nativeAuth.clearCredentials(sessionHandle),
                );
              }),
            ),
          readOfflineReader: (sessionHandle) =>
            runOffline(
              sessionHandle,
              offlineStore.readOfflineReader(sessionHandle),
            ),
          writeOfflineReader: (sessionHandle, reader) =>
            runOffline(
              sessionHandle,
              offlineStore.writeOfflineReader(sessionHandle, reader),
            ),
          clearOfflineReader: (sessionHandle) =>
            runOffline(
              sessionHandle,
              offlineStore.clearOfflineReader(sessionHandle),
            ),
        }).pipe(Layer.provide(scopedIdentityLayer));

        const scopedDeviceOwnerAuthLayer = Layer.succeed(
          DeviceOwnerAuthentication,
          DeviceOwnerAuthentication.of({
            evaluatePolicy: Effect.fnUntraced(function* (request) {
              return yield* runScoped(deviceOwnerAuth.evaluatePolicy(request));
            }),
          }),
        );

        const sessionLayer = makeAuthSessionLayer(server, {
          ...options,
          ...(Option.isSome(localScope)
            ? { localScope: localScope.value }
            : {}),
        }).pipe(
          Layer.provide(
            Layer.merge(privateTransportLayer, scopedDeviceOwnerAuthLayer),
          ),
        );

        return Layer.effect(
          AuthSession,
          Effect.gen(function* () {
            const session = yield* AuthSession;
            const cancelIdleTwoFactor = Effect.gen(function* () {
              const state = yield* session.currentState;
              if (
                state._tag === "Authenticating" &&
                state.stage === "awaiting_two_factor" &&
                sameDiscoveredServer(state.server, server)
              ) {
                yield* session
                  .cancelTwoFactor({
                    serverOrigin: state.server.serverOrigin,
                    epoch: state.epoch,
                  })
                  .pipe(Effect.ignore);
              }
            });

            const disposeCapabilities = (exit: Exit.Exit<unknown, unknown>) =>
              Effect.uninterruptible(
                disposalLock.withPermits(1)(
                  Effect.gen(function* () {
                    if (capabilitiesClosed) return;
                    yield* Scope.close(capabilityScope, exit);
                    for (const done of [...activeCancels]) {
                      yield* Deferred.await(done);
                    }
                    yield* Effect.provideService(
                      cancelIdleTwoFactor,
                      AllowCancelClear,
                      true,
                    );
                    capabilitiesClosed = true;
                    for (const done of [...activeClears]) {
                      yield* Deferred.await(done);
                    }
                  }),
                ),
              );

            yield* Effect.addFinalizer((exit) =>
              Effect.gen(function* () {
                closed = true;
                yield* disposeCapabilities(exit);
              }),
            );

            const mirroredAccount = yield* Ref.make<{
              readonly serverOrigin: string;
              readonly authUserId: string;
              readonly readerId: string;
            } | null>(null);
            const applyShareAccount = (state: AuthState) =>
              Effect.gen(function* () {
                if (
                  state._tag === "Authenticated" ||
                  state._tag === "RenewalNeeded"
                ) {
                  yield* setShareAccount(device, server, state.scope);
                  yield* Ref.set(mirroredAccount, {
                    serverOrigin: server.serverOrigin,
                    authUserId: state.scope.authUserId,
                    readerId: state.scope.readerId,
                  });
                  return;
                }
                const previous = yield* Ref.get(mirroredAccount);
                if (previous !== null) {
                  yield* clearShareAccount(device, previous);
                  yield* Ref.set(mirroredAccount, null);
                  yield* publishGlance({ current: null });
                }
              }).pipe(Effect.ignore);
            yield* applyShareAccount(yield* session.currentState);
            yield* session.changes.pipe(
              Stream.runForEach((event) =>
                event._tag === "StateChanged"
                  ? applyShareAccount(event.state)
                  : Effect.void,
              ),
              Effect.forkScoped,
            );
            yield* Effect.addFinalizer(() =>
              Ref.get(mirroredAccount).pipe(
                Effect.flatMap((previous) =>
                  previous === null
                    ? Effect.void
                    : clearShareAccount(device, previous),
                ),
                Effect.ignore,
              ),
            );

            const fencedState = Effect.map(
              session.currentState,
              (state): AuthState => ({
                _tag: "SignedOut",
                server: switchedTo ?? server,
                epoch:
                  state._tag === "Authenticated" ||
                  state._tag === "RenewalNeeded"
                    ? state.scope.epoch
                    : state.epoch,
                reason:
                  switchedTo !== undefined ? "server_switched" : "signed_out",
              }),
            );

            return AuthSession.of({
              changes: session.changes,
              currentState: Effect.suspend(() =>
                closed || switchedTo !== undefined
                  ? fencedState
                  : session.currentState,
              ),
              currentScope: Effect.gen(function* () {
                if (closed || switchedTo !== undefined) {
                  return yield* new SessionRequired({ reason: "signed_out" });
                }
                return yield* session.currentScope;
              }),
              restore: guardOpen(session.restore),
              unlockOffline: guardOpen(session.unlockOffline),
              signIn: (input) => guardOpen(session.signIn(input)),
              cancelTwoFactor: (expected) =>
                Effect.uninterruptibleMask((restore) =>
                  Effect.gen(function* () {
                    if (
                      switchedTo !== undefined ||
                      expected.serverOrigin !== server.serverOrigin
                    ) {
                      return yield* new AuthScopeChanged({
                        reason: "server_switched",
                      });
                    }
                    if (closed) {
                      return yield* new AuthScopeChanged({
                        reason: "epoch_stale",
                      });
                    }
                    return yield* trackPending(
                      activeCancels,
                      restore,
                      Effect.provideService(
                        session.cancelTwoFactor(expected),
                        AllowCancelClear,
                        true,
                      ),
                    );
                  }),
                ),
              acquireToken: (expectedScope) =>
                guardOpen(
                  session.acquireToken(expectedScope),
                  expectedScope !== undefined &&
                    expectedScope.serverOrigin !== server.serverOrigin
                    ? "server_switched"
                    : "epoch_stale",
                ),
              invalidateToken: Effect.fnUntraced(
                function* (scope, rejectedToken) {
                  if (closed || switchedTo !== undefined) return;
                  yield* session.invalidateToken(scope, rejectedToken);
                },
              ),
              signOut: guardOpen(session.signOut),
              switchServer: Effect.fnUntraced(function* (next) {
                if (closed || switchedTo !== undefined) {
                  return yield* fencedState;
                }
                if (!sameDiscoveredServer(next, server)) {
                  switchedTo = next;
                  yield* disposeCapabilities(Exit.void);
                  if (closed) {
                    return yield* fencedState;
                  }
                }
                return yield* session.switchServer(next);
              }),
            });
          }),
        ).pipe(Layer.provide(sessionLayer));
      }),
    ).pipe(Layer.provide(NativeOfflineReaderStoreLive)),
  );
}
