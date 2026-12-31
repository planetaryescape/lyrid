import { Effect, Exit, Fiber, FiberSet, Layer, Scope } from "effect";
import type { DiscoveredServer } from "../discovery/MobileServerConfig";
import { NativeIdentityTransportLive } from "../identity/NativeIdentityTransport";
import {
  IdentityProtocolError,
  ReaderIdentity,
  ReaderIdentityLayer,
} from "../identity/ReaderIdentity";
import {
  AuthScopeChanged,
  type AuthState,
  AuthStorageError,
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
        const layerScope = yield* Effect.scope;
        const capabilityScope = yield* Scope.fork(layerScope);
        const inFlight = yield* Scope.provide(FiberSet.make(), capabilityScope);
        let closed = false;
        let switchedTo: DiscoveredServer | undefined;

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
            runScoped(nativeAuth.clearCredentials(sessionHandle)),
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

        const sessionLayer = makeAuthSessionLayer(server, options).pipe(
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

            yield* Effect.addFinalizer((exit) =>
              Effect.gen(function* () {
                closed = true;
                if (switchedTo === undefined) {
                  yield* cancelIdleTwoFactor;
                }
                yield* Scope.close(capabilityScope, exit);
              }),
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
              cancelTwoFactor: (expected) => {
                const crossServer =
                  expected.serverOrigin !== server.serverOrigin;
                return guardOpen(
                  crossServer
                    ? Effect.fail(
                        new AuthScopeChanged({ reason: "server_switched" }),
                      )
                    : session.cancelTwoFactor(expected),
                  crossServer ? "server_switched" : "epoch_stale",
                );
              },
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
                  yield* Effect.uninterruptible(
                    cancelIdleTwoFactor.pipe(
                      Effect.andThen(Scope.close(capabilityScope, Exit.void)),
                    ),
                  );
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
