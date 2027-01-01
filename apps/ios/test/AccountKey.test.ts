import { describe, expect, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import {
  DEFAULT_SERVER_ORIGIN,
  parseEnteredServerOrigin,
  parseServerOrigin,
} from "../src/discovery/ServerOrigin";
import { ReaderId } from "../src/identity/ReaderModels";
import { localAccountKey, remoteReaderId } from "../src/library/AccountKey";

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
          const local = localAccountKey(origin, readerId);
          expect(local).toBe(expected);
          expect(remoteReaderId(origin, local)).toEqual(Option.some(readerId));
        }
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

        const customKey = localAccountKey(custom, DEFAULT_USER);
        const rejected = [
          [other, customKey],
          [DEFAULT_SERVER_ORIGIN, customKey],
          [custom, DEFAULT_USER],
          [customPort, localAccountKey(custom, READER)],
          [custom, localAccountKey(customPort, READER)],
          [DEFAULT_SERVER_ORIGIN, localAccountKey(hostedPort, READER)],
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
