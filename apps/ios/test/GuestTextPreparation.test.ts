import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Native } from "@effect/ui-native";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Redacted, Result, Schema } from "effect";
import {
  GuestTextDraft,
  GuestTextPreparation,
  PreparedGuestText,
} from "../src/intake/GuestTextPreparation";
import { NativeGuestTextPreparationLive } from "../src/intake/NativeGuestTextPreparation";

const nativeLayer = (module: unknown, os = "ios") =>
  NativeGuestTextPreparationLive.pipe(
    Layer.provide(
      Layer.succeed(Native.Device, {
        os,
        module: (name) =>
          name === "LyridGuestTextPreparation" ? module : undefined,
        on: () => () => {},
        blur() {},
        color: (value) => value,
      }),
    ),
  );

const draft = Redacted.make({
  title: "Private title",
  text: "Private passage",
});
const prepare = (input: Redacted.Redacted<GuestTextDraft> = draft) =>
  Effect.flatMap(GuestTextPreparation, (service) => service.prepare(input));
const decode = Schema.decodeSync(
  Schema.fromJsonString(Schema.Array(Schema.NullOr(PreparedGuestText))),
);
const preparedUtf8 = (prepared: PreparedGuestText | null | undefined) =>
  prepared &&
  [prepared.title, ...prepared.paragraphs].map((text) =>
    Buffer.from(text, "utf8"),
  );

describe("private guest text preparation", () => {
  it.effect("passes text unchanged and keeps the prepared result private", () =>
    Effect.gen(function* () {
      const input = Object.freeze({
        title: " \u0085Title ",
        text: " A\r\n B ",
      });
      const result = yield* prepare(Redacted.make(input)).pipe(
        Effect.provide(
          nativeLayer({
            async prepareText(title: string, text: string) {
              expect({ title, text }).toEqual(input);
              return { title: "Title", paragraphs: ["A", "B"] };
            },
          }),
        ),
      );
      expect(Redacted.value(result)).toEqual({
        title: "Title",
        paragraphs: ["A", "B"],
      });
      expect(JSON.stringify(result)).not.toContain("Title");
      expect(JSON.stringify(draft)).not.toContain("Private");
    }),
  );

  it.effect(
    "returns only finite failures without native payloads or causes",
    () =>
      Effect.gen(function* () {
        for (const [reply, reason] of [
          [null, "empty"],
          [{ title: "", paragraphs: ["Private passage"] }, "invalid_response"],
          [{ title: "Private title", paragraphs: [] }, "invalid_response"],
          [{ title: "Private title", paragraphs: [""] }, "invalid_response"],
          [
            { title: "Private title", paragraphs: ["ok"], extra: "Private" },
            "invalid_response",
          ],
        ]) {
          const error = yield* prepare().pipe(
            Effect.provide(
              nativeLayer({
                async prepareText() {
                  return reply;
                },
              }),
            ),
            Effect.flip,
          );
          expect(error.reason).toBe(reason);
          expect(JSON.stringify(error)).not.toContain("Private");
        }
        const error = yield* prepare().pipe(
          Effect.provide(
            nativeLayer({
              async prepareText() {
                throw new Error("Private passage");
              },
            }),
          ),
          Effect.flip,
        );
        expect(error.reason).toBe("failed");
        expect(JSON.stringify(error)).not.toContain("Private");
      }),
  );

  it.effect("does not fall back when the iOS module is unavailable", () =>
    Effect.gen(function* () {
      for (const layer of [
        nativeLayer(undefined),
        nativeLayer({}, "android"),
      ]) {
        const error = yield* prepare().pipe(Effect.provide(layer), Effect.flip);
        expect(error.reason).toBe("unavailable");
      }
    }),
  );

  it.live.skipIf(process.env.GUEST_TEXT_FOUNDATION !== "1")(
    "matches exact UTF-8 from the actual Foundation reference through the native adapter",
    () =>
      Effect.gen(function* () {
        const directory = mkdtempSync(join(tmpdir(), "lyrid-175-text-"));
        try {
          const library = readFileSync("Desk/Library.swift", "utf8");
          const signIn = readFileSync("Desk/SignIn.swift", "utf8");
          const article = readFileSync("Desk/ArticleDraft.swift", "utf8");
          const split = library.match(
            /  static func split\(_ text: String\) -> \[String\] \{[\s\S]*?\n  \}/,
          )?.[0];
          const trimmed = signIn.match(/  var trimmed: String \{[^\n]+\}/)?.[0];
          const preparation = article.match(
            /        let lines = Story\.split\(content\)[\s\S]*?        let name = [^\n]+/,
          )?.[0];
          expect(split).toBeDefined();
          expect(trimmed).toBeDefined();
          expect(preparation).toBeDefined();
          const reference = join(directory, "Reference.swift");
          writeFileSync(
            reference,
            `import Foundation
struct Story {
${split}
}
extension String {
${trimmed}
}
enum ReaderError: Error { case empty }
enum GuestTextPreparation {
  struct Prepared: Codable {
    let title: String
    let paragraphs: [String]
  }
  static func prepare(title: String, text: String) -> Prepared? {
    let content = text.trimmed
    do {
${preparation}
      return Prepared(title: name, paragraphs: lines)
    } catch { return nil }
  }
}
`,
          );
          const runner = "test/fixtures/guest-text/main.swift";
          const native = join(directory, "native");
          const oracle = join(directory, "reference");
          for (const { source, output } of [
            { source: "Effect/GuestTextPreparation.swift", output: native },
            { source: reference, output: oracle },
          ]) {
            execFileSync("swiftc", [
              "-module-cache-path",
              join(directory, "modules"),
              source,
              runner,
              "-o",
              output,
            ]);
          }
          const drafts: ReadonlyArray<GuestTextDraft> = [
            { title: "Only a title", text: "" },
            { title: "", text: "\u0085\u00a0\t\r\n\u2028\u2029" },
            {
              title: " \u0085Title\u2029 ",
              text: "  First \r\n\tSecond\t\r\n\r\nThird  ",
            },
            {
              title: "",
              text: "A\nB\rC\r\nD\u000bE\u000cF\u0085G\u2028H\u2029I",
            },
            { title: "", text: "One  two\tthree\n\n Four " },
            { title: "", text: "\ufeffByte order mark\ufeff" },
            { title: "", text: "\u200bZero width space\u200b" },
            { title: "", text: "https://synthetic.invalid/plain-text" },
            { title: "", text: "<b>Plain text, not HTML</b>" },
            { title: "T".repeat(80), text: "Body" },
            ...[
              "e\u0301",
              "👩🏽‍🚀",
              "🇿🇼",
              "1️⃣",
              "👨‍👩‍👧‍👦",
              "क्‍ष",
              "\u1100\u1161\u11a8",
            ].flatMap((grapheme) =>
              [64, 65, 66].map((count) => ({
                title: "\u0085\t",
                text: grapheme.repeat(count) + " trailing",
              })),
            ),
            ...[
              "\u0009",
              "\u0020",
              "\u0085",
              "\u00a0",
              "\u1680",
              "\u2000",
              "\u2007",
              "\u202f",
              "\u205f",
              "\u3000",
            ].map((space) => ({
              title: space + "Title" + space,
              text: space + "A" + space + "\n" + space + "B" + space,
            })),
            ...[
              "\n",
              "\r",
              "\r\n",
              "\v",
              "\f",
              "\u0085",
              "\u2028",
              "\u2029",
            ].flatMap((separator) =>
              [
                "",
                "\u0301",
                " \u0301",
                "\u0301 ",
                "\t",
                "\u0085",
                "\u200b",
                "\ufeff",
              ].map((edge) => ({
                title: "",
                text: `A${edge}${separator}${edge}B`,
              })),
            ),
            { title: "", text: "A\r\u0301\nB\r\n\u0301 C\u2028\u0301D" },
            { title: " e\u0301 ", text: " \r\n\u0301 \r\n\u0301A \n\u0301 " },
            { title: "", text: "\u200b\u00a0A\u00a0\u200b\n\u200b\tB\t\u200b" },
            { title: "", text: "A" + "\n".repeat(4096) + "B" },
            { title: "", text: "A" + " \t\r\n\u2028\u2029".repeat(1024) + "B" },
            { title: "", text: " \t\r\n".repeat(1024) },
            { title: "", text: "e" + "\u0301".repeat(1024) + "\nB" },
          ];
          const expected = decode(
            execFileSync(oracle, {
              input: JSON.stringify(drafts),
              encoding: "utf8",
            }),
          );
          expect(expected).toHaveLength(drafts.length);
          expect(expected[0]).toBeNull();
          expect(expected[1]).toBeNull();
          expect(expected[2]).toEqual({
            title: "Title",
            paragraphs: ["First", "Second", "Third"],
          });
          expect(expected[3]?.paragraphs).toEqual([
            "A",
            "B",
            "C",
            "D",
            "E",
            "F",
            "G",
            "H",
            "I",
          ]);
          expect(expected[4]?.paragraphs).toEqual(["One  two\tthree", "Four"]);
          expect(expected[9]?.title).toBe("T".repeat(80));
          for (const [index, input] of drafts.entries()) {
            const result = yield* prepare(Redacted.make(input)).pipe(
              Effect.provide(
                nativeLayer({
                  async prepareText(
                    title: string,
                    text: string,
                  ): Promise<unknown> {
                    const replies = decode(
                      execFileSync(native, {
                        input: JSON.stringify([{ title, text }]),
                        encoding: "utf8",
                      }),
                    );
                    return replies[0];
                  },
                }),
              ),
              Effect.result,
            );
            Result.match(result, {
              onFailure: (error) => {
                expect(error.reason).toBe("empty");
                expect(expected[index]).toBeNull();
              },
              onSuccess: (prepared) =>
                expect(preparedUtf8(Redacted.value(prepared))).toEqual(
                  preparedUtf8(expected[index]),
                ),
            });
          }
        } finally {
          rmSync(directory, { recursive: true, force: true });
        }
      }),
    30_000,
  );
});
