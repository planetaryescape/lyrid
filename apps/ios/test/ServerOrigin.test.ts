import { describe, expect, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import {
  DEFAULT_SERVER_ORIGIN,
  InvalidServerOrigin,
  localReaderKey,
  parseEnteredServerOrigin,
  parseSafeBackendOrigin,
  parseSameOriginAuthBaseUrl,
  parseServerOrigin,
  remoteReaderKey,
  sessionContainerKey,
  supportsNativePasskey,
} from "../src/discovery/ServerOrigin";

describe("ServerOrigin", () => {
  it.effect("normalizes hosted, self-hosted, IPv6, and loopback origins", () =>
    Effect.gen(function* () {
      expect(DEFAULT_SERVER_ORIGIN).toBe("https://reader.bhekani.com");
      expect(yield* parseServerOrigin(" https://READ.example.org:443/ ")).toBe(
        "https://read.example.org",
      );
      expect(yield* parseEnteredServerOrigin(" READ.Example.org:8443/ ")).toBe(
        "https://read.example.org:8443",
      );
      expect(yield* parseEnteredServerOrigin("read.example.org")).toBe(
        "https://read.example.org",
      );
      expect(yield* parseEnteredServerOrigin("https://[::1]:9443")).toBe(
        "https://[::1]:9443",
      );
      expect(yield* parseEnteredServerOrigin("http://localhost:3107")).toBe(
        "http://localhost:3107",
      );
      expect(yield* parseServerOrigin("http://127.0.0.1:34999/")).toBe(
        "http://127.0.0.1:34999",
      );
      expect(yield* parseServerOrigin("https://lyrid.localhost")).toBe(
        "https://lyrid.localhost",
      );
    }),
  );

  it.effect(
    "rejects unsafe, plaintext remote, and Convex origins without leaking input",
    () =>
      Effect.gen(function* () {
        for (const candidate of [
          "",
          "http://read.example.org",
          "http://192.168.1.25:3000",
          "ftp://read.example.org",
          "file:///private",
          "javascript:alert(1)",
          "https://read.example.org:0",
          "https://read.example.org:65536",
          "https://read.example.org:",
          "https://[::1]:",
          "https://*.example.org",
          "https://read.convex.site",
          "https://read.convex.cloud",
          "https://read.example.org/..",
          "https://read.example.org/path",
          "https://user@read.example.org",
          "https://read.example.org?q=1",
          "https://read.example.org#invite=fake",
          "https://a.example.org\\@b.example.org",
          "https://read%2eexample.org",
          "example.org",
        ]) {
          const error = yield* Effect.flip(parseServerOrigin(candidate));
          expect(error).toEqual(new InvalidServerOrigin());
          expect(JSON.stringify(error)).not.toContain("example");
        }

        for (const candidate of [
          "not a website",
          "broken",
          "reader.convex.cloud",
          "//example.org",
          "user@reader.example.org",
        ]) {
          expect(
            yield* Effect.flip(parseEnteredServerOrigin(candidate)),
          ).toEqual(new InvalidServerOrigin());
        }
      }),
  );

  it.effect(
    "isolates reader keys, ports, session containers, and associated passkey domains",
    () =>
      Effect.gen(function* () {
        const standard = yield* parseServerOrigin("https://read.example.org");
        const customPort = yield* parseServerOrigin(
          "https://read.example.org:8443",
        );
        const sub = yield* parseServerOrigin("https://alice.lyrid.example.org");

        expect(localReaderKey(DEFAULT_SERVER_ORIGIN, "default_user")).toBe(
          "default_user",
        );
        expect(localReaderKey(standard, "default_user")).toBe(
          "https://read.example.org|default_user",
        );
        expect(
          remoteReaderKey(standard, localReaderKey(standard, "default_user")),
        ).toEqual(Option.some("default_user"));
        expect(
          remoteReaderKey(
            DEFAULT_SERVER_ORIGIN,
            localReaderKey(standard, "default_user"),
          ),
        ).toEqual(Option.none());
        expect(
          remoteReaderKey(customPort, localReaderKey(standard, "reader")),
        ).toEqual(Option.none());
        expect(sessionContainerKey(standard)).not.toBe(
          sessionContainerKey(customPort),
        );

        expect(
          supportsNativePasskey(DEFAULT_SERVER_ORIGIN, ["reader.bhekani.com"]),
        ).toBe(true);
        expect(
          supportsNativePasskey(standard, ["read.example.org?mode=developer"]),
        ).toBe(true);
        expect(supportsNativePasskey(sub, ["*.lyrid.example.org"])).toBe(true);
        expect(supportsNativePasskey(customPort, ["read.example.org"])).toBe(
          false,
        );
      }),
  );

  it.effect(
    "enforces same-origin auth and TLS/loopback policy for discovered endpoints",
    () =>
      Effect.gen(function* () {
        const remote = yield* parseServerOrigin("https://read.example.org");
        const portless = yield* parseServerOrigin("https://lyrid.localhost");

        expect(
          parseSameOriginAuthBaseUrl(
            remote,
            "https://read.example.org/api/auth/",
          ),
        ).toEqual(Option.some("https://read.example.org/api/auth"));
        expect(
          parseSameOriginAuthBaseUrl(remote, "https://other.example/api/auth"),
        ).toEqual(Option.none());
        expect(
          parseSameOriginAuthBaseUrl(
            remote,
            "https://read.example.org/api/../auth",
          ),
        ).toEqual(Option.none());

        expect(
          parseSafeBackendOrigin(remote, "https://demo.convex.cloud/"),
        ).toEqual(Option.some("https://demo.convex.cloud"));
        expect(parseSafeBackendOrigin(remote, "http://127.0.0.1:3210")).toEqual(
          Option.none(),
        );
        expect(
          parseSafeBackendOrigin(remote, "https://localhost:3210"),
        ).toEqual(Option.none());
        expect(
          parseSafeBackendOrigin(portless, "http://127.0.0.1:3210"),
        ).toEqual(Option.some("http://127.0.0.1:3210"));
        expect(
          parseSafeBackendOrigin(portless, "http://demo.convex.cloud"),
        ).toEqual(Option.none());
      }),
  );
});
