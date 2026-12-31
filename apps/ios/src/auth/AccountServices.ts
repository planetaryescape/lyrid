import { Effect, Fiber, FiberSet, Layer, Scope } from "effect";
import type { DiscoveredServer } from "../discovery/MobileServerConfig";
import { NativeIdentityTransportLive } from "../identity/NativeIdentityTransport";
import {
  IdentityProtocolError,
  ReaderIdentity,
  ReaderIdentityLayer,
} from "../identity/ReaderIdentity";
import {
  AuthScopeChanged,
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

/**
 * Composes server-scoped iOS authentication services for one `DiscoveredServer`.
 *
 * Acquires fresh `NativeAuthTransport`, `NativeOfflineReaderStoreLive`,
 * `NativeIdentityTransportLive`, `ReaderIdentityLayer`, `PrivateAuthTransport`,
 * and `AuthSession` capabilities bound to `server` and the owning scope.
 * Requires an injected `DeviceOwnerAuthentication` layer, prevents requests from
 * crossing servers, and cancels in-flight native work when the scope closes.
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
          reason: "epoch_stale" | "server_switched" = "epoch_stale",
        ) {
          if (closed) {
            return yield* new AuthScopeChanged({ reason });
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
                  if (
                    targetServer.serverOrigin !== server.serverOrigin ||
                    targetServer.sessionContainerKey !==
                      server.sessionContainerKey ||
                    targetServer.authBaseUrl !== server.authBaseUrl ||
                    targetServer.convexUrl !== server.convexUrl ||
                    targetServer.convexSiteUrl !== server.convexSiteUrl
                  ) {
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
          send: Effect.fnUntraced(function* (sessionHandle, request) {
            return yield* runScoped(
              Effect.scoped(nativeAuth.send(sessionHandle, request)),
            );
          }),
          clearCredentials: Effect.fnUntraced(function* (sessionHandle) {
            return yield* runScoped(nativeAuth.clearCredentials(sessionHandle));
          }),
          readOfflineReader: Effect.fnUntraced(function* (sessionHandle) {
            return yield* runOffline(
              sessionHandle,
              offlineStore.readOfflineReader(sessionHandle),
            );
          }),
          writeOfflineReader: Effect.fnUntraced(
            function* (sessionHandle, reader) {
              return yield* runOffline(
                sessionHandle,
                offlineStore.writeOfflineReader(sessionHandle, reader),
              );
            },
          ),
          clearOfflineReader: Effect.fnUntraced(function* (sessionHandle) {
            return yield* runOffline(
              sessionHandle,
              offlineStore.clearOfflineReader(sessionHandle),
            );
          }),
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
            yield* Effect.addFinalizer((exit) =>
              Effect.sync(() => {
                closed = true;
              }).pipe(Effect.andThen(Scope.close(capabilityScope, exit))),
            );
            return AuthSession.of({
              ...session,
              currentScope: Effect.gen(function* () {
                if (closed) {
                  return yield* new SessionRequired({ reason: "signed_out" });
                }
                return yield* session.currentScope;
              }),
              restore: guardOpen(session.restore),
              unlockOffline: guardOpen(session.unlockOffline),
              signIn: Effect.fnUntraced(function* (input) {
                return yield* guardOpen(session.signIn(input));
              }),
              acquireToken: Effect.fnUntraced(function* (expectedScope) {
                return yield* guardOpen(
                  session.acquireToken(expectedScope),
                  expectedScope !== undefined &&
                    expectedScope.serverOrigin !== server.serverOrigin
                    ? "server_switched"
                    : "epoch_stale",
                );
              }),
              signOut: guardOpen(session.signOut),
            });
          }),
        ).pipe(Layer.provide(sessionLayer));
      }),
    ).pipe(Layer.provide(NativeOfflineReaderStoreLive)),
  );
}
