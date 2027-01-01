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
  Redacted,
  Ref,
  Schema,
  Semaphore,
  Stream,
} from "effect";
import type { DiscoveredServer } from "../discovery/MobileServerConfig";
import type { ServerOrigin } from "../discovery/ServerOrigin";
import {
  AccountScope,
  type AcquireTokenError,
  AuthCredentialsRejected,
  AuthOffline,
  AuthScopeChanged,
  type AuthState,
  type AuthorizedCredential,
  INITIAL_SESSION_EPOCH,
  nextSessionEpoch,
  type OfflineHint,
  OfflineReaderSnapshot,
  type OfflineUnlockError,
  type OfflineUnlockOutcome,
  OfflineUnlockRejected,
  type RestoreError,
  type RestoreOutcome,
  sameAccountScope,
  type SessionEpoch,
  type SessionEvent,
  type SessionHandle,
  SessionRequired,
  SessionRevoked,
  sessionHandleFor,
  type SignedOutReason,
  type SignInError,
  type SignInInput,
  type SignInOutcome,
  type SignOutError,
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
  type PrivateAuthTransportInterface,
} from "./AuthTransport";
import {
  type AuthInternalState,
  makeTokenRenewer,
  type ScopeChangeReason,
} from "./TokenRenewer";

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
  /** Restores an active session, leaving offline downloads locked when unreachable. */
  readonly restore: Effect.Effect<RestoreOutcome, RestoreError>;
  readonly unlockOffline: Effect.Effect<
    OfflineUnlockOutcome,
    OfflineUnlockError
  >;
  /** Signs in against the active server using an existing Better Auth flow. */
  readonly signIn: (
    input: SignInInput,
  ) => Effect.Effect<SignInOutcome, SignInError>;
  /**
   * Explicitly abandons an idle `awaiting_two_factor` challenge matching
   * `expected`, clearing local challenge credentials without remote sign-out
   * or removing saved offline snapshots.
   */
  readonly cancelTwoFactor: (expected: {
    readonly serverOrigin: ServerOrigin;
    readonly epoch: SessionEpoch;
  }) => Effect.Effect<boolean, SignOutError>;
  /**
   * Returns a usable redacted Convex JWT for the active session, deduplicating
   * concurrent renewals in a single flight. Passing `expectedScope` enforces
   * per-server reader and epoch fencing.
   */
  readonly acquireToken: (
    expectedScope?: AccountScope,
  ) => Effect.Effect<AuthorizedCredential, AcquireTokenError>;
  /** Drops cached JWT only when it still matches `rejectedToken` for `scope`. */
  readonly invalidateToken: (
    scope: AccountScope,
    rejectedToken: Redacted.Redacted<string>,
  ) => Effect.Effect<void>;
  /** Fences active work, revokes remotely when reachable, and clears local credentials. */
  readonly signOut: Effect.Effect<SignOutOutcome, SignOutError>;
  /** Fences the current epoch, drops in-memory tokens, and switches to another discovered server. */
  readonly switchServer: (server: DiscoveredServer) => Effect.Effect<AuthState>;
}

/** Effect service tag for direct iOS authentication and session lifecycle. */
export class AuthSession extends Context.Service<
  AuthSession,
  AuthSessionInterface
>()("@lyrid/ios/AuthSession") {}

export class DeviceOwnerAuthentication extends Context.Service<
  DeviceOwnerAuthentication,
  {
    readonly evaluatePolicy: (request: {
      readonly policy: "deviceOwnerAuthentication";
      readonly localizedReason: string;
    }) => Effect.Effect<boolean, OfflineUnlockRejected>;
  }
>()("@lyrid/ios/DeviceOwnerAuthentication") {}

const sameOfflineReader = Schema.toEquivalence(OfflineReaderSnapshot);

const EVENT_BUFFER_CAPACITY = 64;
const operationsMetric = Metric.counter("lyrid.auth.operations");
const renewalsMetric = Metric.counter("lyrid.auth.token_renewals");
const durationMetric = Metric.timer("lyrid.auth.duration", {
  boundaries: [1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000],
});

type AuthOperationName =
  | "restore"
  | "unlockOffline"
  | "signIn"
  | "cancelTwoFactor"
  | "acquireToken"
  | "signOut"
  | "switchServer";

type ObservedAuthError =
  | SignInError
  | RestoreError
  | AcquireTokenError
  | OfflineUnlockError
  | SignOutError;

interface SignInFallback {
  readonly reason: "initial" | "expired" | "revoked" | "reader_refused";
  readonly offlineHint?: OfflineHint;
}

interface SessionRuntime {
  readonly transport: PrivateAuthTransportInterface;
  readonly deviceOwnerAuthentication: Option.Option<
    DeviceOwnerAuthentication["Service"]
  >;
  readonly protocolOptions: AuthProtocolOptions;
  readonly events: PubSub.PubSub<SessionEvent>;
  readonly commitLock: Semaphore.Semaphore;
  readonly containers: Map<SessionHandle, Semaphore.Semaphore>;
  readonly pendingSignOuts: Map<SessionHandle, Deferred.Deferred<void>>;
  readonly stateRef: Ref.Ref<AuthInternalState>;
  readonly workers: FiberMap.FiberMap<number, void>;
  invalidateRestore: Effect.Effect<void>;
  unlockingOffline: boolean;
  reconnectSeq: number;
  activeReconnectId: number;
  twoFactorFallback:
    | { readonly epoch: SessionEpoch; readonly fallback: SignInFallback }
    | undefined;
}

const cancelRenewal = (rt: SessionRuntime, id: Option.Option<number>) =>
  Option.isSome(id) ? FiberMap.remove(rt.workers, id.value) : Effect.void;

const signedOut = (
  server: DiscoveredServer,
  epoch: SessionEpoch,
  reason: SignedOutReason,
  details?: {
    readonly offlineHint?: OfflineHint;
    readonly offlineUnreachable?: boolean;
  },
): Extract<AuthState, { readonly _tag: "SignedOut" }> => ({
  _tag: "SignedOut",
  server,
  epoch,
  reason,
  ...(details?.offlineHint !== undefined
    ? { offlineHint: details.offlineHint }
    : {}),
  ...(details?.offlineUnreachable !== undefined
    ? { offlineUnreachable: details.offlineUnreachable }
    : {}),
});

const matchesServerSnapshot = (
  snapshot: OfflineReaderSnapshot,
  server: DiscoveredServer,
  handle: SessionHandle,
) =>
  snapshot.serverOrigin === server.serverOrigin &&
  snapshot.sessionHandle === handle;

const atomic = <A, E>(rt: SessionRuntime, eff: Effect.Effect<A, E>) =>
  Effect.uninterruptible(rt.commitLock.withPermits(1)(eff));

const clearHandle = Effect.fnUntraced(function* (
  rt: SessionRuntime,
  handle: SessionHandle,
) {
  const credentials = yield* Effect.exit(rt.transport.clearCredentials(handle));
  const offline = yield* Effect.exit(rt.transport.clearOfflineReader(handle));
  yield* credentials;
  yield* offline;
});

function classifyOutcome<A>(
  exit: Exit.Exit<A, ObservedAuthError>,
): "success" | "refused" | "cancelled" | "failure" | "defect" {
  return Exit.match(exit, {
    onSuccess: () => "success",
    onFailure: (cause) => {
      if (Cause.hasInterruptsOnly(cause)) return "cancelled";
      const err = Cause.findErrorOption(cause);
      if (Option.isNone(err)) return "defect";
      return Match.value(err.value).pipe(
        Match.tagsExhaustive({
          "Auth.SessionRequired": () => "refused" as const,
          "Auth.SessionRevoked": () => "refused" as const,
          "Auth.CredentialsRejected": () => "refused" as const,
          "Auth.ScopeChanged": () => "refused" as const,
          "Auth.Offline": () => "failure" as const,
          "Auth.ProtocolError": () => "failure" as const,
          "Auth.StorageError": () => "failure" as const,
          "Auth.OfflineUnlockRejected": () => "refused" as const,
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
  ).pipe(Effect.withSpan(`AuthSession.${operation}`));
}

function scopeChangeReasonFrom(
  current: AuthState,
  expectedOrigin: string,
): ScopeChangeReason {
  if (current.server.serverOrigin !== expectedOrigin) return "server_switched";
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

const commitStateUnderLock = Effect.fnUntraced(function* (
  rt: SessionRuntime,
  next: AuthInternalState,
) {
  yield* Ref.set(rt.stateRef, next);
  yield* PubSub.publish(rt.events, { _tag: "StateChanged", state: next.auth });
});

/**
 * Advances epoch under commitLock, fails active renewal Deferreds,
 * publishes StateChanged, leaving container cleanup to the owning operation.
 * Caller must pass returned `cancelRenewalId` to `cancelRenewal` outside commitLock.
 */
const advanceEpochUnderLock = Effect.fnUntraced(function* (
  rt: SessionRuntime,
  makeAuth: (cur: AuthInternalState, nextEpoch: SessionEpoch) => AuthState,
  cancelReason: ScopeChangeReason,
  skipRenewalId?: number,
) {
  const cur = yield* Ref.get(rt.stateRef);
  const nextEpoch = nextSessionEpoch(cur.epoch);
  let cancelRenewalId = Option.none<number>();

  if (
    Option.isSome(cur.inflightRenewal) &&
    cur.inflightRenewal.value.id !== skipRenewalId
  ) {
    yield* Deferred.fail(
      cur.inflightRenewal.value.deferred,
      new AuthScopeChanged({ reason: cancelReason }),
    );
    cancelRenewalId = Option.some(cur.inflightRenewal.value.id);
  }
  const nextAuth = makeAuth(cur, nextEpoch);
  rt.activeReconnectId = 0;
  rt.twoFactorFallback = undefined;
  if (nextAuth._tag !== "Authenticating" || nextAuth.stage !== "restoring") {
    yield* rt.invalidateRestore;
  }
  yield* commitStateUnderLock(rt, {
    auth: nextAuth,
    epoch: nextEpoch,
    cachedJwt: Option.none(),
    inflightRenewal: Option.none(),
  });
  return { nextEpoch, nextAuth, cancelRenewalId };
});

const containerFor = (rt: SessionRuntime, server: DiscoveredServer) => {
  const handle = sessionHandleFor(server);
  const existing = rt.containers.get(handle);
  if (existing !== undefined) return existing;
  const lock = Semaphore.makeUnsafe(1);
  rt.containers.set(handle, lock);
  return lock;
};

const withContainer = <A, E>(
  rt: SessionRuntime,
  epoch: SessionEpoch,
  server: DiscoveredServer,
  effect: Effect.Effect<A, E>,
  reconnect?: ActiveReconnect,
) =>
  Effect.gen(function* () {
    const handle = sessionHandleFor(server);
    while (true) {
      const pending = rt.pendingSignOuts.get(handle);
      if (pending !== undefined) {
        yield* Deferred.await(pending);
        continue;
      }
      const result = yield* containerFor(rt, server).withPermits(1)(
        Effect.gen(function* () {
          if (rt.pendingSignOuts.has(handle)) return Option.none<A>();
          yield* failIfStale(rt, epoch, server, reconnect);
          return Option.some(yield* effect);
        }),
      );
      if (Option.isSome(result)) return result.value;
    }
  });

const revokeEpochUnderLock = Effect.fnUntraced(function* (
  rt: SessionRuntime,
  expectedEpoch: SessionEpoch,
  server: DiscoveredServer,
  reason: "expired" | "revoked" | "reader_refused",
  options?: {
    readonly skipRenewalId?: number;
    readonly treatAbsentAsExpired?: boolean;
    readonly reconnect?: ActiveReconnect;
  },
) {
  const cur = yield* Ref.get(rt.stateRef);
  if (isStale(rt, cur, expectedEpoch, options?.reconnect)) {
    return yield* new AuthScopeChanged({
      reason: scopeChangeReasonFrom(cur.auth, server.serverOrigin),
    });
  }
  const handle = sessionHandleFor(server);
  const isPassiveExpiry = reason === "expired";
  const hasSnapshot = isPassiveExpiry
    ? yield* rt.transport.readOfflineReader(handle).pipe(
        Effect.map(
          (cached) =>
            Option.isSome(cached) &&
            matchesServerSnapshot(cached.value, server, handle),
        ),
        Effect.orElseSucceed(() => false),
      )
    : false;
  const nextReason = Match.value(reason).pipe(
    Match.when("expired", () =>
      hasSnapshot || options?.treatAbsentAsExpired === true
        ? ("expired" as const)
        : ("initial" as const),
    ),
    Match.when("revoked", () => "revoked" as const),
    Match.when("reader_refused", () => "reader_refused" as const),
    Match.exhaustive,
  );
  const offlineHint: OfflineHint = hasSnapshot ? "locked" : "absent";
  const { nextEpoch, cancelRenewalId } = yield* advanceEpochUnderLock(
    rt,
    (_c, ep) =>
      signedOut(server, ep, nextReason, {
        offlineHint,
        offlineUnreachable: false,
      }),
    "epoch_stale",
    options?.skipRenewalId,
  );
  if (isPassiveExpiry) {
    yield* rt.transport.clearCredentials(handle);
  } else {
    yield* clearHandle(rt, handle);
  }
  return { nextEpoch, nextReason, offlineHint, cancelRenewalId };
});

const revokeEpoch = (
  rt: SessionRuntime,
  expectedEpoch: SessionEpoch,
  server: DiscoveredServer,
  reason: "expired" | "revoked" | "reader_refused",
) =>
  atomic(rt, revokeEpochUnderLock(rt, expectedEpoch, server, reason)).pipe(
    Effect.flatMap(({ cancelRenewalId }) => cancelRenewal(rt, cancelRenewalId)),
    Effect.catchTag("Auth.ScopeChanged", () => Effect.void),
  );

interface ActiveReconnect {
  readonly id: number;
  readonly reader: OfflineReaderSnapshot;
  readonly sessionExpired: boolean;
}

const isStale = (
  rt: SessionRuntime,
  cur: AuthInternalState,
  expectedEpoch: SessionEpoch,
  reconnect?: ActiveReconnect,
) =>
  cur.epoch !== expectedEpoch ||
  (reconnect !== undefined &&
    (cur.auth._tag !== "LocallyUnlockedOffline" ||
      rt.activeReconnectId !== reconnect.id));

const failIfStale = Effect.fnUntraced(function* (
  rt: SessionRuntime,
  expectedEpoch: SessionEpoch,
  server: DiscoveredServer,
  reconnect?: ActiveReconnect,
) {
  const cur = yield* Ref.get(rt.stateRef);
  if (isStale(rt, cur, expectedEpoch, reconnect)) {
    return yield* new AuthScopeChanged({
      reason: scopeChangeReasonFrom(cur.auth, server.serverOrigin),
    });
  }
});

const setAuthIfEpoch = Effect.fnUntraced(function* (
  rt: SessionRuntime,
  expectedEpoch: SessionEpoch,
  nextAuth: AuthState,
  clearCookieHandle?: SessionHandle,
) {
  yield* atomic(
    rt,
    Effect.gen(function* () {
      const cur = yield* Ref.get(rt.stateRef);
      if (cur.epoch !== expectedEpoch) return;
      if (nextAuth._tag !== "Authenticating") {
        rt.twoFactorFallback = undefined;
      }
      yield* commitStateUnderLock(rt, {
        ...cur,
        auth: nextAuth,
        cachedJwt: Option.none(),
        inflightRenewal: Option.none(),
      });
      if (clearCookieHandle !== undefined) {
        yield* rt.transport.clearCredentials(clearCookieHandle);
      }
    }),
  );
});

const cleanupStaleSignInCookie = Effect.fnUntraced(function* (
  rt: SessionRuntime,
  server: DiscoveredServer,
) {
  yield* rt.transport.clearCredentials(sessionHandleFor(server));
});

const signedOutFromFallback = (
  server: DiscoveredServer,
  epoch: SessionEpoch,
  fallback?: SignInFallback,
) =>
  signedOut(
    server,
    epoch,
    fallback?.reason ?? "initial",
    fallback?.offlineHint !== undefined
      ? { offlineHint: fallback.offlineHint }
      : undefined,
  );

const abandonSignIn = Effect.fnUntraced(function* (
  rt: SessionRuntime,
  epoch: SessionEpoch,
  server: DiscoveredServer,
  fallback?: SignInFallback,
) {
  const cleared = yield* Effect.exit(
    rt.transport.clearCredentials(sessionHandleFor(server)),
  );
  yield* setAuthIfEpoch(
    rt,
    epoch,
    signedOutFromFallback(server, epoch, fallback),
  );
  yield* cleared;
});

const establishSession = Effect.fn("AuthSession.establishSession")(function* (
  rt: SessionRuntime,
  attemptEpoch: SessionEpoch,
  server: DiscoveredServer,
  reconnect?: ActiveReconnect,
) {
  const handle = sessionHandleFor(server);
  const nowMs = () => Clock.currentTimeMillis;

  const sessionOpt = yield* fetchBetterAuthSession(
    rt.transport,
    server,
    handle,
    nowMs,
    rt.protocolOptions,
  );
  yield* failIfStale(rt, attemptEpoch, server, reconnect);
  if (Option.isNone(sessionOpt)) {
    return yield* new SessionRevoked({ reason: "expired" });
  }
  const session = sessionOpt.value;

  const issued = yield* fetchConvexToken(
    rt.transport,
    server,
    handle,
    { authUserId: session.authUserId, sessionId: session.sessionId },
    nowMs,
    rt.protocolOptions,
  );
  yield* failIfStale(rt, attemptEpoch, server, reconnect);

  const resolved = yield* rt.transport
    .resolveReader(server, issued.token)
    .pipe(Effect.timeoutOption(rt.protocolOptions.requestTimeout));
  if (Option.isNone(resolved)) {
    return yield* new AuthOffline({ reason: "timeout" });
  }
  const admitted = resolved.value;
  yield* failIfStale(rt, attemptEpoch, server, reconnect);
  if (Option.isNone(admitted)) {
    return yield* new SessionRevoked({ reason: "reader_refused" });
  }

  const verifiedAtMs = yield* nowMs();
  const ownerChanged =
    reconnect !== undefined &&
    (admitted.value.readerId !== reconnect.reader.readerId ||
      admitted.value.isOwner !== reconnect.reader.isOwner);
  const snapshot = OfflineReaderSnapshot.make(
    {
      serverOrigin: server.serverOrigin,
      sessionHandle: handle,
      readerId: admitted.value.readerId,
      isOwner: admitted.value.isOwner,
      lastVerifiedAtMs: verifiedAtMs,
    },
    { disableChecks: true },
  );

  return yield* atomic(
    rt,
    Effect.gen(function* () {
      const cur = yield* Ref.get(rt.stateRef);
      if (isStale(rt, cur, attemptEpoch, reconnect)) {
        return yield* new AuthScopeChanged({
          reason: scopeChangeReasonFrom(cur.auth, server.serverOrigin),
        });
      }
      yield* rt.transport.writeOfflineReader(handle, snapshot).pipe(
        Effect.tapError(() =>
          Effect.gen(function* () {
            const mustFailClosed =
              reconnect !== undefined
                ? ownerChanged
                : yield* rt.transport.readOfflineReader(handle).pipe(
                    Effect.map(
                      (existing) =>
                        Option.isSome(existing) &&
                        (existing.value.readerId !== admitted.value.readerId ||
                          existing.value.isOwner !== admitted.value.isOwner),
                    ),
                    Effect.orElseSucceed(() => true),
                  );
            if (!mustFailClosed) return;
            yield* advanceEpochUnderLock(
              rt,
              (_c, ep) =>
                signedOut(server, ep, "revoked", {
                  offlineHint: "absent",
                  offlineUnreachable: false,
                }),
              "epoch_stale",
            );
            yield* Effect.exit(clearHandle(rt, handle));
          }),
        ),
      );
      const targetEpoch = ownerChanged
        ? nextSessionEpoch(cur.epoch)
        : attemptEpoch;
      const scope = AccountScope.make(
        {
          serverOrigin: server.serverOrigin,
          sessionHandle: handle,
          authUserId: session.authUserId,
          readerId: admitted.value.readerId,
          sessionId: session.sessionId,
          isOwner: admitted.value.isOwner,
          epoch: targetEpoch,
        },
        { disableChecks: true },
      );
      rt.activeReconnectId = 0;
      rt.twoFactorFallback = undefined;
      if (ownerChanged) {
        yield* rt.invalidateRestore;
      }
      yield* commitStateUnderLock(rt, {
        auth: { _tag: "Authenticated", server, scope },
        epoch: targetEpoch,
        cachedJwt: Option.some(issued),
        inflightRenewal: Option.none(),
      });
      return scope;
    }),
  );
});

const restoreFromOfflineUnderLock = Effect.fnUntraced(function* (
  rt: SessionRuntime,
  epoch: SessionEpoch,
  server: DiscoveredServer,
  fallbackReason: "initial" | "expired",
  err: AuthOffline,
) {
  const cur = yield* Ref.get(rt.stateRef);
  if (cur.epoch !== epoch) {
    return yield* new AuthScopeChanged({
      reason: scopeChangeReasonFrom(cur.auth, server.serverOrigin),
    });
  }
  const handle = sessionHandleFor(server);
  const cached = yield* rt.transport.readOfflineReader(handle).pipe(
    Effect.tapError((storageErr) =>
      commitStateUnderLock(rt, {
        auth: signedOut(server, epoch, fallbackReason, {
          ...(storageErr.reason === "corrupt" ? { offlineHint: "absent" } : {}),
          offlineUnreachable: true,
        }),
        epoch,
        cachedJwt: Option.none(),
        inflightRenewal: Option.none(),
      }),
    ),
  );
  const hasSnapshot =
    Option.isSome(cached) &&
    matchesServerSnapshot(cached.value, server, handle);
  const offlineHint: OfflineHint = hasSnapshot ? "locked" : "absent";
  yield* commitStateUnderLock(rt, {
    auth: signedOut(server, epoch, fallbackReason, {
      offlineHint,
      offlineUnreachable: true,
    }),
    epoch,
    cachedJwt: Option.none(),
    inflightRenewal: Option.none(),
  });
  if (hasSnapshot) {
    return {
      _tag: "SignedOut",
      reason: fallbackReason,
      epoch,
      offlineHint: "locked",
      offlineUnreachable: true,
    } satisfies RestoreOutcome;
  }
  return yield* err;
});

const finishReconnectFailure = Effect.fnUntraced(function* (
  rt: SessionRuntime,
  epoch: SessionEpoch,
  reconnect: ActiveReconnect,
) {
  yield* atomic(
    rt,
    Effect.gen(function* () {
      const cur = yield* Ref.get(rt.stateRef);
      if (
        isStale(rt, cur, epoch, reconnect) ||
        cur.auth._tag !== "LocallyUnlockedOffline"
      ) {
        return;
      }
      rt.activeReconnectId = 0;
      yield* commitStateUnderLock(rt, {
        ...cur,
        auth: { ...cur.auth, reconnecting: false },
      });
    }),
  );
});

const settleUnlockedReconnectUnderLock = Effect.fnUntraced(function* (
  rt: SessionRuntime,
  epoch: SessionEpoch,
  server: DiscoveredServer,
  reconnect: ActiveReconnect,
  outcome:
    | { readonly _tag: "Offline"; readonly error: AuthOffline }
    | { readonly _tag: "Expired" },
) {
  const cur = yield* Ref.get(rt.stateRef);
  if (isStale(rt, cur, epoch, reconnect)) {
    return yield* new AuthScopeChanged({
      reason: scopeChangeReasonFrom(cur.auth, server.serverOrigin),
    });
  }
  const handle = sessionHandleFor(server);
  const expired = outcome._tag === "Expired";
  const cached = expired
    ? yield* rt.transport
        .readOfflineReader(handle)
        .pipe(Effect.orElseSucceed(() => Option.none<OfflineReaderSnapshot>()))
    : yield* rt.transport.readOfflineReader(handle);
  rt.activeReconnectId = 0;
  const sessionExpired = expired || reconnect.sessionExpired;
  if (
    Option.isSome(cached) &&
    sameOfflineReader(cached.value, reconnect.reader)
  ) {
    yield* commitStateUnderLock(rt, {
      ...cur,
      auth: {
        _tag: "LocallyUnlockedOffline",
        server,
        reader: reconnect.reader,
        epoch,
        reconnecting: false,
        sessionExpired,
      },
      cachedJwt: Option.none(),
      inflightRenewal: Option.none(),
    });
    if (expired) {
      yield* rt.transport.clearCredentials(handle);
    }
    return {
      _tag: "LocallyUnlockedOffline",
      reader: reconnect.reader,
      epoch,
      sessionExpired,
    } satisfies RestoreOutcome;
  }
  const hasReplacement =
    Option.isSome(cached) &&
    matchesServerSnapshot(cached.value, server, handle);
  const offlineHint: OfflineHint = hasReplacement ? "locked" : "absent";
  const nextReason = sessionExpired ? "expired" : "initial";
  const offlineUnreachable = !expired;
  const { nextEpoch } = yield* advanceEpochUnderLock(
    rt,
    (_c, ep) =>
      signedOut(server, ep, nextReason, { offlineHint, offlineUnreachable }),
    "epoch_stale",
  );
  if (expired) {
    yield* rt.transport.clearCredentials(handle);
    return {
      _tag: "SignedOut",
      reason: "expired",
      epoch: nextEpoch,
      offlineHint,
      offlineUnreachable: false,
    } satisfies RestoreOutcome;
  }
  if (hasReplacement) {
    return {
      _tag: "SignedOut",
      reason: nextReason,
      epoch: nextEpoch,
      offlineHint: "locked",
      offlineUnreachable: true,
    } satisfies RestoreOutcome;
  }
  return yield* outcome.error;
});

const runUnlockOffline = Effect.fnUntraced(function* (rt: SessionRuntime) {
  return yield* Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const authenticator = rt.deviceOwnerAuthentication;
      if (Option.isNone(authenticator)) {
        return yield* new OfflineUnlockRejected({ reason: "unavailable" });
      }
      const attempt = yield* atomic(
        rt,
        Effect.gen(function* () {
          const cur = yield* Ref.get(rt.stateRef);
          if (
            cur.auth._tag !== "SignedOut" ||
            (cur.auth.reason !== "initial" && cur.auth.reason !== "expired")
          ) {
            return yield* sessionRequiredFrom(cur.auth);
          }
          if (rt.unlockingOffline) {
            return yield* new OfflineUnlockRejected({ reason: "in_progress" });
          }
          const server = cur.auth.server;
          const handle = sessionHandleFor(server);
          const reader = yield* rt.transport.readOfflineReader(handle);
          if (
            Option.isNone(reader) ||
            !matchesServerSnapshot(reader.value, server, handle)
          ) {
            return yield* new OfflineUnlockRejected({ reason: "no_snapshot" });
          }
          rt.unlockingOffline = true;
          return {
            epoch: cur.epoch,
            server,
            handle,
            reader: reader.value,
            sessionExpired: cur.auth.reason === "expired",
          };
        }),
      );
      return yield* Effect.gen(function* () {
        const approved = yield* restore(
          authenticator.value.evaluatePolicy({
            policy: "deviceOwnerAuthentication",
            localizedReason: "Read your account downloads offline",
          }),
        );
        if (!approved) {
          return yield* new OfflineUnlockRejected({ reason: "failed" });
        }
        return yield* atomic(
          rt,
          Effect.gen(function* () {
            const cur = yield* Ref.get(rt.stateRef);
            if (
              cur.epoch !== attempt.epoch ||
              cur.auth.server.serverOrigin !== attempt.server.serverOrigin ||
              sessionHandleFor(cur.auth.server) !== attempt.handle
            ) {
              return yield* new AuthScopeChanged({
                reason: scopeChangeReasonFrom(
                  cur.auth,
                  attempt.server.serverOrigin,
                ),
              });
            }
            const reader = yield* rt.transport.readOfflineReader(
              attempt.handle,
            );
            if (
              Option.isNone(reader) ||
              !sameOfflineReader(reader.value, attempt.reader)
            ) {
              return yield* new OfflineUnlockRejected({
                reason: "snapshot_changed",
              });
            }
            yield* restore(Effect.void);
            const auth: OfflineUnlockOutcome = {
              _tag: "LocallyUnlockedOffline",
              server: attempt.server,
              reader: reader.value,
              epoch: attempt.epoch,
              reconnecting: false,
              sessionExpired: attempt.sessionExpired,
            };
            yield* commitStateUnderLock(rt, {
              ...cur,
              auth,
              cachedJwt: Option.none(),
              inflightRenewal: Option.none(),
            });
            return auth;
          }),
        );
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            rt.unlockingOffline = false;
          }),
        ),
      );
    }),
  );
});

const runRestore = Effect.fnUntraced(function* (rt: SessionRuntime) {
  return yield* Effect.uninterruptibleMask((restoreMask) =>
    Effect.gen(function* () {
      const start = yield* atomic(
        rt,
        Effect.gen(function* () {
          const current = yield* Ref.get(rt.stateRef);
          if (current.auth._tag === "Authenticated") return current.auth;
          if (current.auth._tag === "LocallyUnlockedOffline") {
            rt.reconnectSeq += 1;
            const reconnect: ActiveReconnect = {
              id: rt.reconnectSeq,
              reader: current.auth.reader,
              sessionExpired: current.auth.sessionExpired,
            };
            rt.activeReconnectId = reconnect.id;
            yield* commitStateUnderLock(rt, {
              ...current,
              auth: { ...current.auth, reconnecting: true },
            });
            return {
              _tag: "Reconnect" as const,
              server: current.auth.server,
              epoch: current.epoch,
              reconnect,
            };
          }
          const wasActive = current.auth._tag === "RenewalNeeded";
          const fallbackReason: "initial" | "expired" =
            current.auth._tag === "SignedOut" &&
            current.auth.reason === "expired"
              ? "expired"
              : "initial";
          const fallback: SignInFallback = {
            reason: fallbackReason,
            ...(current.auth._tag === "SignedOut" &&
            current.auth.offlineHint !== undefined
              ? { offlineHint: current.auth.offlineHint }
              : {}),
          };
          const { nextEpoch, cancelRenewalId } = yield* advanceEpochUnderLock(
            rt,
            (cur, epoch) => ({
              _tag: "Authenticating",
              server: cur.auth.server,
              epoch,
              stage: "restoring",
            }),
            "epoch_stale",
          );
          return {
            _tag: "Restore" as const,
            server: current.auth.server,
            epoch: nextEpoch,
            cancelRenewalId,
            wasActive,
            fallbackReason,
            fallback,
          };
        }),
      );
      if (start._tag === "Authenticated") {
        return {
          _tag: "Authenticated",
          scope: start.scope,
        } satisfies RestoreOutcome;
      }
      if (start._tag === "Restore") {
        yield* cancelRenewal(rt, start.cancelRenewalId);
      }
      const { epoch, server } = start;
      const reconnect =
        start._tag === "Reconnect" ? start.reconnect : undefined;
      return yield* restoreMask(
        withContainer(
          rt,
          epoch,
          server,
          establishSession(rt, epoch, server, reconnect),
          reconnect,
        ).pipe(
          Effect.map((scope): RestoreOutcome => ({
            _tag: "Authenticated",
            scope,
          })),
          Effect.catch((failure) =>
            Match.value(failure).pipe(
              Match.tagsExhaustive({
                "Auth.ScopeChanged": (err) => Effect.fail(err),
                "Auth.StorageError": (err) => Effect.fail(err),
                "Auth.ProtocolError": (err) => Effect.fail(err),
                "Auth.SessionRevoked": (err) => {
                  if (start._tag === "Reconnect" && err.reason === "expired") {
                    return atomic(
                      rt,
                      settleUnlockedReconnectUnderLock(
                        rt,
                        epoch,
                        server,
                        start.reconnect,
                        { _tag: "Expired" },
                      ),
                    );
                  }
                  const revokeOptions =
                    start._tag === "Reconnect"
                      ? { reconnect: start.reconnect }
                      : { treatAbsentAsExpired: start.wasActive };
                  return atomic(
                    rt,
                    revokeEpochUnderLock(
                      rt,
                      epoch,
                      server,
                      err.reason,
                      revokeOptions,
                    ),
                  ).pipe(
                    Effect.map((revoked): RestoreOutcome => ({
                      _tag: "SignedOut",
                      reason: revoked.nextReason,
                      epoch: revoked.nextEpoch,
                      offlineHint: revoked.offlineHint,
                      offlineUnreachable: false,
                    })),
                  );
                },
                "Auth.Offline": (err) =>
                  start._tag === "Reconnect"
                    ? atomic(
                        rt,
                        settleUnlockedReconnectUnderLock(
                          rt,
                          epoch,
                          server,
                          start.reconnect,
                          { _tag: "Offline", error: err },
                        ),
                      )
                    : atomic(
                        rt,
                        restoreFromOfflineUnderLock(
                          rt,
                          epoch,
                          server,
                          start.fallbackReason,
                          err,
                        ),
                      ),
              }),
            ),
          ),
        ),
      ).pipe(
        Effect.onError(() => {
          if (start._tag === "Reconnect") {
            return finishReconnectFailure(rt, epoch, start.reconnect).pipe(
              Effect.ignore,
            );
          }
          return atomic(
            rt,
            Effect.gen(function* () {
              const cur = yield* Ref.get(rt.stateRef);
              if (
                cur.epoch !== epoch ||
                cur.auth._tag !== "Authenticating" ||
                cur.auth.stage !== "restoring"
              ) {
                return;
              }
              yield* commitStateUnderLock(rt, {
                ...cur,
                auth: signedOutFromFallback(server, epoch, start.fallback),
                cachedJwt: Option.none(),
                inflightRenewal: Option.none(),
              });
            }),
          ).pipe(Effect.ignore);
        }),
      );
    }),
  );
});

const finishSignIn = Effect.fnUntraced(function* (
  rt: SessionRuntime,
  attemptEpoch: SessionEpoch,
  server: DiscoveredServer,
  fallback?: SignInFallback,
) {
  yield* failIfStale(rt, attemptEpoch, server).pipe(
    Effect.tapError(() => cleanupStaleSignInCookie(rt, server)),
  );
  const resetSignedOut = abandonSignIn(rt, attemptEpoch, server, fallback);
  const scope = yield* establishSession(rt, attemptEpoch, server).pipe(
    Effect.onInterrupt(() => resetSignedOut.pipe(Effect.ignore)),
    Effect.tapError((err) =>
      Match.value(err).pipe(
        Match.tagsExhaustive({
          "Auth.SessionRevoked": (revoked) =>
            revokeEpoch(rt, attemptEpoch, server, revoked.reason),
          "Auth.ScopeChanged": () => cleanupStaleSignInCookie(rt, server),
          "Auth.Offline": () => resetSignedOut,
          "Auth.ProtocolError": () => resetSignedOut,
          "Auth.StorageError": () => resetSignedOut,
        }),
      ),
    ),
  );
  return { _tag: "Authenticated", scope } satisfies SignInOutcome;
});

const runTwoFactorSignIn = (
  rt: SessionRuntime,
  mode: "totp" | "backup_code",
  code: Redacted.Redacted<string>,
  expectedEpoch: SessionEpoch,
  expectedServer: DiscoveredServer,
) =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const trimmedCode = Redacted.value(code).trim();
      if (trimmedCode.length === 0) {
        return yield* new AuthCredentialsRejected({
          reason: "invalid_two_factor_code",
        });
      }

      const started = yield* atomic(
        rt,
        Effect.gen(function* () {
          yield* failIfStale(rt, expectedEpoch, expectedServer);
          const cur = yield* Ref.get(rt.stateRef);
          if (
            cur.auth._tag !== "Authenticating" ||
            cur.auth.stage !== "awaiting_two_factor"
          ) {
            return yield* sessionRequiredFrom(cur.auth);
          }
          const fallback =
            rt.twoFactorFallback?.epoch === cur.epoch
              ? rt.twoFactorFallback.fallback
              : undefined;
          yield* commitStateUnderLock(rt, {
            ...cur,
            auth: {
              _tag: "Authenticating",
              server: cur.auth.server,
              epoch: cur.epoch,
              stage: "verifying_two_factor",
            },
          });
          return { epoch: cur.epoch, server: cur.auth.server, fallback };
        }),
      );

      const restoreAwaiting = failIfStale(
        rt,
        started.epoch,
        started.server,
      ).pipe(
        Effect.tapError(() => cleanupStaleSignInCookie(rt, started.server)),
        Effect.andThen(
          setAuthIfEpoch(rt, started.epoch, {
            _tag: "Authenticating",
            server: started.server,
            epoch: started.epoch,
            stage: "awaiting_two_factor",
          }),
        ),
      );
      const resetTwoFactor = abandonSignIn(
        rt,
        started.epoch,
        started.server,
        started.fallback,
      );
      const verifyResult = yield* restore(
        postTwoFactorVerify(
          rt.transport,
          started.server,
          sessionHandleFor(started.server),
          mode,
          Redacted.make(trimmedCode),
          rt.protocolOptions,
        ),
      ).pipe(
        Effect.onInterrupt(() => resetTwoFactor.pipe(Effect.ignore)),
        Effect.tapError(() => resetTwoFactor),
      );
      yield* failIfStale(rt, started.epoch, started.server).pipe(
        Effect.tapError(() => cleanupStaleSignInCookie(rt, started.server)),
      );

      if (verifyResult._tag === "Rejected") {
        yield* verifyResult.disposition === "retryable_code"
          ? restoreAwaiting
          : setAuthIfEpoch(
              rt,
              started.epoch,
              signedOutFromFallback(
                started.server,
                started.epoch,
                started.fallback,
              ),
              sessionHandleFor(started.server),
            );
        return yield* verifyResult.error;
      }

      return yield* restore(
        finishSignIn(rt, started.epoch, started.server, started.fallback),
      );
    }),
  );

const runSignIn = (
  rt: SessionRuntime,
  input: SignInInput,
  expectedEpoch: SessionEpoch,
  expectedServer: DiscoveredServer,
) =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      if (input._tag === "TwoFactorTotp") {
        return yield* restore(
          runTwoFactorSignIn(
            rt,
            "totp",
            input.code,
            expectedEpoch,
            expectedServer,
          ),
        );
      }
      if (input._tag === "TwoFactorBackupCode") {
        return yield* restore(
          runTwoFactorSignIn(
            rt,
            "backup_code",
            input.code,
            expectedEpoch,
            expectedServer,
          ),
        );
      }

      if (input._tag === "EmailPassword") {
        if (
          input.email.trim().length === 0 ||
          Redacted.value(input.password).length === 0
        ) {
          return yield* new AuthCredentialsRejected({
            reason: "invalid_credentials",
          });
        }
      } else if (
        Redacted.value(input.code).trim().length === 0 ||
        Redacted.value(input.verifier).trim().length === 0
      ) {
        return yield* new AuthCredentialsRejected({
          reason: "invalid_handoff",
        });
      }

      const start = yield* atomic(
        rt,
        Effect.gen(function* () {
          yield* failIfStale(rt, expectedEpoch, expectedServer);
          const cur = yield* Ref.get(rt.stateRef);
          const server = cur.auth.server;
          const handle = sessionHandleFor(server);
          const hadPrior =
            cur.auth._tag === "Authenticated" ||
            cur.auth._tag === "RenewalNeeded";
          const fallbackReason: SignInFallback["reason"] = Match.value(
            cur.auth,
          ).pipe(
            Match.when({ _tag: "SignedOut" }, (s) =>
              s.reason === "expired" ||
              s.reason === "revoked" ||
              s.reason === "reader_refused"
                ? s.reason
                : ("initial" as const),
            ),
            Match.when({ _tag: "LocallyUnlockedOffline" }, (s) =>
              s.sessionExpired ? ("expired" as const) : ("initial" as const),
            ),
            Match.orElse(() => "initial" as const),
          );
          const fallbackHint = Match.value(cur.auth).pipe(
            Match.when({ _tag: "Authenticated" }, () => "absent" as const),
            Match.when({ _tag: "RenewalNeeded" }, () => "absent" as const),
            Match.when(
              { _tag: "LocallyUnlockedOffline" },
              () => "locked" as const,
            ),
            Match.when({ _tag: "SignedOut" }, (s) => s.offlineHint),
            Match.when({ _tag: "Authenticating" }, () => undefined),
            Match.exhaustive,
          );
          const { nextEpoch, cancelRenewalId } = yield* advanceEpochUnderLock(
            rt,
            (_c, ep) => ({
              _tag: "Authenticating",
              server,
              epoch: ep,
              stage: "signing_in",
            }),
            "epoch_stale",
          );
          return {
            epoch: nextEpoch,
            server,
            handle,
            cancelRenewalId,
            hadPrior,
            fallback: {
              reason: fallbackReason,
              ...(fallbackHint !== undefined
                ? { offlineHint: fallbackHint }
                : {}),
            },
          };
        }),
      );
      yield* cancelRenewal(rt, start.cancelRenewalId);

      const rollback = abandonSignIn(
        rt,
        start.epoch,
        start.server,
        start.fallback,
      );
      if (start.hadPrior) {
        yield* clearHandle(rt, start.handle).pipe(
          Effect.tapError(() =>
            setAuthIfEpoch(
              rt,
              start.epoch,
              signedOut(start.server, start.epoch, "initial", {
                offlineHint: "absent",
              }),
            ),
          ),
        );
      }
      yield* failIfStale(rt, start.epoch, start.server).pipe(
        Effect.tapError(() => rollback),
      );

      if (input._tag === "EmailPassword") {
        const result = yield* restore(
          postEmailPasswordSignIn(
            rt.transport,
            start.server,
            start.handle,
            input.email.trim(),
            input.password,
            rt.protocolOptions,
          ),
        ).pipe(
          Effect.onInterrupt(() => rollback.pipe(Effect.ignore)),
          Effect.tapError(() => rollback),
        );

        if (result._tag === "TwoFactorRequired") {
          return yield* atomic(
            rt,
            Effect.gen(function* () {
              const cur = yield* Ref.get(rt.stateRef);
              if (cur.epoch !== start.epoch) {
                yield* rt.transport.clearCredentials(start.handle);
                return yield* new AuthScopeChanged({
                  reason: scopeChangeReasonFrom(
                    cur.auth,
                    start.server.serverOrigin,
                  ),
                });
              }
              rt.twoFactorFallback = {
                epoch: start.epoch,
                fallback: start.fallback,
              };
              yield* commitStateUnderLock(rt, {
                ...cur,
                auth: {
                  _tag: "Authenticating",
                  server: start.server,
                  epoch: start.epoch,
                  stage: "awaiting_two_factor",
                },
              });
              return {
                _tag: "TwoFactorRequired",
                epoch: start.epoch,
              } satisfies SignInOutcome;
            }),
          );
        }

        return yield* restore(
          finishSignIn(rt, start.epoch, start.server, start.fallback),
        );
      }

      yield* restore(
        postRedeemIosHandoff(
          rt.transport,
          start.server,
          start.handle,
          Redacted.make(Redacted.value(input.code).trim()),
          Redacted.make(Redacted.value(input.verifier).trim()),
          rt.protocolOptions,
        ),
      ).pipe(
        Effect.onInterrupt(() => rollback.pipe(Effect.ignore)),
        Effect.tapError((err) =>
          err._tag === "Auth.SessionRevoked"
            ? revokeEpoch(rt, start.epoch, start.server, err.reason)
            : rollback,
        ),
      );

      return yield* restore(
        finishSignIn(rt, start.epoch, start.server, start.fallback),
      );
    }),
  );

const matchesIdleTwoFactor = (
  cur: AuthInternalState,
  expected: {
    readonly serverOrigin: ServerOrigin;
    readonly epoch: SessionEpoch;
  },
) =>
  cur.auth._tag === "Authenticating" &&
  cur.auth.stage === "awaiting_two_factor" &&
  cur.epoch === expected.epoch &&
  cur.auth.server.serverOrigin === expected.serverOrigin;

const runCancelTwoFactor = Effect.fnUntraced(function* (
  rt: SessionRuntime,
  expected: {
    readonly serverOrigin: ServerOrigin;
    readonly epoch: SessionEpoch;
  },
) {
  const initial = yield* Ref.get(rt.stateRef);
  if (!matchesIdleTwoFactor(initial, expected)) {
    return false;
  }
  const server = initial.auth.server;
  const handle = sessionHandleFor(server);
  if (rt.pendingSignOuts.has(handle)) {
    return false;
  }

  return yield* containerFor(rt, server).withPermits(1)(
    Effect.uninterruptible(
      Effect.gen(function* () {
        const claimed = yield* rt.commitLock.withPermits(1)(
          Effect.gen(function* () {
            const cur = yield* Ref.get(rt.stateRef);
            if (!matchesIdleTwoFactor(cur, expected)) {
              return undefined;
            }
            const fallback =
              rt.twoFactorFallback?.epoch === cur.epoch
                ? rt.twoFactorFallback.fallback
                : undefined;
            return yield* advanceEpochUnderLock(
              rt,
              (_c, ep) => signedOutFromFallback(server, ep, fallback),
              "epoch_stale",
            );
          }),
        );
        if (claimed === undefined) {
          return false;
        }
        yield* cancelRenewal(rt, claimed.cancelRenewalId);
        yield* rt.transport.clearCredentials(handle);
        return true;
      }),
    ),
  );
});

const runSignOut = Effect.fnUntraced(function* (rt: SessionRuntime) {
  return yield* Effect.uninterruptibleMask((restoreMask) =>
    Effect.gen(function* () {
      const done = yield* Deferred.make<void>();
      const tx = yield* rt.commitLock.withPermits(1)(
        Effect.gen(function* () {
          const cur = yield* Ref.get(rt.stateRef);
          const server = cur.auth.server;
          const handle = sessionHandleFor(server);
          const prior = rt.pendingSignOuts.get(handle);
          rt.pendingSignOuts.set(handle, done);
          const { nextEpoch, cancelRenewalId } = yield* advanceEpochUnderLock(
            rt,
            (_c, ep) =>
              signedOut(server, ep, "signed_out", {
                offlineHint: "absent",
                offlineUnreachable: false,
              }),
            "signed_out",
          );
          return { server, handle, nextEpoch, cancelRenewalId, prior };
        }),
      );
      const cleanup = containerFor(rt, tx.server).withPermits(1)(
        clearHandle(rt, tx.handle),
      );
      return yield* Effect.gen(function* () {
        yield* cancelRenewal(rt, tx.cancelRenewalId);
        if (tx.prior !== undefined) yield* Deferred.await(tx.prior);
        const remoteRevocation = yield* Effect.exit(
          restoreMask(
            containerFor(rt, tx.server)
              .withPermits(1)(
                postSignOut(
                  rt.transport,
                  tx.server,
                  tx.handle,
                  rt.protocolOptions,
                ),
              )
              .pipe(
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
                      "Auth.StorageError": (error) => Effect.fail(error),
                    }),
                  ),
                ),
              ),
          ),
        );
        const cleared = yield* Effect.exit(cleanup);
        const remote = yield* remoteRevocation;
        yield* cleared;
        return {
          _tag: "SignedOut",
          remoteRevocation: remote,
          epoch: tx.nextEpoch,
        } satisfies SignOutOutcome;
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (rt.pendingSignOuts.get(tx.handle) === done)
              rt.pendingSignOuts.delete(tx.handle);
          }).pipe(Effect.andThen(Deferred.succeed(done, undefined))),
        ),
      );
    }),
  );
});

const runSwitchServer = Effect.fnUntraced(function* (
  rt: SessionRuntime,
  nextServer: DiscoveredServer,
) {
  const { nextAuth, cancelRenewalId } = yield* atomic(
    rt,
    advanceEpochUnderLock(
      rt,
      (_c, ep) => signedOut(nextServer, ep, "server_switched"),
      "server_switched",
    ),
  );
  yield* cancelRenewal(rt, cancelRenewalId);
  return nextAuth;
});

const runInvalidateToken = Effect.fn("AuthSession.invalidateToken")(function* (
  rt: SessionRuntime,
  scope: AccountScope,
  rejectedToken: Redacted.Redacted<string>,
) {
  yield* atomic(
    rt,
    Effect.gen(function* () {
      const cur = yield* Ref.get(rt.stateRef);
      if (
        (cur.auth._tag !== "Authenticated" &&
          cur.auth._tag !== "RenewalNeeded") ||
        !sameAccountScope(cur.auth.scope, scope) ||
        Option.isNone(cur.cachedJwt) ||
        Redacted.value(cur.cachedJwt.value.token) !==
          Redacted.value(rejectedToken)
      ) {
        return;
      }
      yield* commitStateUnderLock(rt, {
        ...cur,
        auth: {
          _tag: "RenewalNeeded",
          server: cur.auth.server,
          scope: cur.auth.scope,
          reason: "token_rejected",
        },
        cachedJwt: Option.none(),
      });
    }),
  );
});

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
      const deviceOwnerAuthentication = yield* Effect.serviceOption(
        DeviceOwnerAuthentication,
      );
      const events = yield* PubSub.sliding<SessionEvent>(EVENT_BUFFER_CAPACITY);
      yield* Effect.addFinalizer(() => PubSub.shutdown(events));

      const stateRef = yield* Ref.make<AuthInternalState>({
        auth: signedOut(initialServer, INITIAL_SESSION_EPOCH, "initial"),
        epoch: INITIAL_SESSION_EPOCH,
        cachedJwt: Option.none(),
        inflightRenewal: Option.none(),
      });
      const commitLock = yield* Semaphore.make(1);
      const workers = yield* FiberMap.make<number, void>();

      const rt: SessionRuntime = {
        transport,
        deviceOwnerAuthentication,
        protocolOptions,
        events,
        commitLock,
        containers: new Map(),
        pendingSignOuts: new Map(),
        stateRef,
        workers,
        invalidateRestore: Effect.void,
        unlockingOffline: false,
        reconnectSeq: 0,
        activeReconnectId: 0,
        twoFactorFallback: undefined,
      };
      const renewer = makeTokenRenewer({
        stateRef,
        commitLock,
        events,
        workers,
        transport,
        protocolOptions,
        renewalsMetric,
        scopeChangeReasonFrom,
        sessionRequiredFrom,
        revokeEpochUnderLock: (epoch, server, reason, skipId) =>
          revokeEpochUnderLock(rt, epoch, server, reason, {
            ...(skipId !== undefined ? { skipRenewalId: skipId } : {}),
          }).pipe(Effect.map(({ cancelRenewalId }) => cancelRenewalId)),
      });
      const [restore, invalidateRestore] =
        yield* Effect.cachedInvalidateWithTTL(runRestore(rt), 0);
      rt.invalidateRestore = invalidateRestore;

      return AuthSession.of({
        currentState: Ref.get(stateRef).pipe(Effect.map((s) => s.auth)),
        currentScope: Ref.get(stateRef).pipe(
          Effect.flatMap(({ auth }) =>
            auth._tag === "Authenticated" || auth._tag === "RenewalNeeded"
              ? Effect.succeed(auth.scope)
              : Effect.fail(sessionRequiredFrom(auth)),
          ),
        ),
        changes: Stream.fromPubSub(events),
        restore: observe("restore", restore),
        unlockOffline: observe("unlockOffline", runUnlockOffline(rt)),
        signIn: (input) =>
          observe(
            "signIn",
            Effect.gen(function* () {
              const current = yield* Ref.get(stateRef);
              return yield* withContainer(
                rt,
                current.epoch,
                current.auth.server,
                runSignIn(rt, input, current.epoch, current.auth.server),
              );
            }),
          ),
        cancelTwoFactor: (expected) =>
          observe("cancelTwoFactor", runCancelTwoFactor(rt, expected)),
        acquireToken: (expectedScope) =>
          observe("acquireToken", renewer.acquire(expectedScope)),
        invalidateToken: (scope, rejectedToken) =>
          runInvalidateToken(rt, scope, rejectedToken),
        signOut: observe("signOut", runSignOut(rt)),
        switchServer: (next) =>
          observe("switchServer", runSwitchServer(rt, next)),
      });
    }),
  );
}
