import { Native } from "@effect/ui-native";
import { AppState, Linking } from "@effect/ui-native/kit";
import { Effect, Layer, Option, Schema, Stream } from "effect";
import type { AccountScope } from "../auth/AuthModels";
import type { DiscoveredServer } from "../discovery/MobileServerConfig";

const ShareInboxModuleSchema = Schema.Struct({
  getAccount: Schema.declare(
    (value): value is () => Promise<unknown> => typeof value === "function",
  ),
  setAccount: Schema.declare(
    (value): value is (snapshot: unknown) => Promise<unknown> =>
      typeof value === "function",
  ),
  clearAccount: Schema.declare(
    (
      value,
    ): value is (
      serverOrigin: string,
      authUserId: string,
      readerId: string,
    ) => Promise<unknown> => typeof value === "function",
  ),
  drain: Schema.declare(
    (value): value is () => Promise<unknown> => typeof value === "function",
  ),
});

const decodeModule = Schema.decodeUnknownOption(ShareInboxModuleSchema);

const ShareCapabilitiesSchema = Schema.Struct({
  password: Schema.Boolean,
  passkey: Schema.Boolean,
  twoFactor: Schema.Boolean,
  browserPasskeySignIn: Schema.Boolean,
  convexJwt: Schema.Boolean,
  mobileProtocolVersions: Schema.Array(Schema.Finite),
});

export const ShareAccountSnapshotSchema = Schema.Struct({
  version: Schema.Literal(1),
  serverOrigin: Schema.String,
  authBaseUrl: Schema.String,
  convexUrl: Schema.String,
  convexSiteUrl: Schema.String,
  sessionHandle: Schema.String,
  authUserId: Schema.String,
  readerId: Schema.String,
  sessionId: Schema.String,
  isOwner: Schema.optionalKey(Schema.Boolean),
  isDefaultServer: Schema.optionalKey(Schema.Boolean),
  capabilities: Schema.optionalKey(ShareCapabilitiesSchema),
});
export type ShareAccountSnapshot = typeof ShareAccountSnapshotSchema.Type;

const ShareAccountReplySchema = Schema.Union([
  Schema.Struct({
    version: Schema.Literal(1),
    kind: Schema.Literal("none"),
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    kind: Schema.Literal("account"),
    account: ShareAccountSnapshotSchema,
  }),
]);

const decodeAccountReply = Schema.decodeUnknownOption(ShareAccountReplySchema, {
  onExcessProperty: "error",
});

const ShareInboxReportSchema = Schema.Struct({
  itemId: Schema.String,
  kind: Schema.Literals(["link", "document"]),
  outcome: Schema.Literals(["saved", "importing", "queued", "rejected"]),
  articleId: Schema.optionalKey(Schema.String),
  importId: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.String),
});
export type ShareInboxReport = typeof ShareInboxReportSchema.Type;

const ShareInboxDrainSchema = Schema.Struct({
  version: Schema.Literal(1),
  reports: Schema.Array(ShareInboxReportSchema),
  pending: Schema.Finite,
});

const decodeDrain = Schema.decodeUnknownOption(ShareInboxDrainSchema, {
  onExcessProperty: "error",
});

function moduleFor(device: Native.Device) {
  if (device.os !== "ios") return Option.none();
  return decodeModule(device.module("LyridShareInbox"));
}

export const readShareAccount = (device: Native.Device) =>
  Effect.gen(function* () {
    const bridge = moduleFor(device);
    if (Option.isNone(bridge)) return null;
    const raw = yield* Effect.tryPromise({
      try: () => bridge.value.getAccount(),
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));
    if (raw === null) return null;
    const decoded = decodeAccountReply(raw);
    return Option.isSome(decoded) && decoded.value.kind === "account"
      ? decoded.value.account
      : null;
  });

export const setShareAccount = (
  device: Native.Device,
  server: DiscoveredServer,
  scope: AccountScope,
) =>
  Effect.gen(function* () {
    const bridge = moduleFor(device);
    if (Option.isNone(bridge)) return;
    const snapshot = {
      version: 1,
      serverOrigin: server.serverOrigin,
      authBaseUrl: server.authBaseUrl,
      convexUrl: server.convexUrl,
      convexSiteUrl: server.convexSiteUrl,
      sessionHandle: scope.sessionHandle,
      authUserId: scope.authUserId,
      readerId: scope.readerId,
      sessionId: scope.sessionId,
      isOwner: scope.isOwner,
      isDefaultServer: server.isDefaultServer,
      capabilities: {
        password: server.capabilities.password,
        passkey: server.capabilities.passkey,
        twoFactor: server.capabilities.twoFactor,
        browserPasskeySignIn: server.capabilities.browserPasskeySignIn,
        convexJwt: server.capabilities.convexJwt,
        mobileProtocolVersions: [...server.capabilities.mobileProtocolVersions],
      },
    };
    yield* Effect.tryPromise({
      try: () => bridge.value.setAccount(snapshot),
      catch: () => undefined,
    }).pipe(Effect.ignore);
  });

export const clearShareAccount = (
  device: Native.Device,
  account: {
    readonly serverOrigin: string;
    readonly authUserId: string;
    readonly readerId: string;
  },
) =>
  Effect.gen(function* () {
    const bridge = moduleFor(device);
    if (Option.isNone(bridge)) return;
    yield* Effect.tryPromise({
      try: () =>
        bridge.value.clearAccount(
          account.serverOrigin,
          account.authUserId,
          account.readerId,
        ),
      catch: () => undefined,
    }).pipe(Effect.ignore);
  });

export const drainShareInbox = (device: Native.Device) =>
  Effect.gen(function* () {
    const bridge = moduleFor(device);
    if (Option.isNone(bridge)) return [];
    const raw = yield* Effect.tryPromise({
      try: () => bridge.value.drain(),
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));
    if (raw === null) return [];
    const decoded = decodeDrain(raw);
    return Option.isSome(decoded) ? decoded.value.reports : [];
  });

export const ShareInboxLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const device = yield* Native.Device;
    const drain = drainShareInbox(device).pipe(Effect.ignore);
    yield* drain;
    yield* AppState.changes.pipe(
      Stream.runForEach((state) => (state === "active" ? drain : Effect.void)),
      Effect.forkScoped,
    );
    yield* Linking.urls.pipe(
      Stream.runForEach(() => drain),
      Effect.forkScoped,
    );
  }),
);
