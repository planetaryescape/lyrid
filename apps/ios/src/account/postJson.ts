import { Native } from "@effect/ui-native";
import { Effect, Redacted, Schema } from "effect";

interface PostModule {
  readonly send: (
    requestId: string,
    url: string,
    headers: Readonly<Record<string, string>>,
    body: string,
  ) => Promise<unknown>;
  readonly cancel: (requestId: string) => void;
}

const isPostModule = (value: unknown): value is PostModule =>
  typeof value === "object" &&
  value !== null &&
  "send" in value &&
  typeof value.send === "function" &&
  "cancel" in value &&
  typeof value.cancel === "function";

const decodeReply = Schema.decodeUnknownEffect(
  Schema.Struct({
    status: Schema.Finite,
    headers: Schema.Record(Schema.String, Schema.String),
    body: Schema.String,
  }),
);

let nextRequestId = 0;

/**
 * Sends one signed-in JSON request. Any status is a success: the caller reads it.
 * React Native's networking follows redirects with the token, so this never uses it.
 */
export const postJson = Effect.fnUntraced(function* (
  url: string,
  token: Redacted.Redacted<string>,
  body: unknown,
) {
  const native: unknown = (yield* Native.Device).module("LyridPost");
  if (!isPostModule(native))
    return yield* Effect.fail("LyridPost is unavailable");
  nextRequestId += 1;
  const requestId = `post-${nextRequestId}`;
  const reply = yield* Effect.tryPromise({
    try: () =>
      native.send(
        requestId,
        url,
        {
          Authorization: `Bearer ${Redacted.value(token)}`,
          "Content-Type": "application/json",
        },
        JSON.stringify(body),
      ),
    catch: () => "LyridPost could not send the request",
  }).pipe(
    Effect.onInterrupt(() => Effect.sync(() => native.cancel(requestId))),
  );
  return yield* decodeReply(reply);
});
