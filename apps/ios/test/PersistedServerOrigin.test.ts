import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { PersistedServerOrigin } from "../src/discovery/PersistedServerOrigin";
import { ServerOrigin } from "../src/discovery/ServerOrigin";

describe("PersistedServerOrigin", () => {
  it.effect(
    "round trips canonical HTTPS origins supported by native storage",
    () =>
      Effect.gen(function* () {
        for (const candidate of [
          "https://read.example.org",
          "https://read.example.org:8443",
          "https://read.example.org:1",
          "https://read.example.org:65535",
          "https://localhost",
          "https://127.0.0.1:9443",
          "https://[::1]:9443",
          "https://[fd00::1]",
          "https://[2001:db8::1:0:0:1]",
          "https://[::ffff:7f00:1]",
          "https://xn--bcher-kva.example",
          "https://my_reader.example",
        ]) {
          const origin = yield* Schema.decodeEffect(PersistedServerOrigin)(
            candidate,
          );
          expect(
            yield* Schema.encodeEffect(PersistedServerOrigin)(origin),
          ).toBe(candidate);
        }
      }),
  );

  it("accepts only the host punctuation shared with strict Foundation URLs", () => {
    for (const character of "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~") {
      expect(
        Schema.is(PersistedServerOrigin)(`https://a${character}b.example`),
      ).toBe("!$&'()+,-.;=_~".includes(character));
    }
  });

  it("does not narrow discovery punctuation or HTTP loopback origins", () => {
    for (const candidate of [
      'https://a"b.example',
      "https://a`b.example",
      "https://a{b.example",
      "https://a}b.example",
      "http://localhost:3107",
      "http://127.0.0.1:34999",
      "http://[::1]:3107",
    ]) {
      expect(Schema.is(ServerOrigin)(candidate)).toBe(true);
      expect(Schema.is(PersistedServerOrigin)(candidate)).toBe(false);
    }
  });

  it("rejects aliases, extra components and nonserver origins without normalizing", () => {
    for (const candidate of [
      "",
      "read.example.org",
      "http://read.example.org",
      "HTTPS://read.example.org",
      "https://READ.example.org",
      "https://read.example.org/",
      "https://read.example.org/api/auth",
      "https://read.example.org?token=fixture",
      "https://read.example.org#fragment",
      "https://user:fixture@read.example.org",
      "https://read.example.org:",
      "https://read.example.org:443",
      "https://read.example.org:0444",
      "https://read.example.org:0",
      "https://read.example.org:65536",
      " https://read.example.org",
      "https://read.example.org\n",
      "https://read.example.org\\path",
      "https://read%2eexample.org",
      "https://.example.org",
      "https://example.org.",
      "https://read..example.org",
      "https://*.example.org",
      "https://fixture.convex.cloud",
      "https://fixture.convex.site",
      "https://bücher.example",
      "https://127.1",
      "https://2130706433",
      "https://0x7f000001",
      "https://0177.0.0.1",
      "https://example.123",
      "https://[0:0:0:0:0:0:0:1]",
      "https://[::ffff:127.0.0.1]",
      "https://[FD00::1]",
      `https://${"x".repeat(2049)}`,
      null,
      { serverOrigin: "https://read.example.org" },
    ]) {
      expect(Schema.is(PersistedServerOrigin)(candidate)).toBe(false);
    }
  });
});
