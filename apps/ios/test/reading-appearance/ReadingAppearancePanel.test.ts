import { TestDevice } from "@effect/ui-native/testing";
import { expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { Locator, Play, Scene, Story, TestHost } from "effect/ui/testing";
import {
  DEFAULT_READING_APPEARANCE,
  ReadingSpacing,
} from "../../src/reader/appearance/ReadingAppearance";
import {
  ReadingAppearanceMessage,
  ReadingAppearancePanel,
} from "../../src/reader/appearance/ReadingAppearancePanel";
import {
  ParagraphTheme,
  ParagraphTypeface,
} from "../../src/reader/ParagraphView";

const control = (name: string) => Locator.testId(`reading-appearance-${name}`);
const preview = control("preview-paragraph");
const press = {
  locationX: 0,
  locationY: 0,
  pageX: 0,
  pageY: 0,
  timestamp: 0,
};

it.effect(
  "shows only supported controls and sends their values to the real paragraph preview",
  () =>
    Effect.gen(function* () {
      const scene = yield* Scene.make(ReadingAppearancePanel, {});
      const initialPreview = scene.get(preview);
      expect(initialPreview.tag).toBe("hosted:LyridParagraphView");
      expect(initialPreview.props).toMatchObject({
        theme: "auto",
        typeface: "serif",
        fontSize: 20,
        lineSpacing: 0.32,
        justified: false,
        indented: false,
        selectable: true,
        textVersion: 0,
        paragraphIndex: 0,
      });
      expect(initialPreview.props?.text).toContain("not a saved article");
      for (const theme of ParagraphTheme.literals) {
        scene.fire(control(theme), "press", press);
        expect(scene.get(preview).props?.theme).toBe(theme);
        for (const option of ParagraphTheme.literals) {
          expect(scene.get(control(option)).props?.accessibilityState).toEqual({
            selected: option === theme,
          });
        }
      }
      expect(scene.get(control("auto")).props?.accessibilityHint).toContain(
        "Follows",
      );
      for (const typeface of ParagraphTypeface.literals) {
        scene.fire(control(typeface), "press", press);
        expect(scene.get(preview).props?.typeface).toBe(typeface);
        expect(scene.get(control(typeface)).props?.accessibilityState).toEqual({
          selected: true,
        });
      }
      for (const [label, spacing] of [
        ["snug", 0.16],
        ["even", 0.32],
        ["airy", 0.5],
      ] as const) {
        scene.fire(control(label), "press", press);
        expect(scene.get(preview).props?.lineSpacing).toBe(spacing);
        expect(scene.get(control(label)).props?.accessibilityState).toEqual({
          selected: true,
        });
      }
      scene.fire(control("indented"), "press", press);
      expect(scene.get(preview).props?.indented).toBe(true);
      expect(scene.get(control("indented")).props?.accessibilityState).toEqual({
        selected: true,
      });
      scene.fire(control("spaced"), "press", press);
      expect(scene.get(preview).props?.indented).toBe(false);
      scene.fire(control("justify"), "press", press);
      expect(scene.get(control("justify")).props).toMatchObject({
        role: "switch",
        accessibilityLabel: "Justify text",
        accessibilityState: { checked: true },
      });
      expect(scene.get(preview).props?.justified).toBe(true);
      scene.fire(control("justify"), "press", press);
      expect(scene.get(preview).props?.justified).toBe(false);
      for (const unsupported of ["Book", "Legible", "Width", "Drop cap"]) {
        scene.expect(Locator.text(unsupported)).toBeAbsent();
      }
      scene.expectExact();
    }),
);

it.effect(
  "exposes size bounds and a theme-preserving reset without changing preview identity",
  () =>
    Effect.gen(function* () {
      const scene = yield* Scene.make(ReadingAppearancePanel, {});
      const original = scene.get(preview);
      scene.fire(control("night"), "press", press);
      scene.fire(control("sans"), "press", press);
      scene.fire(control("airy"), "press", press);
      scene.fire(control("indented"), "press", press);
      scene.fire(control("justify"), "press", press);
      for (let count = 0; count < 4; count += 1) {
        scene.fire(control("size--1"), "press", press);
      }
      expect(scene.get(preview).props?.fontSize).toBe(16);
      expect(scene.get(control("size--1")).props?.accessibilityState).toEqual({
        disabled: true,
      });
      expect(scene.get(control("size")).props?.accessibilityValue).toEqual({
        min: 80,
        max: 160,
        now: 80,
        text: "80 percent",
      });
      for (let count = 0; count < 16; count += 1) {
        scene.fire(control("size-1"), "press", press);
      }
      expect(scene.get(preview).props?.fontSize).toBe(32);
      expect(scene.get(control("size-1")).props?.accessibilityState).toEqual({
        disabled: true,
      });
      scene.fire(control("reset text settings"), "press", press);
      expect(scene.get(preview).props).toMatchObject({
        theme: "night",
        typeface: "serif",
        fontSize: 20,
        lineSpacing: 0.32,
        justified: false,
        indented: false,
      });
      for (const identity of [
        "storyId",
        "textVersion",
        "paragraphIndex",
        "text",
      ]) {
        expect(scene.get(preview).props?.[identity]).toEqual(
          original.props?.[identity],
        );
      }
      scene.expectExact();
    }),
);

it.effect(
  "owns independent ephemeral state and issues no commands for any appearance message",
  () =>
    Effect.gen(function* () {
      const first = yield* Story.make(ReadingAppearancePanel, {});
      const second = yield* Story.make(ReadingAppearancePanel, {});
      for (const theme of ParagraphTheme.literals) {
        first
          .send(ReadingAppearanceMessage.ThemeSelected({ theme }))
          .expectExact();
      }
      for (const typeface of ParagraphTypeface.literals) {
        first
          .send(ReadingAppearanceMessage.TypefaceSelected({ typeface }))
          .expectExact();
      }
      for (const spacing of ReadingSpacing.literals) {
        first
          .send(ReadingAppearanceMessage.SpacingSelected({ spacing }))
          .expectExact();
      }
      for (const direction of [-1, 1] as const) {
        first
          .send(ReadingAppearanceMessage.SizeStepped({ direction }))
          .expectExact();
      }
      first
        .send(
          ReadingAppearanceMessage.ParagraphStyleSelected({ indented: true }),
        )
        .expectExact()
        .send(ReadingAppearanceMessage.JustificationToggled())
        .expectExact()
        .send(
          ReadingAppearanceMessage.SystemAppearanceChanged({ scheme: "dark" }),
        )
        .expectExact();
      expect(second.model.appearance).toEqual(DEFAULT_READING_APPEARANCE);
      expect(second.model.systemScheme).toBe("light");
      first.send(ReadingAppearanceMessage.TextReset()).expectExact();
      expect(first.model.appearance.theme).toBe("ink");
      const reopened = yield* Story.make(ReadingAppearancePanel, {});
      expect(reopened.model.appearance).toEqual(DEFAULT_READING_APPEARANCE);
    }),
);

it.effect(
  "observes simulated system appearance without overriding it or requiring storage services",
  () =>
    Effect.gen(function* () {
      const device = yield* TestDevice.TestDevice;
      device.setColorScheme("dark");
      const play = yield* Play.make(ReadingAppearancePanel, {});
      yield* TestHost.settle;
      expect(play.root.model()?.systemScheme).toBe("dark");
      expect(play.root.get(preview).props?.theme).toBe("auto");
      yield* play.fire(control("sepia"), "press", press);
      device.setColorScheme("light");
      yield* TestHost.settle;
      expect(play.root.model()?.systemScheme).toBe("light");
      expect(play.root.get(preview).props?.theme).toBe("sepia");
      yield* play.fire(control("auto"), "press", press);
      expect(play.root.get(preview).props?.theme).toBe("auto");
      expect(
        device.log().filter((entry) => entry._tag === "SetColorScheme"),
      ).toEqual([]);
    }).pipe(
      Effect.provide(Layer.mergeAll(TestHost.layer(), TestDevice.layer("ios"))),
      Effect.scoped,
    ),
);
