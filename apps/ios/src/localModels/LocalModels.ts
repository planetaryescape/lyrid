import { Native } from "@effect/ui-native";
import { Effect, Option, Schema } from "effect";

export const LOCAL_MODELS_MODULE_NAME = "LyridLocalModels";

export const LocalModelState = Schema.Literals([
  "absent",
  "downloading",
  "verifying",
  "testing",
  "installed",
  "ready",
  "removing",
]);
export type LocalModelState = typeof LocalModelState.Type;

const nativeStatusFields = {
  state: LocalModelState,
  percent: Schema.Finite,
  canResume: Schema.Boolean,
  problem: Schema.NullOr(Schema.String),
  gemmaAvailable: Schema.Boolean,
  appleAvailable: Schema.Boolean,
  appleState: Schema.String,
  appleNeedsSettings: Schema.Boolean,
  available: Schema.Boolean,
};

export const LocalModelSnapshot = Schema.Struct({
  ...nativeStatusFields,
  supported: Schema.Boolean,
});
export type LocalModelSnapshot = typeof LocalModelSnapshot.Type;

export const unavailableLocalModel: LocalModelSnapshot = {
  state: "absent",
  percent: 0,
  canResume: false,
  problem: null,
  gemmaAvailable: false,
  appleAvailable: false,
  appleState: "Unavailable",
  appleNeedsSettings: false,
  available: false,
  supported: false,
};

const StatusReply = Schema.Struct({
  version: Schema.Literal(1),
  kind: Schema.Literal("status"),
  ...nativeStatusFields,
});

const BuiltInReply = Schema.Struct({
  version: Schema.Literal(1),
  kind: Schema.Literal("builtIn"),
  ok: Schema.Boolean,
});

const FailureCode = Schema.Literals([
  "unavailable",
  "empty",
  "cancelled",
  "stopped",
  "failed",
]);
export type LocalFailureCode = typeof FailureCode.Type;

const AnswerReply = Schema.Union([
  Schema.Struct({
    version: Schema.Literal(1),
    kind: Schema.Literal("answer"),
    text: Schema.String,
    source: Schema.String,
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    kind: Schema.Literal("error"),
    code: FailureCode,
  }),
]);

export class LocalModelFailure extends Schema.TaggedError<
  LocalModelFailure,
  { readonly brand: unique symbol }
>()("LocalModels.Failure", {
  reason: FailureCode,
  message: Schema.String,
}) {}

export const localModelStoppedMessage =
  "A safety check stopped this answer. Try a different question about the passage.";
const cancelledMessage = "The answer stopped. Try again.";
const emptyMessage = "On-device answers didn’t return an answer. Try again.";
const failedMessage = "Couldn’t finish the on-device answer. Try again.";
const unavailableMessage =
  "On-device answers aren’t available right now. Check the offline download or Apple Intelligence.";

const failure = (
  reason: LocalFailureCode,
  message: string,
): Effect.Effect<never, LocalModelFailure> =>
  Effect.fail(new LocalModelFailure({ reason, message }));

const failureFor = (code: LocalFailureCode) => {
  switch (code) {
    case "unavailable":
      return failure("unavailable", unavailableMessage);
    case "empty":
      return failure("empty", emptyMessage);
    case "cancelled":
      return failure("cancelled", cancelledMessage);
    case "stopped":
      return failure("stopped", localModelStoppedMessage);
    case "failed":
      return failure("failed", failedMessage);
  }
};

interface LocalModelsModule {
  readonly localModelStatus: () => Promise<unknown>;
  readonly startDownload: (startOver: boolean) => Promise<unknown>;
  readonly cancelDownload: () => Promise<unknown>;
  readonly testDownloaded: () => Promise<unknown>;
  readonly testBuiltIn: () => Promise<unknown>;
  readonly removeDownloaded: () => Promise<unknown>;
  readonly answer: (
    request: Readonly<Record<string, unknown>>,
  ) => Promise<unknown>;
}

const isLocalModelsModule = (value: unknown): value is LocalModelsModule =>
  typeof value === "object" &&
  value !== null &&
  "localModelStatus" in value &&
  typeof value.localModelStatus === "function" &&
  "startDownload" in value &&
  typeof value.startDownload === "function" &&
  "cancelDownload" in value &&
  typeof value.cancelDownload === "function" &&
  "testDownloaded" in value &&
  typeof value.testDownloaded === "function" &&
  "testBuiltIn" in value &&
  typeof value.testBuiltIn === "function" &&
  "removeDownloaded" in value &&
  typeof value.removeDownloaded === "function" &&
  "answer" in value &&
  typeof value.answer === "function";

const localModelsModule = Effect.gen(function* () {
  const option = yield* Effect.serviceOption(Native.Device);
  if (Option.isNone(option)) return undefined;
  const device = option.value;
  const found: unknown =
    device.os === "ios" ? device.module(LOCAL_MODELS_MODULE_NAME) : undefined;
  return isLocalModelsModule(found) ? found : undefined;
});

const decodeStatus = Schema.decodeUnknownOption(StatusReply);
const decodeBuiltIn = Schema.decodeUnknownOption(BuiltInReply);
const decodeAnswer = Schema.decodeUnknownOption(AnswerReply);

const readStatus = (
  call: (native: LocalModelsModule) => Promise<unknown>,
): Effect.Effect<LocalModelSnapshot> =>
  Effect.gen(function* () {
    const native = yield* localModelsModule;
    if (native === undefined) return unavailableLocalModel;
    const raw = yield* Effect.tryPromise({
      try: () => call(native),
      catch: () => "failed" as const,
    }).pipe(Effect.orElseSucceed(() => null));
    const decoded = decodeStatus(raw);
    if (Option.isNone(decoded)) return unavailableLocalModel;
    const reply = decoded.value;
    return {
      state: reply.state,
      percent: reply.percent,
      canResume: reply.canResume,
      problem: reply.problem,
      gemmaAvailable: reply.gemmaAvailable,
      appleAvailable: reply.appleAvailable,
      appleState: reply.appleState,
      appleNeedsSettings: reply.appleNeedsSettings,
      available: reply.available,
      supported: true,
    };
  });

export const loadLocalModelStatus: Effect.Effect<LocalModelSnapshot> =
  readStatus((native) => native.localModelStatus());

export const localModelsAvailable: Effect.Effect<boolean> = Effect.map(
  loadLocalModelStatus,
  (status) => status.available,
);

export const startLocalModelDownload = (
  startOver: boolean,
): Effect.Effect<LocalModelSnapshot> =>
  readStatus((native) => native.startDownload(startOver));

export const cancelLocalModelDownload: Effect.Effect<LocalModelSnapshot> =
  readStatus((native) => native.cancelDownload());

export const testLocalModelDownload: Effect.Effect<LocalModelSnapshot> =
  readStatus((native) => native.testDownloaded());

export const removeLocalModelDownload: Effect.Effect<LocalModelSnapshot> =
  readStatus((native) => native.removeDownloaded());

export const testBuiltInModel: Effect.Effect<boolean> = Effect.gen(
  function* () {
    const native = yield* localModelsModule;
    if (native === undefined) return false;
    const raw = yield* Effect.tryPromise({
      try: () => native.testBuiltIn(),
      catch: () => "failed" as const,
    }).pipe(Effect.orElseSucceed(() => null));
    const decoded = decodeBuiltIn(raw);
    return Option.isSome(decoded) && decoded.value.ok;
  },
);

export interface LocalAnswerRequest {
  readonly instructions: string;
  readonly input: string;
  readonly maxTokens?: number;
  readonly schema?: string;
  readonly speculative?: boolean;
}

export interface LocalAnswer {
  readonly text: string;
  readonly source: string;
}

export const answerLocally = (
  request: LocalAnswerRequest,
): Effect.Effect<LocalAnswer, LocalModelFailure> =>
  Effect.gen(function* () {
    const native = yield* localModelsModule;
    if (native === undefined) {
      return yield* failure("unavailable", unavailableMessage);
    }
    const raw = yield* Effect.tryPromise({
      try: () =>
        native.answer({
          instructions: request.instructions,
          input: request.input,
          maxTokens: request.maxTokens ?? 320,
          speculative: request.speculative === true,
          ...(request.schema !== undefined ? { schema: request.schema } : {}),
        }),
      catch: () =>
        new LocalModelFailure({ reason: "failed", message: failedMessage }),
    });
    const decoded = decodeAnswer(raw);
    if (Option.isNone(decoded)) {
      return yield* failure("failed", failedMessage);
    }
    const reply = decoded.value;
    if (reply.kind === "answer") {
      const text = reply.text.trim();
      if (!text) return yield* failure("empty", emptyMessage);
      return { text, source: reply.source };
    }
    return yield* failureFor(reply.code);
  });
