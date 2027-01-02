import { Native } from "@effect/ui-native";
import { Cause, Effect, Option, Queue, Redacted, Schema, Stream } from "effect";
import { AccountApiError } from "../../account/AccountApi";
import { postJson } from "../../account/postJson";
import { AccountSessionHost } from "../../app/AccountSessionHost";
import type { AuthSessionInterface } from "../../auth/AuthSession";
import { deviceOnlyMessage, loadDeviceOnly } from "../settings/askPreferences";

const ErrorBody = Schema.Struct({
  error: Schema.optionalKey(Schema.String),
});
const decodeErrorBody = Schema.decodeUnknownOption(ErrorBody);

const signedOut = new AccountApiError({
  reason: "signed_out",
  message: "Sign in to ask your library.",
});

const offline = new AccountApiError({
  reason: "offline",
  message: "Could not reach your server. Check your connection and try again.",
});

const failed = new AccountApiError({
  reason: "failed",
  message: "Something went wrong. Try again.",
});

const emptyReply = new AccountApiError({
  reason: "failed",
  message: "No answer came back. Try again.",
});

const interrupted = new AccountApiError({
  reason: "failed",
  message: "The answer stopped partway through. Try again.",
});

const tooLarge = new AccountApiError({
  reason: "failed",
  message: "The answer is too long to show. Try again.",
});

export const deviceOnlyBlocked = new AccountApiError({
  reason: "refused",
  message: deviceOnlyMessage,
});

export const POST_STREAM_MODULE_NAME = "LyridPostStream";
export const POST_STREAM_EVENT_NAME = "lyridPostStreamEvent";
const POST_STREAM_PROTOCOL_VERSION = 1 as const;
export const POST_STREAM_MAX_BYTES = 2_000_000;
const MAX_ERROR_BODY = 8_192;

interface PostStreamModule {
  readonly startRequest: (
    requestId: string,
    url: string,
    headers: Readonly<Record<string, string>>,
    body: string,
    maxBytes: number,
  ) => void;
  readonly cancelRequest: (requestId: string) => void;
  readonly addListener?: (eventName: string) => void;
  readonly removeListeners?: (count: number) => void;
}

const isPostStreamModule = (value: unknown): value is PostStreamModule =>
  typeof value === "object" &&
  value !== null &&
  "startRequest" in value &&
  typeof value.startRequest === "function" &&
  "cancelRequest" in value &&
  typeof value.cancelRequest === "function";

export const PostStreamEvent = Schema.Union([
  Schema.Struct({
    version: Schema.Literal(POST_STREAM_PROTOCOL_VERSION),
    requestId: Schema.String,
    kind: Schema.Literal("response"),
    status: Schema.Int,
    headers: Schema.Record(Schema.String, Schema.String),
  }),
  Schema.Struct({
    version: Schema.Literal(POST_STREAM_PROTOCOL_VERSION),
    requestId: Schema.String,
    kind: Schema.Literal("chunk"),
    text: Schema.String,
  }),
  Schema.Struct({
    version: Schema.Literal(POST_STREAM_PROTOCOL_VERSION),
    requestId: Schema.String,
    kind: Schema.Literal("complete"),
  }),
  Schema.Struct({
    version: Schema.Literal(POST_STREAM_PROTOCOL_VERSION),
    requestId: Schema.String,
    kind: Schema.Literal("error"),
    code: Schema.Literals([
      "invalid_request",
      "network",
      "cancelled",
      "response_too_large",
    ]),
  }),
]);
export type PostStreamEvent = typeof PostStreamEvent.Type;
export const decodePostStreamEvent =
  Schema.decodeUnknownOption(PostStreamEvent);

export type SiteStreamUpdate =
  | {
      readonly _tag: "Progress";
      readonly text: string;
      readonly model: string | null;
    }
  | {
      readonly _tag: "Answer";
      readonly text: string;
      readonly model: string | null;
    };

const sendRequest = Effect.fnUntraced(function* (
  session: AuthSessionInterface,
  path: string,
  payload: unknown,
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
    `${server.convexSiteUrl}${path}`,
    credential.token,
    payload,
  ).pipe(
    Effect.map((reply) => ({
      status: reply.status,
      body: reply.body,
      model: reply.headers["x-companion-model"] ?? null,
      signInAgain: reply.headers["x-reader-prework-rejection"] === "auth",
    })),
    Effect.mapError(() => offline),
    Effect.timeoutOrElse({
      duration: "3 minutes",
      orElse: () => Effect.fail(offline),
    }),
  );
  return { ...response, credential };
});

function parseErrorMessage(body: string): string | null {
  const trimmed = body.trim();
  if (!trimmed) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    const decoded = decodeErrorBody(parsed);
    if (Option.isSome(decoded) && decoded.value.error) {
      return decoded.value.error;
    }
  } catch {
    if (trimmed.length <= 240 && !trimmed.startsWith("<")) {
      return trimmed;
    }
  }
  return null;
}

export const postSiteEndpoint = (
  path: string,
  payload: unknown,
): Effect.Effect<
  { readonly text: string; readonly model: string | null },
  AccountApiError,
  AccountSessionHost
> =>
  Effect.gen(function* () {
    if (yield* loadDeviceOnly) return yield* deviceOnlyBlocked;
    const host = yield* AccountSessionHost;
    const binding = yield* host.currentBinding;
    if (Option.isNone(binding)) return yield* signedOut;
    const session = yield* host
      .sessionFor(binding.value.id)
      .pipe(Effect.mapError(() => signedOut));

    let response = yield* sendRequest(session, path, payload);
    if (response.status === 401 && response.signInAgain) {
      yield* session.invalidateToken(
        response.credential.scope,
        response.credential.token,
      );
      response = yield* sendRequest(session, path, payload);
    }

    if (response.status === 401 && response.signInAgain) {
      return yield* signedOut;
    }

    if (response.status !== 200) {
      const serverMessage = parseErrorMessage(response.body);
      return yield* serverMessage !== null
        ? new AccountApiError({ reason: "refused", message: serverMessage })
        : failed;
    }

    const text = response.body.trim();
    if (!text) return yield* emptyReply;
    return { text, model: response.model };
  });

type AttemptOutcome =
  | {
      readonly _tag: "Done";
      readonly text: string;
      readonly model: string | null;
    }
  | { readonly _tag: "Retry" };

let nextStreamRequest = 0;

const streamAttempt = (
  device: Native.Device,
  rawModule: PostStreamModule,
  url: string,
  token: Redacted.Redacted<string>,
  payload: unknown,
  queue: Queue.Queue<SiteStreamUpdate, AccountApiError | Cause.Done>,
): Effect.Effect<AttemptOutcome, AccountApiError> =>
  Effect.callback<AttemptOutcome, AccountApiError>((resume) => {
    nextStreamRequest += 1;
    const requestId = `post-stream-${nextStreamRequest}`;
    let status: number | undefined = undefined;
    let headers: Record<string, string> = {};
    let answer = "";
    let errorBody = "";
    let partial = false;
    let nativeDone = false;
    let detached = false;
    let settled = false;
    let off: (() => void) | undefined = undefined;

    const cleanup = () => {
      if (detached) return;
      detached = true;
      off?.();
      off = undefined;
      rawModule.removeListeners?.(1);
      if (!nativeDone) rawModule.cancelRequest(requestId);
    };

    const succeed = (outcome: AttemptOutcome) => {
      if (settled) return;
      settled = true;
      nativeDone = true;
      cleanup();
      resume(Effect.succeed(outcome));
    };

    const failWith = (error: AccountApiError) => {
      if (settled) return;
      settled = true;
      nativeDone = true;
      cleanup();
      resume(Effect.fail(error));
    };

    const model = () => headers["x-companion-model"] ?? null;

    const handleEvent = (raw: unknown) => {
      const decoded = decodePostStreamEvent(raw);
      if (Option.isNone(decoded)) return;
      const event = decoded.value;
      if (event.requestId !== requestId) return;
      switch (event.kind) {
        case "response":
          status = event.status;
          headers = event.headers;
          return;
        case "chunk":
          if (status === undefined) return;
          if (status === 200) {
            if (answer.length + event.text.length > POST_STREAM_MAX_BYTES) {
              cleanup();
              failWith(tooLarge);
              return;
            }
            answer += event.text;
            partial = answer.length > 0;
            if (partial) {
              Queue.offerUnsafe(queue, {
                _tag: "Progress",
                text: answer,
                model: model(),
              });
            }
          } else if (errorBody.length < MAX_ERROR_BODY) {
            errorBody += event.text.slice(0, MAX_ERROR_BODY - errorBody.length);
          }
          return;
        case "complete": {
          if (settled) return;
          nativeDone = true;
          cleanup();
          if (status === undefined) {
            failWith(offline);
            return;
          }
          if (
            status === 401 &&
            headers["x-reader-prework-rejection"] === "auth"
          ) {
            succeed({ _tag: "Retry" });
            return;
          }
          if (status !== 200) {
            const serverMessage = parseErrorMessage(errorBody);
            failWith(
              serverMessage !== null
                ? new AccountApiError({
                    reason: "refused",
                    message: serverMessage,
                  })
                : failed,
            );
            return;
          }
          const text = answer.trim();
          if (!text) {
            failWith(emptyReply);
            return;
          }
          succeed({ _tag: "Done", text, model: model() });
          return;
        }
        case "error": {
          if (settled) return;
          nativeDone = true;
          cleanup();
          if (event.code === "response_too_large") {
            failWith(tooLarge);
          } else if (partial) {
            failWith(interrupted);
          } else if (event.code === "network") {
            failWith(offline);
          } else {
            failWith(failed);
          }
          return;
        }
      }
    };

    rawModule.addListener?.(POST_STREAM_EVENT_NAME);
    off = device.on(POST_STREAM_EVENT_NAME, handleEvent);
    try {
      rawModule.startRequest(
        requestId,
        url,
        {
          Authorization: `Bearer ${Redacted.value(token)}`,
          "Content-Type": "application/json",
        },
        JSON.stringify(payload),
        POST_STREAM_MAX_BYTES,
      );
    } catch {
      nativeDone = true;
      cleanup();
      failWith(offline);
    }
    return Effect.sync(cleanup);
  });

const runStreamAttempts = (
  device: Native.Device,
  rawModule: PostStreamModule,
  session: AuthSessionInterface,
  path: string,
  payload: unknown,
  queue: Queue.Queue<SiteStreamUpdate, AccountApiError | Cause.Done>,
): Effect.Effect<void, AccountApiError> =>
  Effect.gen(function* () {
    let retried = false;
    for (;;) {
      const credential = yield* session
        .acquireToken()
        .pipe(
          Effect.mapError((error) =>
            error._tag === "Auth.Offline" ? offline : signedOut,
          ),
        );
      const { server } = yield* session.currentState;
      const outcome = yield* streamAttempt(
        device,
        rawModule,
        `${server.convexSiteUrl}${path}`,
        credential.token,
        payload,
        queue,
      );
      if (outcome._tag === "Retry") {
        if (retried) return yield* signedOut;
        retried = true;
        yield* session.invalidateToken(credential.scope, credential.token);
        continue;
      }
      Queue.offerUnsafe(queue, {
        _tag: "Answer",
        text: outcome.text,
        model: outcome.model,
      });
      Queue.endUnsafe(queue);
      return;
    }
  });

export const streamSiteEndpoint = (
  path: string,
  payload: unknown,
): Stream.Stream<SiteStreamUpdate, AccountApiError, AccountSessionHost> =>
  Stream.callback<SiteStreamUpdate, AccountApiError, AccountSessionHost>(
    (queue) =>
      Effect.gen(function* () {
        if (yield* loadDeviceOnly) return yield* deviceOnlyBlocked;
        const host = yield* AccountSessionHost;
        const device = yield* Native.Device;
        const rawModule: unknown =
          device.os === "ios"
            ? device.module(POST_STREAM_MODULE_NAME)
            : undefined;

        if (!isPostStreamModule(rawModule)) {
          yield* postSiteEndpoint(path, payload).pipe(
            Effect.provideService(AccountSessionHost, host),
            Effect.flatMap((reply) =>
              Effect.sync(() => {
                Queue.offerUnsafe(queue, {
                  _tag: "Answer",
                  text: reply.text,
                  model: reply.model,
                });
                Queue.endUnsafe(queue);
              }),
            ),
            Effect.catch((error: AccountApiError) =>
              Effect.sync(() => {
                Queue.failCauseUnsafe(queue, Cause.fail(error));
              }),
            ),
          );
          return;
        }

        const binding = yield* host.currentBinding;
        if (Option.isNone(binding)) return yield* signedOut;
        const session = yield* host
          .sessionFor(binding.value.id)
          .pipe(Effect.mapError(() => signedOut));
        yield* runStreamAttempts(
          device,
          rawModule,
          session,
          path,
          payload,
          queue,
        ).pipe(
          Effect.catch((error: AccountApiError) =>
            Effect.sync(() => {
              Queue.failCauseUnsafe(queue, Cause.fail(error));
            }),
          ),
        );
      }),
  );

export function extractCitedArticleIds(answer: string): ReadonlyArray<string> {
  const ids: Array<string> = [];
  const pattern = /\]\(\/read\/([A-Za-z0-9_-]+)[^)\s]*\)/g;
  for (const match of answer.matchAll(pattern)) {
    const id = match[1];
    if (id && !ids.includes(id)) {
      ids.push(id);
      if (ids.length >= 8) break;
    }
  }
  return ids;
}

export function formatAnswerText(answer: string): string {
  return answer.replace(/\[([^\]]+)\]\(\/read\/[A-Za-z0-9_-]+[^)\s]*\)/g, "$1");
}

export function splitParagraphs(content: string): ReadonlyArray<string> {
  return content
    .split(/\n\n+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .slice(0, 4000);
}

export function clipText(text: string, limit: number): string {
  return text.length > limit ? text.slice(0, limit) : text;
}
