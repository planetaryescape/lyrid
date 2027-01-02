import { Native } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import {
  encodeGlance,
  glanceFromArticle,
  publishGlance,
  readGlance,
} from "../src/app/Glance";
import type { LoadedArticle } from "../src/features/article/ArticleData";
import type { TextBlock } from "../src/features/article/ArticleContent";

const paragraph = (index: number, text: string): TextBlock => ({
  kind: "text",
  index,
  text,
  look: { block: { _tag: "body" }, spans: [], before: [], after: [] },
});

const article = (blocks: ReadonlyArray<TextBlock>): LoadedArticle => ({
  title: "  The unmarked bridge  ",
  author: "Ada",
  url: null,
  source: "Journal",
  minutes: null,
  blocks,
  unitIndex: null,
  unitKey: null,
  unitCount: 0,
  unitTitle: null,
  chapters: [],
  finished: false,
  loved: false,
  saved: false,
  marks: [],
  notes: [],
  threads: [],
  remarks: [],
  resumeAt: 0,
  percent: 0,
  visitId: "visit",
  startedAt: 0,
  offline: false,
  scripture: false,
});

function device(module: unknown) {
  const base = TestDevice.layer("ios");
  return Layer.effect(
    Native.Device,
    Effect.map(Native.Device, (device): Native.Device => ({
      os: device.os,
      on: device.on,
      blur: device.blur,
      color: device.color,
      module: (name): unknown =>
        name === "LyridGlance" ? module : device.module(name),
    })),
  ).pipe(Layer.provideMerge(base));
}

describe("Glance", () => {
  it("builds the widget piece from the reading place", () => {
    const words = Array.from({ length: 210 }, () => "word").join(" ");
    const glance = glanceFromArticle(
      "article-1",
      {
        ...article([
          paragraph(0, "Opening words"),
          paragraph(1, words),
          paragraph(2, words),
        ]),
        title: "T".repeat(165),
        source: "S".repeat(85),
      },
      1,
    );
    expect(glance.current).toEqual({
      id: "article-1",
      title: "T".repeat(160),
      source: "S".repeat(80),
      minutes: 2,
      progress: 0.34,
    });
    expect(glanceFromArticle("empty", article([]), 0)).toEqual({
      current: null,
    });
  });

  it.effect("reads, writes and refreshes widgets once per change", () => {
    const calls = {
      saved: null as string | null,
      writes: [] as Array<string>,
      refreshes: 0,
    };
    const glanceModule = {
      async readGlance() {
        return calls.saved;
      },
      async writeGlance(json: string) {
        calls.saved = json;
        calls.writes.push(json);
        return { version: 1, kind: "saved" };
      },
      async refreshWidgets() {
        calls.refreshes += 1;
        return { version: 1, kind: "refreshed" };
      },
    };
    const glance = {
      current: {
        id: "article-1",
        title: "The unmarked bridge",
        source: "Journal",
        minutes: 2,
        progress: 0.34,
      },
    };
    return Effect.gen(function* () {
      yield* publishGlance(glance);
      yield* publishGlance(glance);
      const native = yield* Native.Device;
      expect(yield* readGlance(native)).toBe(encodeGlance(glance));
      expect(calls.writes).toEqual([encodeGlance(glance)]);
      expect(calls.refreshes).toBe(1);
    }).pipe(Effect.provide(device(glanceModule)));
  });
});
