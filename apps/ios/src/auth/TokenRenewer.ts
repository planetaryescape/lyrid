import {
  Cause,
  Clock,
  Deferred,
  Effect,
  Exit,
  FiberMap,
  Match,
  Metric,
  Option,
  PubSub,
  type Redacted,
  Ref,
  type Semaphore,
} from "effect";
import type { DiscoveredServer } from "../discovery/MobileServerConfig";
import {
  type AccountScope,
  type AcquireTokenError,
  AuthScopeChanged,
  type AuthStorageError,
  type AuthState,
  type AuthorizedCredential,
  isConvexTokenFresh,
  sameAccountScope,
  type SessionEpoch,
  type SessionEvent,
  type SessionRequired,
} from "./AuthModels";
import {
  type AuthProtocolOptions,
  fetchConvexToken,
  type PrivateAuthTransportInterface,
} from "./AuthTransport";

export type ScopeChangeReason =
  | "signed_out"
  | "server_switched"
  | "epoch_stale";

interface CachedJwt {
  readonly token: Redacted.Redacted<string>;
  readonly expiresAtMs: number;
}

interface InflightRenewal {
  readonly id: number;
  readonly deferred: Deferred.Deferred<AuthorizedCredential, AcquireTokenError>;
}

// Single epoch-fenced slot + Deferred owns the active JWT rather than a fixed-TTL
// Effect Cache because TTL is dynamic per JWT `exp`, 401 must revoke the session
// state machine, and waiter interruption keeps peer renewal alive while signOut
// or switchServer cancels it immediately.
export interface AuthInternalState {
  readonly auth: AuthState;
  readonly epoch: SessionEpoch;
  readonly cachedJwt: Option.Option<CachedJwt>;
  readonly inflightRenewal: Option.Option<InflightRenewal>;
}

interface TokenRenewerDeps {
  readonly stateRef: Ref.Ref<AuthInternalState>;
  readonly commitLock: Semaphore.Semaphore;
  readonly events: PubSub.PubSub<SessionEvent>;
  readonly workers: FiberMap.FiberMap<number, void>;
  readonly transport: PrivateAuthTransportInterface;
  readonly protocolOptions: AuthProtocolOptions;
  readonly renewalsMetric: Metric.Counter<number>;
  readonly scopeChangeReasonFrom: (
    current: AuthState,
    expectedServerOrigin: string,
  ) => ScopeChangeReason;
  readonly sessionRequiredFrom: (state: AuthState) => SessionRequired;
  readonly revokeEpochUnderLock: (
    expectedEpoch: SessionEpoch,
    server: DiscoveredServer,
    reason: "expired" | "revoked" | "reader_refused",
    skipRenewalId?: number,
  ) => Effect.Effect<
    Option.Option<number>,
    AuthScopeChanged | AuthStorageError
  >;
}

const clearSameRenewal = (
  inflight: Option.Option<InflightRenewal>,
  id: number,
) =>
  Option.isSome(inflight) && inflight.value.id === id
    ? Option.none<InflightRenewal>()
    : inflight;

/** Creates the `renewalId`-keyed single-flight Convex JWT renewer scoped to the owning layer. */
export function makeTokenRenewer(deps: TokenRenewerDeps) {
  let sequence = 0;
  const atomic = <A, E>(effect: Effect.Effect<A, E>) =>
    Effect.uninterruptible(deps.commitLock.withPermits(1)(effect));

  const renew = Effect.fn("AuthSession.renewToken")(function* (
    id: number,
    epoch: SessionEpoch,
    server: DiscoveredServer,
    scope: AccountScope,
    deferred: Deferred.Deferred<AuthorizedCredential, AcquireTokenError>,
  ) {
    const exit = yield* Effect.exit(
      fetchConvexToken(
        deps.transport,
        server,
        scope.sessionHandle,
        { authUserId: scope.authUserId, sessionId: scope.sessionId },
        () => Clock.currentTimeMillis,
        deps.protocolOptions,
      ),
    );
    yield* atomic(
      Effect.gen(function* () {
        const current = yield* Ref.get(deps.stateRef);
        if (current.epoch !== epoch) {
          yield* Deferred.fail(
            deferred,
            new AuthScopeChanged({
              reason: deps.scopeChangeReasonFrom(
                current.auth,
                server.serverOrigin,
              ),
            }),
          );
          return;
        }
        const error = Exit.isFailure(exit)
          ? Cause.findErrorOption(exit.cause)
          : Option.none();
        if (
          Option.isSome(error) &&
          error.value._tag === "Auth.SessionRevoked"
        ) {
          const failure = error.value;
          const revoked = yield* Effect.exit(
            deps.revokeEpochUnderLock(epoch, server, error.value.reason, id),
          );
          yield* Exit.isFailure(revoked)
            ? Deferred.failCause(deferred, revoked.cause)
            : Deferred.fail(deferred, failure);
          return;
        }
        let auth = current.auth;
        if (Exit.isSuccess(exit) && current.auth._tag !== "Authenticated") {
          auth = { _tag: "Authenticated", server, scope };
        } else if (
          Option.isSome(error) &&
          error.value._tag === "Auth.Offline" &&
          (current.auth._tag !== "RenewalNeeded" ||
            current.auth.reason !== "network_unreachable")
        ) {
          auth = {
            _tag: "RenewalNeeded",
            server,
            scope,
            reason: "network_unreachable",
          };
        }
        yield* Ref.set(deps.stateRef, {
          ...current,
          auth,
          cachedJwt: Exit.isSuccess(exit)
            ? Option.some(exit.value)
            : current.cachedJwt,
          inflightRenewal: clearSameRenewal(current.inflightRenewal, id),
        });
        if (auth !== current.auth) {
          yield* PubSub.publish(deps.events, {
            _tag: "StateChanged",
            state: auth,
          });
        }
        if (Exit.isSuccess(exit)) {
          yield* PubSub.publish(deps.events, {
            _tag: "TokenRenewed",
            scope,
            expiresAtMs: exit.value.expiresAtMs,
          });
        }
        yield* Deferred.done(
          deferred,
          Exit.map(exit, (issued) => ({ scope, ...issued })),
        );
      }),
    );
  });

  return {
    // Decision, inflight registration, and FiberMap.run share one uninterruptible
    // critical section so no interruption or sign-out race can strand a Deferred.
    acquire: (
      expectedScope?: AccountScope,
    ): Effect.Effect<AuthorizedCredential, AcquireTokenError> =>
      Effect.uninterruptibleMask((restore) =>
        atomic(
          Effect.gen(function* () {
            const nowMs = yield* Clock.currentTimeMillis;
            const current = yield* Ref.get(deps.stateRef);
            if (
              current.auth._tag !== "Authenticated" &&
              current.auth._tag !== "RenewalNeeded"
            ) {
              if (expectedScope !== undefined) {
                return yield* new AuthScopeChanged({
                  reason: deps.scopeChangeReasonFrom(
                    current.auth,
                    expectedScope.serverOrigin,
                  ),
                });
              }
              return yield* deps.sessionRequiredFrom(current.auth);
            }
            const { scope, server } = current.auth;
            if (
              expectedScope !== undefined &&
              !sameAccountScope(scope, expectedScope)
            ) {
              return yield* new AuthScopeChanged({
                reason:
                  expectedScope.serverOrigin !== scope.serverOrigin
                    ? "server_switched"
                    : "epoch_stale",
              });
            }
            if (
              Option.isSome(current.cachedJwt) &&
              isConvexTokenFresh(current.cachedJwt.value.expiresAtMs, nowMs)
            ) {
              return {
                _tag: "Ready" as const,
                credential: { scope, ...current.cachedJwt.value },
              };
            }
            if (Option.isSome(current.inflightRenewal)) {
              return {
                _tag: "Pending" as const,
                deferred: current.inflightRenewal.value.deferred,
              };
            }
            sequence += 1;
            const id = sequence;
            const deferred = yield* Deferred.make<
              AuthorizedCredential,
              AcquireTokenError
            >();
            yield* Ref.set(deps.stateRef, {
              ...current,
              inflightRenewal: Option.some({ id, deferred }),
            });
            yield* Metric.update(deps.renewalsMetric, 1);
            yield* FiberMap.run(
              deps.workers,
              id,
              renew(id, current.epoch, server, scope, deferred).pipe(
                Effect.ensuring(
                  atomic(
                    Ref.update(deps.stateRef, (state) => ({
                      ...state,
                      inflightRenewal: clearSameRenewal(
                        state.inflightRenewal,
                        id,
                      ),
                    })).pipe(
                      Effect.andThen(
                        Deferred.fail(
                          deferred,
                          new AuthScopeChanged({ reason: "epoch_stale" }),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            );
            return { _tag: "Pending" as const, deferred };
          }),
        ).pipe(
          Effect.flatMap((decision) =>
            Match.value(decision).pipe(
              Match.tagsExhaustive({
                Ready: ({ credential }) => Effect.succeed(credential),
                Pending: ({ deferred }) => restore(Deferred.await(deferred)),
              }),
            ),
          ),
        ),
      ),
  };
}
