import {
  Cause,
  Clock,
  Context,
  Deferred,
  type Duration,
  Effect,
  Exit,
  FiberMap,
  Layer,
  Match,
  Metric,
  Option,
  PubSub,
  type Redacted,
  Ref,
  Stream,
} from "effect";
import type { DiscoveredServer } from "../discovery/MobileServerConfig";
import {
  AccountScope,
  type AcquireTokenError,
  AuthScopeChanged,
  type AuthState,
  type AuthorizedCredential,
  INITIAL_SESSION_EPOCH,
  isConvexTokenFresh,
  nextSessionEpoch,
  OfflineReaderSnapshot,
  type RestoreError,
  type RestoreOutcome,
  sameAccountScope,
  type SessionEpoch,
  type SessionEvent,
  SessionRequired,
  SessionRevoked,
  sessionHandleFor,
  type SignInError,
  type SignInInput,
  type SignInOutcome,
  type SignOutOutcome,
} from "./AuthModels";
import {
  type AuthProtocolOptions,
  fetchBetterAuthSession,
  fetchConvexToken,
  postEmailPasswordSignIn,
  postRedeemIosHandoff,
  postSignOut,
  postTwoFactorVerify,
  PrivateAuthTransport,
} from "./AuthTransport";

/** Optional configuration when constructing an `AuthSession` Layer. */
export interface AuthSessionOptions {
  readonly requestTimeout?: Duration.Input;
  readonly maxReadRetries?: number;
  readonly retryBaseDelay?: Duration.Input;
}

/** Contract for the direct iOS `AuthSession` Effect lifecycle service. */
export interface AuthSessionInterface {
  /** Current lifecycle state; never contains credentials or bearer tokens. */
  readonly currentState: Effect.Effect<AuthState>;
  /** Current server-qualified authenticated scope, or `SessionRequired`. */
  readonly currentScope: Effect.Effect<AccountScope, SessionRequired>;
  /** Bounded stream of lifecycle transitions and token renewals. */
  readonly changes: Stream.Stream<SessionEvent>;
  /** Restores an active session or falls back to local offline unlock when unreachable. */
  readonly restore: Effect.Effect<RestoreOutcome, RestoreError>;
  /** Signs in against the active server using an existing Better Auth flow. */
  readonly signIn: (
    input: SignInInput,
  ) => Effect.Effect<SignInOutcome, SignInError>;
  /**
   * Returns a usable redacted Convex JWT for the active session, deduplicating
   * concurrent renewals in a single flight. Passing `expectedScope` enforces
   * per-server reader and epoch fencing.
   */
  readonly acquireToken: (
    expectedScope?: AccountScope,
  ) => Effect.Effect<AuthorizedCredential, AcquireTokenError>;
  /**
   * Drops the cached JWT after a confirmed pre-work auth rejection without
   * changing the session epoch or replaying caller work. Stale scopes are ignored.
   */
  readonly invalidateToken: (scope: AccountScope) => Effect.Effect<void>;
  /** Fences active work, revokes remotely when reachable, and clears local credentials. */
  readonly signOut: Effect.Effect<SignOutOutcome>;
  /** Fences the current epoch, drops in-memory tokens, and switches to another discovered server. */
  readonly switchServer: (server: DiscoveredServer) => Effect.Effect<AuthState>;
}

/** Effect service tag for direct iOS authentication and session lifecycle. */
export class AuthSession extends Context.Service<
  AuthSession,
  AuthSessionInterface
>()("@lyrid/ios/AuthSession") {}

const EVENT_BUFFER_CAPACITY = 64;

const operationsMetric = Metric.counter("lyrid.auth.operations");
const renewalsMetric = Metric.counter("lyrid.auth.token_renewals");
const durationMetric = Metric.timer("lyrid.auth.duration", {
  boundaries: [1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000],
});

type AuthOperationName =
  | "restore"
  | "signIn"
  | "acquireToken"
  | "signOut"
  | "switchServer";

type ObservedAuthError = SignInError | RestoreError | AcquireTokenError;
type ScopeChangeReason = "signed_out" | "server_switched" | "epoch_stale";

interface CachedJwt {
  readonly token: Redacted.Redacted<string>;
  readonly expiresAtMs: number;
}

interface InflightRenewal {
  readonly epoch: SessionEpoch;
  readonly deferred: Deferred.Deferred<AuthorizedCredential, AcquireTokenError>;
}

// A single epoch-fenced slot + Deferred owns the active JWT rather than a fixed-TTL
// Effect Cache because TTL is dynamic per JWT `exp`, 401/403 must revoke the whole
// session state machine, and waiter interruption must keep peer renewal alive while
// signOut/switchServer cancels it immediately.
interface InternalState {
  readonly auth: AuthState;
  readonly epoch: SessionEpoch;
  readonly cachedJwt: Option.Option<CachedJwt>;
  readonly inflightRenewal: Option.Option<InflightRenewal>;
}

function classifyOutcome<A>(
  exit: Exit.Exit<A, ObservedAuthError>,
): "success" | "refused" | "cancelled" | "failure" | "defect" {
  return Exit.match(exit, {
    onSuccess: () => "success",
    onFailure: (cause) => {
      if (Cause.hasInterruptsOnly(cause)) return "cancelled";
      const error = Cause.findErrorOption(cause);
      if (Option.isNone(error)) return "defect";
      return Match.value(error.value).pipe(
        Match.tagsExhaustive({
          "Auth.SessionRequired": () => "refused" as const,
          "Auth.SessionRevoked": () => "refused" as const,
          "Auth.CredentialsRejected": () => "refused" as const,
          "Auth.ScopeChanged": () => "refused" as const,
          "Auth.Offline": () => "failure" as const,
          "Auth.ProtocolError": () => "failure" as const,
        }),
      );
    },
  });
}

function observe<A, E extends ObservedAuthError>(
  operation: AuthOperationName,
  effect: Effect.Effect<A, E>,
): Effect.Effect<A, E> {
  return Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const [elapsed, exit] = yield* Effect.timed(Effect.exit(restore(effect)));
      const outcome = classifyOutcome(exit);
      yield* Metric.update(
        Metric.withAttributes(operationsMetric, { operation, outcome }),
        1,
      );
      yield* Metric.update(
        Metric.withAttributes(durationMetric, { operation, outcome }),
        elapsed,
      );
      yield* Effect.annotateCurrentSpan("operation", operation);
      yield* Effect.annotateCurrentSpan("outcome", outcome);
      yield* Effect.logInfo("auth.operation.completed").pipe(
        Effect.annotateLogs({ operation, outcome }),
      );
      return yield* exit;
    }),
  );
}

function scopeChangeReasonFrom(
  current: AuthState,
  expectedServerOrigin: string,
): ScopeChangeReason {
  if (current.server.serverOrigin !== expectedServerOrigin) {
    return "server_switched";
  }
  if (current._tag === "SignedOut") {
    if (current.reason === "server_switched") return "server_switched";
    if (current.reason === "signed_out") return "signed_out";
  }
  return "epoch_stale";
}

function sessionRequiredFrom(state: AuthState): SessionRequired {
  return Match.value(state).pipe(
    Match.tagsExhaustive({
      SignedOut: () => new SessionRequired({ reason: "signed_out" }),
      Authenticating: ({ stage }) =>
        new SessionRequired({
          reason:
            stage === "awaiting_two_factor"
              ? "two_factor_required"
              : "authenticating",
        }),
      LocallyUnlockedOffline: () =>
        new SessionRequired({ reason: "offline_unlock_only" }),
      Authenticated: () => new SessionRequired({ reason: "signed_out" }),
      RenewalNeeded: () => new SessionRequired({ reason: "signed_out" }),
    }),
  );
}

/** Creates an `AuthSession` Layer backed by an injected `PrivateAuthTransport`. */
export function makeAuthSessionLayer(
  initialServer: DiscoveredServer,
  options: AuthSessionOptions = {},
): Layer.Layer<AuthSession, never, PrivateAuthTransport> {
  const protocolOptions: AuthProtocolOptions = {
    requestTimeout: options.requestTimeout ?? "10 seconds",
    maxReadRetries: options.maxReadRetries ?? 1,
    retryBaseDelay: options.retryBaseDelay ?? "200 millis",
  };

  return Layer.effect(
    AuthSession,
    Effect.gen(function* () {
      const transport = yield* PrivateAuthTransport;
      const events = yield* PubSub.sliding<SessionEvent>(EVENT_BUFFER_CAPACITY);
      yield* Effect.addFinalizer(() => PubSub.shutdown(events));

      const renewals = yield* FiberMap.make<SessionEpoch, void>();
      const stateRef = yield* Ref.make<InternalState>({
        auth: {
          _tag: "SignedOut",
          server: initialServer,
          epoch: INITIAL_SESSION_EPOCH,
          reason: "initial",
        },
        epoch: INITIAL_SESSION_EPOCH,
        cachedJwt: Option.none(),
        inflightRenewal: Option.none(),
      });

      const nowMs = () => Clock.currentTimeMillis;

      const cancelInflight = Effect.fnUntraced(function* (
        inflight: Option.Option<InflightRenewal>,
        reason: ScopeChangeReason,
      ) {
        if (Option.isSome(inflight)) {
          yield* Deferred.fail(
            inflight.value.deferred,
            new AuthScopeChanged({ reason }),
          );
          yield* FiberMap.remove(renewals, inflight.value.epoch);
        }
      });

      function modifyIfCurrentEpoch<A>(
        expectedEpoch: SessionEpoch,
        server: DiscoveredServer,
        update: (current: InternalState) => readonly [A, InternalState],
      ): Effect.Effect<A, AuthScopeChanged> {
        type Checked =
          | { readonly _tag: "Stale"; readonly reason: ScopeChangeReason }
          | { readonly _tag: "Applied"; readonly value: A };
        return Ref.modify(
          stateRef,
          (current): readonly [Checked, InternalState] => {
            if (current.epoch !== expectedEpoch) {
              return [
                {
                  _tag: "Stale",
                  reason: scopeChangeReasonFrom(
                    current.auth,
                    server.serverOrigin,
                  ),
                },
                current,
              ];
            }
            const [value, next] = update(current);
            return [{ _tag: "Applied", value }, next];
          },
        ).pipe(
          Effect.flatMap((result) =>
            result._tag === "Stale"
              ? Effect.fail(new AuthScopeChanged({ reason: result.reason }))
              : Effect.succeed(result.value),
          ),
        );
      }

      const failIfStale = Effect.fnUntraced(function* (
        expectedEpoch: SessionEpoch,
        expectedServer: DiscoveredServer,
      ) {
        const current = yield* Ref.get(stateRef);
        if (current.epoch !== expectedEpoch) {
          return yield* new AuthScopeChanged({
            reason: scopeChangeReasonFrom(
              current.auth,
              expectedServer.serverOrigin,
            ),
          });
        }
      });

      const transitionEpoch = Effect.fnUntraced(function* (
        expectedEpoch: SessionEpoch,
        server: DiscoveredServer,
        nextAuth: AuthState,
        clearJwt = true,
      ) {
        const applied = yield* Ref.modify(stateRef, (current) => {
          if (current.epoch !== expectedEpoch) {
            return [false, current] as const;
          }
          return [
            true,
            {
              ...current,
              auth: nextAuth,
              cachedJwt: clearJwt ? Option.none() : current.cachedJwt,
              inflightRenewal: clearJwt
                ? Option.none()
                : current.inflightRenewal,
            },
          ] as const;
        });
        if (applied) {
          yield* PubSub.publish(events, {
            _tag: "StateChanged",
            state: nextAuth,
          });
        }
      });

      const revokeCurrentEpoch = Effect.fnUntraced(function* (
        expectedEpoch: SessionEpoch,
        server: DiscoveredServer,
        reason: "expired" | "revoked" | "reader_refused",
        fromRenewalWorker = false,
      ) {
        const signedOutReason =
          reason === "reader_refused" ? "reader_refused" : "revoked";
        const result = yield* modifyIfCurrentEpoch(
          expectedEpoch,
          server,
          (current) => {
            const nextEpoch = nextSessionEpoch(current.epoch);
            const nextAuth: AuthState = {
              _tag: "SignedOut",
              server,
              epoch: nextEpoch,
              reason: signedOutReason,
            };
            return [
              { nextAuth, inflight: current.inflightRenewal },
              {
                auth: nextAuth,
                epoch: nextEpoch,
                cachedJwt: Option.none(),
                inflightRenewal: Option.none(),
              },
            ];
          },
        );

        const handle = sessionHandleFor(server);
        if (!fromRenewalWorker) {
          yield* cancelInflight(result.inflight, "epoch_stale");
        }
        yield* transport.clearCredentials(handle);
        yield* transport.clearOfflineReader(handle);
        yield* PubSub.publish(events, {
          _tag: "StateChanged",
          state: result.nextAuth,
        });
        return result.nextAuth;
      });

      const cleanupStaleSignInCookie = Effect.fnUntraced(function* (
        server: DiscoveredServer,
      ) {
        const current = yield* Ref.get(stateRef);
        if (
          current.auth._tag === "SignedOut" &&
          current.auth.reason === "signed_out" &&
          current.auth.server.serverOrigin === server.serverOrigin
        ) {
          yield* transport.clearCredentials(sessionHandleFor(server));
        }
      });

      const establishSessionForEpoch = Effect.fn(
        "AuthSession.establishSession",
      )(function* (attemptEpoch: SessionEpoch, server: DiscoveredServer) {
        const handle = sessionHandleFor(server);

        const sessionOption = yield* fetchBetterAuthSession(
          transport,
          server,
          handle,
          nowMs,
          protocolOptions,
        );
        yield* failIfStale(attemptEpoch, server);

        if (Option.isNone(sessionOption)) {
          return yield* new SessionRevoked({ reason: "expired" });
        }
        const verifiedSession = sessionOption.value;

        const issuedToken = yield* fetchConvexToken(
          transport,
          server,
          handle,
          {
            authUserId: verifiedSession.authUserId,
            sessionId: verifiedSession.sessionId,
          },
          nowMs,
          protocolOptions,
        );
        yield* failIfStale(attemptEpoch, server);

        const admitted = yield* transport.resolveReader(
          server,
          issuedToken.token,
        );
        yield* failIfStale(attemptEpoch, server);

        if (Option.isNone(admitted)) {
          return yield* new SessionRevoked({ reason: "reader_refused" });
        }

        const verifiedAtMs = yield* nowMs();
        const scope = AccountScope.make(
          {
            serverOrigin: server.serverOrigin,
            sessionHandle: handle,
            authUserId: verifiedSession.authUserId,
            readerId: admitted.value.readerId,
            sessionId: verifiedSession.sessionId,
            isOwner: admitted.value.isOwner,
            epoch: attemptEpoch,
          },
          { disableChecks: true },
        );

        const nextAuth: AuthState = { _tag: "Authenticated", server, scope };
        yield* modifyIfCurrentEpoch(attemptEpoch, server, () => [
          undefined,
          {
            auth: nextAuth,
            epoch: attemptEpoch,
            cachedJwt: Option.some({
              token: issuedToken.token,
              expiresAtMs: issuedToken.expiresAtMs,
            }),
            inflightRenewal: Option.none(),
          },
        ]);

        yield* transport.writeOfflineReader(
          handle,
          OfflineReaderSnapshot.make(
            {
              serverOrigin: server.serverOrigin,
              sessionHandle: handle,
              readerId: admitted.value.readerId,
              isOwner: admitted.value.isOwner,
              lastVerifiedAtMs: verifiedAtMs,
            },
            { disableChecks: true },
          ),
        );
        yield* PubSub.publish(events, {
          _tag: "StateChanged",
          state: nextAuth,
        });
        return scope;
      });

      const currentState = Effect.fn("AuthSession.currentState")(function* () {
        return (yield* Ref.get(stateRef)).auth;
      });

      const currentScope = Effect.fn("AuthSession.currentScope")(function* () {
        const { auth } = yield* Ref.get(stateRef);
        if (auth._tag === "Authenticated" || auth._tag === "RenewalNeeded") {
          return auth.scope;
        }
        return yield* sessionRequiredFrom(auth);
      });

      const beginAttempt = Effect.fnUntraced(function* (
        stage: "restoring" | "signing_in",
      ) {
        const start = yield* Ref.modify(stateRef, (current) => {
          const nextEpoch = nextSessionEpoch(current.epoch);
          const nextAuth: AuthState = {
            _tag: "Authenticating",
            server: current.auth.server,
            epoch: nextEpoch,
            stage,
          };
          return [
            {
              epoch: nextEpoch,
              server: current.auth.server,
              nextAuth,
              inflight: current.inflightRenewal,
            },
            {
              auth: nextAuth,
              epoch: nextEpoch,
              cachedJwt: Option.none(),
              inflightRenewal: Option.none(),
            },
          ] as const;
        });

        yield* cancelInflight(start.inflight, "epoch_stale");
        yield* PubSub.publish(events, {
          _tag: "StateChanged",
          state: start.nextAuth,
        });
        return start;
      });

      const restore = Effect.fn("AuthSession.restore")(function* () {
        return yield* observe(
          "restore",
          Effect.gen(function* () {
            const start = yield* beginAttempt("restoring");
            const handle = sessionHandleFor(start.server);

            return yield* establishSessionForEpoch(
              start.epoch,
              start.server,
            ).pipe(
              Effect.map((scope): RestoreOutcome => ({
                _tag: "Authenticated",
                scope,
              })),
              Effect.catch((failure) =>
                Match.value(failure).pipe(
                  Match.tagsExhaustive({
                    "Auth.ScopeChanged": (err) => Effect.fail(err),
                    "Auth.SessionRevoked": (err) =>
                      Effect.gen(function* () {
                        const hadOfflineReader = Option.isSome(
                          yield* transport.readOfflineReader(handle),
                        );
                        let signedOutReason:
                          | "initial"
                          | "revoked"
                          | "reader_refused" = "initial";
                        if (err.reason === "reader_refused") {
                          signedOutReason = "reader_refused";
                        } else if (hadOfflineReader) {
                          signedOutReason = "revoked";
                        }
                        const done = yield* modifyIfCurrentEpoch(
                          start.epoch,
                          start.server,
                          (current) => {
                            const nextEpoch = nextSessionEpoch(current.epoch);
                            const nextAuth: AuthState = {
                              _tag: "SignedOut",
                              server: start.server,
                              epoch: nextEpoch,
                              reason: signedOutReason,
                            };
                            return [
                              { nextAuth, nextEpoch },
                              {
                                auth: nextAuth,
                                epoch: nextEpoch,
                                cachedJwt: Option.none(),
                                inflightRenewal: Option.none(),
                              },
                            ];
                          },
                        );
                        yield* transport.clearCredentials(handle);
                        yield* transport.clearOfflineReader(handle);
                        yield* PubSub.publish(events, {
                          _tag: "StateChanged",
                          state: done.nextAuth,
                        });
                        return {
                          _tag: "SignedOut",
                          reason: signedOutReason,
                          epoch: done.nextEpoch,
                        } satisfies RestoreOutcome;
                      }),
                    "Auth.Offline": (err) =>
                      Effect.gen(function* () {
                        const cachedReader =
                          yield* transport.readOfflineReader(handle);
                        yield* failIfStale(start.epoch, start.server);
                        if (
                          Option.isSome(cachedReader) &&
                          cachedReader.value.serverOrigin ===
                            start.server.serverOrigin &&
                          cachedReader.value.sessionHandle === handle
                        ) {
                          const nextAuth: AuthState = {
                            _tag: "LocallyUnlockedOffline",
                            server: start.server,
                            reader: cachedReader.value,
                            epoch: start.epoch,
                          };
                          yield* modifyIfCurrentEpoch(
                            start.epoch,
                            start.server,
                            () => [
                              undefined,
                              {
                                auth: nextAuth,
                                epoch: start.epoch,
                                cachedJwt: Option.none(),
                                inflightRenewal: Option.none(),
                              },
                            ],
                          );
                          yield* PubSub.publish(events, {
                            _tag: "StateChanged",
                            state: nextAuth,
                          });
                          return {
                            _tag: "LocallyUnlockedOffline",
                            reader: cachedReader.value,
                            epoch: start.epoch,
                          } satisfies RestoreOutcome;
                        }

                        yield* transitionEpoch(start.epoch, start.server, {
                          _tag: "SignedOut",
                          server: start.server,
                          epoch: start.epoch,
                          reason: "initial",
                        });
                        return yield* err;
                      }),
                    "Auth.ProtocolError": (err) =>
                      transitionEpoch(start.epoch, start.server, {
                        _tag: "SignedOut",
                        server: start.server,
                        epoch: start.epoch,
                        reason: "initial",
                      }).pipe(Effect.andThen(Effect.fail(err))),
                  }),
                ),
              ),
            );
          }),
        );
      });

      const finishSignIn = Effect.fnUntraced(function* (
        attemptEpoch: SessionEpoch,
        server: DiscoveredServer,
      ) {
        yield* failIfStale(attemptEpoch, server).pipe(
          Effect.tapError(() => cleanupStaleSignInCookie(server)),
        );

        const scope = yield* establishSessionForEpoch(
          attemptEpoch,
          server,
        ).pipe(
          Effect.tapError((err) =>
            Match.value(err).pipe(
              Match.tagsExhaustive({
                "Auth.SessionRevoked": (revoked) =>
                  revokeCurrentEpoch(attemptEpoch, server, revoked.reason).pipe(
                    Effect.ignore,
                  ),
                "Auth.ScopeChanged": () => cleanupStaleSignInCookie(server),
                "Auth.Offline": () =>
                  transitionEpoch(attemptEpoch, server, {
                    _tag: "SignedOut",
                    server,
                    epoch: attemptEpoch,
                    reason: "initial",
                  }),
                "Auth.ProtocolError": () =>
                  transitionEpoch(attemptEpoch, server, {
                    _tag: "SignedOut",
                    server,
                    epoch: attemptEpoch,
                    reason: "initial",
                  }),
              }),
            ),
          ),
        );
        return { _tag: "Authenticated", scope } satisfies SignInOutcome;
      });

      const signIn = Effect.fn("AuthSession.signIn")(function* (
        input: SignInInput,
      ) {
        return yield* observe(
          "signIn",
          Effect.gen(function* () {
            if (
              input._tag === "TwoFactorTotp" ||
              input._tag === "TwoFactorBackupCode"
            ) {
              type BeginFactor =
                | {
                    readonly _tag: "Rejected";
                    readonly error: SessionRequired;
                  }
                | {
                    readonly _tag: "Started";
                    readonly epoch: SessionEpoch;
                    readonly server: DiscoveredServer;
                    readonly nextAuth: AuthState;
                  };
              const beginFactor = yield* Ref.modify(
                stateRef,
                (current): readonly [BeginFactor, InternalState] => {
                  if (
                    current.auth._tag !== "Authenticating" ||
                    current.auth.stage !== "awaiting_two_factor"
                  ) {
                    return [
                      {
                        _tag: "Rejected",
                        error: sessionRequiredFrom(current.auth),
                      },
                      current,
                    ];
                  }
                  const nextAuth: AuthState = {
                    _tag: "Authenticating",
                    server: current.auth.server,
                    epoch: current.epoch,
                    stage: "verifying_two_factor",
                  };
                  return [
                    {
                      _tag: "Started",
                      epoch: current.epoch,
                      server: current.auth.server,
                      nextAuth,
                    },
                    { ...current, auth: nextAuth },
                  ];
                },
              );

              if (beginFactor._tag === "Rejected") {
                return yield* beginFactor.error;
              }
              yield* PubSub.publish(events, {
                _tag: "StateChanged",
                state: beginFactor.nextAuth,
              });

              const restoreAwaiting = transitionEpoch(
                beginFactor.epoch,
                beginFactor.server,
                {
                  _tag: "Authenticating",
                  server: beginFactor.server,
                  epoch: beginFactor.epoch,
                  stage: "awaiting_two_factor",
                },
                false,
              );

              const verifyResult = yield* postTwoFactorVerify(
                transport,
                beginFactor.server,
                sessionHandleFor(beginFactor.server),
                input._tag === "TwoFactorTotp" ? "totp" : "backup_code",
                input.code,
                protocolOptions,
              ).pipe(Effect.tapError(() => restoreAwaiting));

              if (verifyResult._tag === "Rejected") {
                yield* verifyResult.disposition === "retryable_code"
                  ? restoreAwaiting
                  : transitionEpoch(beginFactor.epoch, beginFactor.server, {
                      _tag: "SignedOut",
                      server: beginFactor.server,
                      epoch: beginFactor.epoch,
                      reason: "initial",
                    });
                return yield* verifyResult.error;
              }

              return yield* finishSignIn(beginFactor.epoch, beginFactor.server);
            }

            const start = yield* beginAttempt("signing_in");
            const handle = sessionHandleFor(start.server);
            const resetOnSignInFailure = (err: {
              readonly _tag: string;
              readonly reason?: string;
            }) =>
              err._tag === "Auth.SessionRevoked"
                ? revokeCurrentEpoch(
                    start.epoch,
                    start.server,
                    "reader_refused",
                  ).pipe(Effect.ignore)
                : transitionEpoch(start.epoch, start.server, {
                    _tag: "SignedOut",
                    server: start.server,
                    epoch: start.epoch,
                    reason: "initial",
                  });

            if (input._tag === "EmailPassword") {
              const signInResult = yield* postEmailPasswordSignIn(
                transport,
                start.server,
                handle,
                input.email.trim(),
                input.password,
                protocolOptions,
              ).pipe(Effect.tapError(resetOnSignInFailure));

              yield* failIfStale(start.epoch, start.server).pipe(
                Effect.tapError(() => cleanupStaleSignInCookie(start.server)),
              );

              if (signInResult._tag === "TwoFactorRequired") {
                const nextAuth: AuthState = {
                  _tag: "Authenticating",
                  server: start.server,
                  epoch: start.epoch,
                  stage: "awaiting_two_factor",
                };
                yield* modifyIfCurrentEpoch(
                  start.epoch,
                  start.server,
                  (cur) => [undefined, { ...cur, auth: nextAuth }],
                ).pipe(
                  Effect.tapError(() => cleanupStaleSignInCookie(start.server)),
                );
                yield* PubSub.publish(events, {
                  _tag: "StateChanged",
                  state: nextAuth,
                });
                return {
                  _tag: "TwoFactorRequired",
                  epoch: start.epoch,
                } satisfies SignInOutcome;
              }

              return yield* finishSignIn(start.epoch, start.server);
            }

            yield* postRedeemIosHandoff(
              transport,
              start.server,
              handle,
              input.code,
              input.verifier,
              protocolOptions,
            ).pipe(Effect.tapError(resetOnSignInFailure));

            return yield* finishSignIn(start.epoch, start.server);
          }),
        );
      });

      const runRenewalWorker = Effect.fn("AuthSession.renewToken")(function* (
        epoch: SessionEpoch,
        server: DiscoveredServer,
        scope: AccountScope,
        deferred: Deferred.Deferred<AuthorizedCredential, AcquireTokenError>,
      ) {
        const settleStale = (stale: AuthScopeChanged) =>
          Deferred.fail(deferred, stale).pipe(Effect.asVoid);

        const exit = yield* Effect.exit(
          fetchConvexToken(
            transport,
            server,
            scope.sessionHandle,
            { authUserId: scope.authUserId, sessionId: scope.sessionId },
            nowMs,
            protocolOptions,
          ),
        ).pipe(
          Effect.onInterrupt(() =>
            settleStale(new AuthScopeChanged({ reason: "epoch_stale" })),
          ),
        );

        if (Exit.isSuccess(exit)) {
          const issued = exit.value;
          const nextAuth: AuthState = { _tag: "Authenticated", server, scope };
          yield* modifyIfCurrentEpoch(epoch, server, (current) => [
            current.auth._tag !== "Authenticated",
            {
              auth: nextAuth,
              epoch,
              cachedJwt: Option.some({
                token: issued.token,
                expiresAtMs: issued.expiresAtMs,
              }),
              inflightRenewal: Option.none(),
            },
          ]).pipe(
            Effect.matchEffect({
              onFailure: settleStale,
              onSuccess: (stateChanged) =>
                Effect.gen(function* () {
                  if (stateChanged) {
                    yield* PubSub.publish(events, {
                      _tag: "StateChanged",
                      state: nextAuth,
                    });
                  }
                  yield* PubSub.publish(events, {
                    _tag: "TokenRenewed",
                    scope,
                    expiresAtMs: issued.expiresAtMs,
                  });
                  yield* Deferred.succeed(deferred, {
                    scope,
                    token: issued.token,
                    expiresAtMs: issued.expiresAtMs,
                  });
                }),
            }),
          );
          return;
        }

        if (Cause.hasInterruptsOnly(exit.cause)) {
          yield* settleStale(new AuthScopeChanged({ reason: "epoch_stale" }));
          return;
        }

        const errorOpt = Cause.findErrorOption(exit.cause);
        if (Option.isNone(errorOpt)) {
          yield* Ref.update(stateRef, (current) =>
            current.epoch === epoch
              ? { ...current, inflightRenewal: Option.none() }
              : current,
          );
          yield* Deferred.failCause(deferred, exit.cause);
          return;
        }

        yield* Match.value(errorOpt.value).pipe(
          Match.tagsExhaustive({
            "Auth.SessionRevoked": (revoked) =>
              revokeCurrentEpoch(epoch, server, revoked.reason, true).pipe(
                Effect.matchEffect({
                  onFailure: settleStale,
                  onSuccess: () =>
                    Deferred.fail(deferred, revoked).pipe(Effect.asVoid),
                }),
              ),
            "Auth.Offline": (offline) => {
              const nextAuth: AuthState = {
                _tag: "RenewalNeeded",
                server,
                scope,
                reason: "network_unreachable",
              };
              return modifyIfCurrentEpoch(epoch, server, (current) => [
                current.auth._tag !== "RenewalNeeded" ||
                  current.auth.reason !== "network_unreachable",
                {
                  ...current,
                  auth: nextAuth,
                  inflightRenewal: Option.none(),
                },
              ]).pipe(
                Effect.matchEffect({
                  onFailure: settleStale,
                  onSuccess: (changed) =>
                    Effect.gen(function* () {
                      if (changed) {
                        yield* PubSub.publish(events, {
                          _tag: "StateChanged",
                          state: nextAuth,
                        });
                      }
                      yield* Deferred.fail(deferred, offline);
                    }),
                }),
              );
            },
            "Auth.ProtocolError": (protocolError) =>
              modifyIfCurrentEpoch(epoch, server, (current) => [
                undefined,
                { ...current, inflightRenewal: Option.none() },
              ]).pipe(
                Effect.matchEffect({
                  onFailure: settleStale,
                  onSuccess: () =>
                    Deferred.fail(deferred, protocolError).pipe(Effect.asVoid),
                }),
              ),
          }),
        );
      });

      const acquireToken = Effect.fn("AuthSession.acquireToken")(function* (
        expectedScope?: AccountScope,
      ) {
        return yield* observe(
          "acquireToken",
          Effect.gen(function* () {
            const currentNow = yield* nowMs();
            const candidate = yield* Deferred.make<
              AuthorizedCredential,
              AcquireTokenError
            >();

            type AcquireDecision =
              | { readonly _tag: "Fail"; readonly error: AcquireTokenError }
              | {
                  readonly _tag: "Hit";
                  readonly credential: AuthorizedCredential;
                }
              | {
                  readonly _tag: "Join";
                  readonly deferred: Deferred.Deferred<
                    AuthorizedCredential,
                    AcquireTokenError
                  >;
                }
              | {
                  readonly _tag: "Start";
                  readonly epoch: SessionEpoch;
                  readonly server: DiscoveredServer;
                  readonly scope: AccountScope;
                  readonly deferred: Deferred.Deferred<
                    AuthorizedCredential,
                    AcquireTokenError
                  >;
                };

            const decision = yield* Ref.modify(
              stateRef,
              (current): readonly [AcquireDecision, InternalState] => {
                if (
                  current.auth._tag !== "Authenticated" &&
                  current.auth._tag !== "RenewalNeeded"
                ) {
                  return [
                    {
                      _tag: "Fail",
                      error:
                        expectedScope !== undefined
                          ? new AuthScopeChanged({
                              reason: scopeChangeReasonFrom(
                                current.auth,
                                expectedScope.serverOrigin,
                              ),
                            })
                          : sessionRequiredFrom(current.auth),
                    },
                    current,
                  ];
                }

                const activeScope = current.auth.scope;
                if (
                  expectedScope !== undefined &&
                  !sameAccountScope(activeScope, expectedScope)
                ) {
                  return [
                    {
                      _tag: "Fail",
                      error: new AuthScopeChanged({
                        reason:
                          expectedScope.serverOrigin !==
                          activeScope.serverOrigin
                            ? "server_switched"
                            : "epoch_stale",
                      }),
                    },
                    current,
                  ];
                }

                if (
                  Option.isSome(current.cachedJwt) &&
                  isConvexTokenFresh(
                    current.cachedJwt.value.expiresAtMs,
                    currentNow,
                  )
                ) {
                  return [
                    {
                      _tag: "Hit",
                      credential: {
                        scope: activeScope,
                        token: current.cachedJwt.value.token,
                        expiresAtMs: current.cachedJwt.value.expiresAtMs,
                      },
                    },
                    current,
                  ];
                }

                if (
                  Option.isSome(current.inflightRenewal) &&
                  current.inflightRenewal.value.epoch === current.epoch
                ) {
                  return [
                    {
                      _tag: "Join",
                      deferred: current.inflightRenewal.value.deferred,
                    },
                    current,
                  ];
                }

                return [
                  {
                    _tag: "Start",
                    epoch: current.epoch,
                    server: current.auth.server,
                    scope: activeScope,
                    deferred: candidate,
                  },
                  {
                    ...current,
                    inflightRenewal: Option.some({
                      epoch: current.epoch,
                      deferred: candidate,
                    }),
                  },
                ];
              },
            );

            return yield* Match.value(decision).pipe(
              Match.tagsExhaustive({
                Fail: ({ error }) => Effect.fail(error),
                Hit: ({ credential }) => Effect.succeed(credential),
                Join: ({ deferred }) => Deferred.await(deferred),
                Start: ({ epoch, server, scope, deferred }) =>
                  Effect.uninterruptibleMask((restoreMask) =>
                    Metric.update(renewalsMetric, 1).pipe(
                      Effect.andThen(
                        FiberMap.run(
                          renewals,
                          epoch,
                          runRenewalWorker(epoch, server, scope, deferred),
                        ),
                      ),
                      Effect.andThen(restoreMask(Deferred.await(deferred))),
                    ),
                  ),
              }),
            );
          }),
        );
      });

      const invalidateToken = Effect.fn("AuthSession.invalidateToken")(
        function* (scope: AccountScope) {
          const nextAuth = yield* Ref.modify(stateRef, (current) => {
            if (
              (current.auth._tag !== "Authenticated" &&
                current.auth._tag !== "RenewalNeeded") ||
              !sameAccountScope(current.auth.scope, scope)
            ) {
              return [Option.none<AuthState>(), current] as const;
            }
            const updated: AuthState = {
              _tag: "RenewalNeeded",
              server: current.auth.server,
              scope: current.auth.scope,
              reason: "token_rejected",
            };
            return [
              Option.some(updated),
              { ...current, auth: updated, cachedJwt: Option.none() },
            ] as const;
          });
          if (Option.isSome(nextAuth)) {
            yield* PubSub.publish(events, {
              _tag: "StateChanged",
              state: nextAuth.value,
            });
          }
        },
      );

      const signOut = Effect.fn("AuthSession.signOut")(function* () {
        return yield* observe(
          "signOut",
          Effect.gen(function* () {
            const transition = yield* Ref.modify(stateRef, (current) => {
              const nextEpoch = nextSessionEpoch(current.epoch);
              const nextAuth: AuthState = {
                _tag: "SignedOut",
                server: current.auth.server,
                epoch: nextEpoch,
                reason: "signed_out",
              };
              return [
                {
                  server: current.auth.server,
                  nextEpoch,
                  nextAuth,
                  inflight: current.inflightRenewal,
                },
                {
                  auth: nextAuth,
                  epoch: nextEpoch,
                  cachedJwt: Option.none(),
                  inflightRenewal: Option.none(),
                },
              ] as const;
            });

            yield* cancelInflight(transition.inflight, "signed_out");
            yield* PubSub.publish(events, {
              _tag: "StateChanged",
              state: transition.nextAuth,
            });

            const handle = sessionHandleFor(transition.server);
            const remoteRevocation = yield* postSignOut(
              transport,
              transition.server,
              handle,
              protocolOptions,
            ).pipe(
              Effect.as<SignOutOutcome["remoteRevocation"]>("confirmed"),
              Effect.catch((error) =>
                Match.value(error).pipe(
                  Match.tagsExhaustive({
                    "Auth.Offline": () =>
                      Effect.succeed<SignOutOutcome["remoteRevocation"]>(
                        "offline_local_cleared",
                      ),
                    "Auth.ProtocolError": () =>
                      Effect.succeed<SignOutOutcome["remoteRevocation"]>(
                        "failed_local_cleared",
                      ),
                  }),
                ),
              ),
              Effect.ensuring(
                transport
                  .clearCredentials(handle)
                  .pipe(Effect.andThen(transport.clearOfflineReader(handle))),
              ),
            );

            return {
              _tag: "SignedOut",
              remoteRevocation,
              epoch: transition.nextEpoch,
            } satisfies SignOutOutcome;
          }),
        );
      });

      const switchServer = Effect.fn("AuthSession.switchServer")(function* (
        nextServer: DiscoveredServer,
      ) {
        return yield* observe(
          "switchServer",
          Effect.gen(function* () {
            const transition = yield* Ref.modify(stateRef, (current) => {
              const nextEpoch = nextSessionEpoch(current.epoch);
              const nextAuth: AuthState = {
                _tag: "SignedOut",
                server: nextServer,
                epoch: nextEpoch,
                reason: "server_switched",
              };
              return [
                { nextAuth, inflight: current.inflightRenewal },
                {
                  auth: nextAuth,
                  epoch: nextEpoch,
                  cachedJwt: Option.none(),
                  inflightRenewal: Option.none(),
                },
              ] as const;
            });

            yield* cancelInflight(transition.inflight, "server_switched");
            yield* PubSub.publish(events, {
              _tag: "StateChanged",
              state: transition.nextAuth,
            });
            return transition.nextAuth;
          }),
        );
      });

      return AuthSession.of({
        currentState: currentState(),
        currentScope: currentScope(),
        changes: Stream.fromPubSub(events),
        restore: restore(),
        signIn,
        acquireToken,
        invalidateToken,
        signOut: signOut(),
        switchServer,
      });
    }),
  );
}
