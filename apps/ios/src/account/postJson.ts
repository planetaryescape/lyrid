import { NativeHttpClient } from "@effect/ui-native";
import { Effect, Redacted } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

/** Sends one signed-in JSON request. Any status is a success: the caller reads it. */
export const postJson = (
  url: string,
  token: Redacted.Redacted<string>,
  body: unknown,
) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const reply = yield* client.execute(
      HttpClientRequest.post(url).pipe(
        HttpClientRequest.setHeaders({
          Authorization: `Bearer ${Redacted.value(token)}`,
        }),
        HttpClientRequest.bodyText(JSON.stringify(body), "application/json"),
      ),
    );
    return {
      status: reply.status,
      headers: reply.headers,
      body: yield* reply.text,
    };
  }).pipe(Effect.provide(NativeHttpClient.layer));
