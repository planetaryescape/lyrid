import { TestDevice } from "@effect/ui-native/testing";
import { expect, it } from "@effect/vitest";
import { Effect, Layer, Schema } from "effect";
import { Locator, Play, Scene, Story, TestHost } from "effect/ui/testing";
import {
  DEFAULT_READING_APPEARANCE,
  ReadingAppearance,
  ReadingSpacing,
} from "../../src/reader/appearance/ReadingAppearance";
import {
  ReadingAppearanceEvents,
  ReadingAppearanceMessage,
  ReadingAppearancePanel,
} from "../../src/reader/appearance/ReadingAppearancePanel";
import {
  ParagraphTheme,
  ParagraphTypeface,
} from "../../src/reader/ParagraphView";

const control = (name: string) => Locator.testId(`reading-appearance-${name}`);
const preview = control("preview-paragraph");
const changed = (appearance: ReadingAppearance) =>
  ReadingAppearanceEvents.Changed({ appearance });
const press = {
  locationX: 0,
  locationY: 0,
  pageX: 0,
  pageY: 0,
  timestamp: 0,
};

function choose(
  scene: Pick<
    Effect.Success<ReturnType<typeof makeScene>>,
    "fire" | "get" | "emitted"
  >,
  name: string,
) {
  scene.fire(control(name), "press", press);
  const shown = scene.get(preview).props ?? {};
  scene.emitted(
    changed(
      Schema.decodeUnknownSync(ReadingAppearance)({
        theme: shown.theme,
        typeface: shown.typeface,
        sizeStep: shown.fontSize,
        spacing: shown.lineSpacing,
        justified: shown.justified,
        indented: shown.indented,
      }),
    ),
  );
}

const makeScene = () => Scene.make(ReadingAppearancePanel, {});

it.effect(
  "shows only supported controls and sends their values to the real paragraph preview",
  () =>
    Effect.gen(function* () {
      const scene = yield* makeScene();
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
        choose(scene, theme);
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
        choose(scene, typeface);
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
        choose(scene, label);
        expect(scene.get(preview).props?.lineSpacing).toBe(spacing);
        expect(scene.get(control(label)).props?.accessibilityState).toEqual({
          selected: true,
        });
      }
      choose(scene, "indented");
      expect(scene.get(preview).props?.indented).toBe(true);
      expect(scene.get(control("indented")).props?.accessibilityState).toEqual({
        selected: true,
      });
      choose(scene, "spaced");
      expect(scene.get(preview).props?.indented).toBe(false);
      choose(scene, "justify");
      expect(scene.get(control("justify")).props).toMatchObject({
        role: "switch",
        accessibilityLabel: "Justify text",
        accessibilityState: { checked: true },
      });
      expect(scene.get(preview).props?.justified).toBe(true);
      choose(scene, "justify");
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
      const scene = yield* makeScene();
      const original = scene.get(preview);
      choose(scene, "night");
      choose(scene, "sans");
      choose(scene, "airy");
      choose(scene, "indented");
      choose(scene, "justify");
      for (let count = 0; count < 4; count += 1) {
        choose(scene, "size--1");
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
        choose(scene, "size-1");
      }
      expect(scene.get(preview).props?.fontSize).toBe(32);
      expect(scene.get(control("size-1")).props?.accessibilityState).toEqual({
        disabled: true,
      });
      choose(scene, "reset text settings");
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
  "owns independent ephemeral state and reports each change to its host",
  () =>
    Effect.gen(function* () {
      const first = yield* Story.make(ReadingAppearancePanel, {});
      const second = yield* Story.make(ReadingAppearancePanel, {});
      for (const message of [
        ...ParagraphTheme.literals.map((theme) =>
          ReadingAppearanceMessage.ThemeSelected({ theme }),
        ),
        ...ParagraphTypeface.literals.map((typeface) =>
          ReadingAppearanceMessage.TypefaceSelected({ typeface }),
        ),
        ...ReadingSpacing.literals.map((spacing) =>
          ReadingAppearanceMessage.SpacingSelected({ spacing }),
        ),
        ...([-1, 1] as const).map((direction) =>
          ReadingAppearanceMessage.SizeStepped({ direction }),
        ),
        ReadingAppearanceMessage.ParagraphStyleSelected({ indented: true }),
        ReadingAppearanceMessage.JustificationToggled(),
      ]) {
        first.send(message);
        first.emitted(changed(first.model.appearance)).expectExact();
      }
      first
        .send(
          ReadingAppearanceMessage.SystemAppearanceChanged({ scheme: "dark" }),
        )
        .expectExact();
      expect(second.model.appearance).toEqual(DEFAULT_READING_APPEARANCE);
      expect(second.model.systemScheme).toBe("light");
      first.send(ReadingAppearanceMessage.TextReset());
      first.emitted(changed(first.model.appearance)).expectExact();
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
