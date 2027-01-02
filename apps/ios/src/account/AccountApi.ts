import { Native } from "@effect/ui-native";
import {
  convexToJson,
  type JSONValue,
  jsonToConvex,
  type Value,
} from "convex/values";
import {
  Context,
  Effect,
  Layer,
  Option,
  Redacted,
  Schema,
  Predicate,
} from "effect";
import { AccountSessionHost } from "../app/AccountSessionHost";
import { type AuthState, sessionHandleFor } from "../auth/AuthModels";
import type { AuthSessionInterface } from "../auth/AuthSession";
import { OfflineReaderStore } from "../auth/NativeOfflineReaderStore";
import {
  parseMobileServerConfig,
  type DiscoveredServer,
} from "../discovery/MobileServerConfig";
import { SelectedServerStore } from "../discovery/NativeSelectedServerStore";
import { ServerDiscovery } from "../discovery/ServerDiscovery";
import { parseServerOrigin } from "../discovery/ServerOrigin";
import { readShareAccount } from "../intake/ShareInbox";
import { postJson } from "./postJson";

/** A failed account request. `message` is plain text that a screen can show. */
export class AccountApiError extends Schema.TaggedError<
  AccountApiError,
  { readonly brand: unique symbol }
>()("Account.ApiError", {
  reason: Schema.Literals(["signed_out", "offline", "refused", "failed"]),
  message: Schema.String,
}) {}

export const AccountStatus = Schema.Literals([
  "signed_in",
  "signed_out",
  "no_server",
  "offline",
]);
export type AccountStatus = typeof AccountStatus.Type;

type Kind = "query" | "mutation" | "action";
type Args = Readonly<Record<string, Value | undefined>>;
type Request = <A>(
  path: string,
  args: Args,
  result: Schema.ConstraintDecoder<A>,
) => Effect.Effect<A, AccountApiError>;

/** Calls the signed-in reader's server. Every feature screen uses this service. */
export class AccountApi extends Context.Service<
  AccountApi,
  {
    /** Restores the saved server and session once the app opens. */
    readonly start: Effect.Effect<AccountStatus>;
    readonly signOut: Effect.Effect<void, AccountApiError>;
    /** Identifies the signed-in reader on the active server, or null. */
    readonly account: Effect.Effect<string | null>;
    /** Absolute origin of the active server, for article and share links. */
    readonly origin: Effect.Effect<string, AccountApiError>;
    readonly query: Request;
    readonly mutation: Request;
    readonly action: Request;
  }
>()("@lyrid/ios/AccountApi") {}

export function accountKey(bindingId: number, state: AuthState) {
  return state._tag === "Authenticated" || state._tag === "RenewalNeeded"
    ? `${bindingId}:${state.scope.readerId}`
    : null;
}

const WireValue = Schema.declare((value: unknown): value is JSONValue =>
  Predicate.isUnknown(value),
);
const Reply = Schema.Union([
  Schema.Struct({ status: Schema.Literal("success"), value: WireValue }),
  Schema.Struct({
    status: Schema.Literal("error"),
    errorMessage: Schema.optionalKey(Schema.String),
    errorData: Schema.optionalKey(Schema.Unknown),
  }),
]);
const decodeReply = Schema.decodeUnknownEffect(Reply);

const signedOut = new AccountApiError({
  reason: "signed_out",
  message: "Sign in to see this.",
});
const offline = new AccountApiError({
  reason: "offline",
  message: "Could not reach your server. Check your connection and try again.",
});
const failed = new AccountApiError({
  reason: "failed",
  message: "Something went wrong. Try again.",
});

export const AccountApiLive = Layer.effect(
  AccountApi,
  Effect.gen(function* () {
    const host = yield* AccountSessionHost;
    const store = yield* SelectedServerStore;
    const discovery = yield* ServerDiscovery;
    const readers = yield* OfflineReaderStore;
    const device = yield* Native.Device;

    const cachedServer = (snapshot: {
      readonly serverOrigin: string;
      readonly authBaseUrl: string;
      readonly convexUrl: string;
      readonly convexSiteUrl: string;
      readonly sessionHandle: string;
      readonly capabilities?: {
        readonly password: boolean;
        readonly passkey: boolean;
        readonly twoFactor: boolean;
        readonly browserPasskeySignIn: boolean;
        readonly convexJwt: boolean;
        readonly mobileProtocolVersions: ReadonlyArray<number>;
      };
    }): Effect.Effect<DiscoveredServer | null> => {
      const capabilities = snapshot.capabilities;
      if (capabilities === undefined) return Effect.succeed(null);
      return Effect.gen(function* () {
        const origin = yield* parseServerOrigin(snapshot.serverOrigin);
        const server = yield* parseMobileServerConfig(origin, {
          version: 1,
          authBaseUrl: snapshot.authBaseUrl,
          convexUrl: snapshot.convexUrl,
          convexSiteUrl: snapshot.convexSiteUrl,
          capabilities: {
            ...capabilities,
            mobileProtocolVersions: [...capabilities.mobileProtocolVersions],
          },
        });
        return server.sessionContainerKey === snapshot.sessionHandle
          ? server
          : null;
      }).pipe(Effect.orElseSucceed(() => null));
    };

    const active = Effect.gen(function* () {
      const binding = yield* host.currentBinding;
      if (Option.isNone(binding)) return yield* signedOut;
      return yield* host
        .sessionFor(binding.value.id)
        .pipe(Effect.mapError(() => signedOut));
    });

    const send = Effect.fnUntraced(function* (
      session: AuthSessionInterface,
      kind: Kind,
      path: string,
      args: Args,
    ) {
      const credential = yield* session
        .acquireToken()
        .pipe(
          Effect.mapError((error) =>
            error._tag === "Auth.Offline" ? offline : signedOut,
          ),
        );
      const { server } = yield* session.currentState;
      const response = yield* postJson(
        `${server.convexUrl}/api/${kind}`,
        credential.token,
        {
          path,
          format: "convex_encoded_json",
          args: [
            convexToJson(
              Object.fromEntries(
                Object.entries(args).flatMap(([key, value]) =>
                  value === undefined ? [] : [[key, value]],
                ),
              ),
            ),
          ],
        },
      ).pipe(
        Effect.mapError(() => offline),
        Effect.timeoutOrElse({
          duration: kind === "action" ? "3 minutes" : "30 seconds",
          orElse: () => Effect.fail(offline),
        }),
      );
      return { ...response, credential };
    });

    const call =
      (kind: Kind): Request =>
      (path, args, result) =>
        Effect.gen(function* () {
          const session = yield* active;
          let response = yield* send(session, kind, path, args);
          if (response.status === 401) {
            yield* session.invalidateToken(
              response.credential.scope,
              response.credential.token,
            );
            response = yield* send(session, kind, path, args);
          }
          if (response.status === 401) return yield* signedOut;
          const reply = yield* Effect.try({
            try: (): unknown => JSON.parse(response.body),
            catch: () => failed,
          }).pipe(
            Effect.flatMap(decodeReply),
            Effect.mapError(() => failed),
          );
          if (reply.status === "error") {
            return yield* typeof reply.errorData === "string"
              ? new AccountApiError({
                  reason: "refused",
                  message: reply.errorData,
                })
              : failed;
          }
          return yield* Schema.decodeEffect(result)(
            jsonToConvex(reply.value),
          ).pipe(Effect.mapError(() => failed));
        });

    const restore = Effect.gen(function* () {
      const session = yield* active;
      const state = yield* session.currentState;
      if (state._tag === "Authenticated") return "signed_in" as const;
      const outcome = yield* session.restore;
      if (outcome._tag === "Authenticated") return "signed_in" as const;
      if (outcome.reason !== "initial") return "signed_out" as const;
      const { server } = yield* session.currentState;
      const kept = yield* readers
        .readOfflineReader(sessionHandleFor(server))
        .pipe(Effect.orElseSucceed(() => Option.none()));
      return Option.isSome(kept)
        ? ("offline" as const)
        : ("signed_out" as const);
    }).pipe(
      Effect.catch((error) =>
        Effect.succeed(
          error._tag === "Auth.Offline"
            ? ("offline" as const)
            : ("signed_out" as const),
        ),
      ),
    );

    const start = Effect.gen(function* () {
      const binding = yield* host.currentBinding;
      if (Option.isSome(binding)) {
        yield* store
          .write(Redacted.value(binding.value.serverOrigin))
          .pipe(Effect.ignore);
        return yield* restore;
      }
      const saved = yield* store.read.pipe(
        Effect.orElseSucceed(() => Option.none()),
      );
      if (Option.isNone(saved)) return "no_server" as const;
      const local = yield* readShareAccount(device);
      const server =
        local !== null && local.serverOrigin === saved.value
          ? yield* cachedServer(local)
          : null;
      if (server !== null) {
        const ready = yield* host.selectServer(server).pipe(Effect.option);
        if (Option.isSome(ready)) return yield* restore;
      }
      const ready = yield* discovery
        .discover(saved.value)
        .pipe(Effect.flatMap(host.selectServer), Effect.option);
      return Option.isNone(ready) ? ("offline" as const) : yield* restore;
    });

    const account = Effect.gen(function* () {
      const binding = yield* host.currentBinding;
      if (Option.isNone(binding)) return null;
      const session = yield* host.sessionFor(binding.value.id);
      return accountKey(binding.value.id, yield* session.currentState);
    }).pipe(Effect.orElseSucceed(() => null));

    return AccountApi.of({
      start,
      account,
      signOut: Effect.flatMap(active, (session) => session.signOut).pipe(
        Effect.mapError(() => failed),
        Effect.asVoid,
      ),
      origin: Effect.flatMap(active, (session) => session.currentState).pipe(
        Effect.map(({ server }) => server.serverOrigin),
      ),
      query: call("query"),
      mutation: call("mutation"),
      action: call("action"),
    });
  }),
);
