import { Native } from "@effect/ui-native";
import { expect, it } from "@effect/vitest";
import { Effect, Layer, Redacted } from "effect";
import { postJson } from "../src/account/postJson";

const asked: Array<string> = [];

const device = (post: object | undefined) =>
  Layer.succeed(Native.Device, {
    os: "ios",
    module: (name) => {
      asked.push(name);
      return name === "LyridPost" ? post : undefined;
    },
    on: () => () => {},
    blur() {},
    color: (value) => value,
  });

const send = postJson(
  "https://server.example.test/api/query",
  Redacted.make("secret"),
  {},
);

it.effect("sends the token only through the redirect-refusing module", () =>
  Effect.gen(function* () {
    const reply = yield* send.pipe(
      Effect.provide(
        device({
          send: () => Promise.resolve({ status: 307, headers: {}, body: "" }),
          cancel: () => {},
        }),
      ),
    );
    expect(reply.status).toBe(307);

    asked.length = 0;
    yield* send.pipe(Effect.provide(device(undefined)), Effect.flip);
    expect(asked).toEqual(["LyridPost"]);
  }),
);
