import { describe, expect, it } from "@effect/vitest";
import { Effect, Option, Result } from "effect";
import {
  DEFAULT_SERVER_ORIGIN,
  parseEnteredServerOrigin,
  parseServerOrigin,
} from "../src/discovery/ServerOrigin";
import { ReaderId } from "../src/identity/ReaderModels";
import {
  InvalidLocalAccountKey,
  localAccountKey,
  remoteReaderId,
} from "../src/library/AccountKey";

const DEFAULT_USER = ReaderId.make("default_user");
const READER = ReaderId.make("reader");

describe("AccountKey", () => {
  it.effect(
    "matches Swift ReaderServer.localKey and remoteKey across hosted, custom, port, and loopback servers",
    () =>
      Effect.gen(function* () {
        const custom = yield* parseServerOrigin(
          " https://READ.example.org:443/ ",
        );
        const customPort = yield* parseEnteredServerOrigin(
          " READ.Example.org:8443/ ",
        );
        const hostedPort = yield* parseServerOrigin(
          "https://reader.bhekani.com:8443",
        );
        const loopback = yield* parseServerOrigin("http://localhost:3107");
        const pipeReader = ReaderId.make("reader|part");

        const cases = [
          [DEFAULT_SERVER_ORIGIN, DEFAULT_USER, "default_user"],
          [custom, DEFAULT_USER, "https://read.example.org|default_user"],
          [customPort, READER, "https://read.example.org:8443|reader"],
          [hostedPort, READER, "https://reader.bhekani.com:8443|reader"],
          [loopback, READER, "http://localhost:3107|reader"],
          [custom, pipeReader, "https://read.example.org|reader|part"],
        ] as const;

        for (const [origin, readerId, expected] of cases) {
          const result = localAccountKey(origin, readerId);
          expect(result).toEqual(Result.succeed(expected));
          expect(remoteReaderId(origin, Result.getOrThrow(result))).toEqual(
            Option.some(readerId),
          );
        }
      }),
  );

  it.effect(
    "rejects hosted reader IDs containing | so they cannot alias self-hosted keys or break round-trips",
    () =>
      Effect.gen(function* () {
        const custom = yield* parseServerOrigin("https://read.example.org");
        const selfHostedKey = Result.getOrThrow(
          localAccountKey(custom, READER),
        );

        for (const ambiguous of [
          ReaderId.make(selfHostedKey),
          ReaderId.make(`${DEFAULT_SERVER_ORIGIN}|default_user`),
          ReaderId.make("|leading"),
          ReaderId.make("trailing|"),
        ]) {
          const rejected = localAccountKey(DEFAULT_SERVER_ORIGIN, ambiguous);
          expect(rejected).toEqual(Result.fail(new InvalidLocalAccountKey()));
          expect(JSON.stringify(rejected)).not.toContain(ambiguous);
        }

        expect(remoteReaderId(DEFAULT_SERVER_ORIGIN, selfHostedKey)).toEqual(
          Option.none(),
        );
      }),
  );

  it.effect(
    "isolates accounts across servers and ports and rejects empty or malformed keys",
    () =>
      Effect.gen(function* () {
        const custom = yield* parseServerOrigin("https://read.example.org");
        const other = yield* parseServerOrigin("https://other.example.org");
        const customPort = yield* parseServerOrigin(
          "https://read.example.org:8443",
        );
        const hostedPort = yield* parseServerOrigin(
          "https://reader.bhekani.com:8443",
        );

        const customKey = Result.getOrThrow(
          localAccountKey(custom, DEFAULT_USER),
        );
        const rejected = [
          [other, customKey],
          [DEFAULT_SERVER_ORIGIN, customKey],
          [custom, DEFAULT_USER],
          [custom, "https://read.example.org.evil.com|reader"],
          [customPort, Result.getOrThrow(localAccountKey(custom, READER))],
          [custom, Result.getOrThrow(localAccountKey(customPort, READER))],
          [
            DEFAULT_SERVER_ORIGIN,
            Result.getOrThrow(localAccountKey(hostedPort, READER)),
          ],
          [DEFAULT_SERVER_ORIGIN, `${DEFAULT_SERVER_ORIGIN}|default_user`],
          [DEFAULT_SERVER_ORIGIN, "a|b"],
          [DEFAULT_SERVER_ORIGIN, ""],
          [custom, `${custom}|`],
        ] as const;

        for (const [origin, accountId] of rejected) {
          expect(remoteReaderId(origin, accountId)).toEqual(Option.none());
        }
      }),
  );
});
