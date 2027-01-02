import { Native } from "@effect/ui-native";
import { Alert } from "@effect/ui-native/kit";
import { TestDevice } from "@effect/ui-native/testing";
import { expect, it } from "@effect/vitest";
import { Effect, Layer, Result, Schema, Struct } from "effect";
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
  SaveAppearance,
} from "../../src/reader/appearance/ReadingAppearancePanel";
import {
  ParagraphTheme,
  ParagraphTypeface,
} from "../../src/reader/ParagraphView";
import { currentTheme, SetTheme } from "../../src/ui/theme";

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

const picked: Readonly<Record<string, readonly [string, string]>> = {
  serif: ["typeface", "serif"],
  book: ["typeface", "book"],
  sans: ["typeface", "sans"],
  legible: ["typeface", "legible"],
  snug: ["spacing", "0.16"],
  even: ["spacing", "0.32"],
  airy: ["spacing", "0.5"],
  spaced: ["paragraphs", "spaced"],
  indented: ["paragraphs", "indented"],
};

function choose(
  scene: Pick<
    Effect.Success<ReturnType<typeof makeScene>>,
    "fire" | "get" | "emitted" | "resolve"
  >,
  name: string,
) {
  const menu = picked[name];
  if (menu) scene.fire(control(menu[0]), "select", { id: menu[1] });
  else if (name === "justify")
    scene.fire(control(name), "change", { value: true });
  else if (name.startsWith("size-"))
    scene.fire(control("size"), "change", { value: Number(name.slice(5)) });
  else scene.fire(control(name), "press", press);
  const shown = scene.get(preview).props ?? {};
  scene.emitted(
    changed(
      Schema.decodeUnknownSync(ReadingAppearance)(
        Struct.assign(DEFAULT_READING_APPEARANCE, {
          theme: shown.theme,
          typeface: shown.typeface,
          sizeStep: shown.fontSize,
          spacing: shown.lineSpacing,
          justified: shown.justified,
          indented: shown.indented,
        }),
      ),
    ),
  );
  scene.resolve(SaveAppearance, ReadingAppearanceMessage.Kept());
  if (ParagraphTheme.literals.some((theme) => theme === name))
    scene.resolve(SetTheme, undefined);
}

const makeScene = () =>
  Scene.make(ReadingAppearancePanel, {
    appearance: DEFAULT_READING_APPEARANCE,
  });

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
      expect(initialPreview.props?.text).toContain("close a book");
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
      }
      for (const [label, spacing] of [
        ["snug", 0.16],
        ["even", 0.32],
        ["airy", 0.5],
      ] as const) {
        choose(scene, label);
        expect(scene.get(preview).props?.lineSpacing).toBe(spacing);
      }
      choose(scene, "indented");
      expect(scene.get(preview).props?.indented).toBe(true);

      choose(scene, "spaced");
      expect(scene.get(preview).props?.indented).toBe(false);
      choose(scene, "justify");
      expect(scene.get(control("justify")).props).toMatchObject({
        accessibilityLabel: "Justify text",
      });
      expect(scene.get(preview).props?.justified).toBe(true);
      choose(scene, "justify");
      expect(scene.get(preview).props?.justified).toBe(false);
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
      choose(scene, "size-16");
      expect(scene.get(preview).props?.fontSize).toBe(16);
      expect(scene.get(control("size")).props).toMatchObject({
        value: 16,
        minimum: 16,
        maximum: 32,
        valueText: "80 percent",
      });
      choose(scene, "size-32");
      expect(scene.get(preview).props?.fontSize).toBe(32);
      scene.fire(control("reset text settings"), "press", press);
      scene.resolve(Alert.Alert, Result.succeed("reset"));
      scene.emitted(
        changed(
          Struct.assign(DEFAULT_READING_APPEARANCE, {
            theme: "night",
          } satisfies Partial<ReadingAppearance>),
        ),
      );
      scene.resolve(SaveAppearance, ReadingAppearanceMessage.Kept());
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
      const props = { appearance: DEFAULT_READING_APPEARANCE };
      const first = yield* Story.make(ReadingAppearancePanel, props);
      const second = yield* Story.make(ReadingAppearancePanel, props);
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
        first.emitted(changed(first.model.appearance));
        first.resolve(SaveAppearance, ReadingAppearanceMessage.Kept());
        if (message._tag === "ThemeSelected")
          first.resolve(SetTheme, undefined);
        first.expectExact();
      }
      expect(second.model.appearance).toEqual(DEFAULT_READING_APPEARANCE);
      first.send(ReadingAppearanceMessage.ResetConfirmed());
      first.emitted(changed(first.model.appearance));
      first.resolve(SaveAppearance, ReadingAppearanceMessage.Kept());
      first.expectExact();
      expect(first.model.appearance.theme).toBe("ink");
      const reopened = yield* Story.make(ReadingAppearancePanel, props);
      expect(reopened.model.appearance).toEqual(DEFAULT_READING_APPEARANCE);
    }),
);

it.effect("changes the whole app when a theme is chosen", () =>
  Effect.gen(function* () {
    const device = yield* TestDevice.TestDevice;
    const play = yield* Play.make(ReadingAppearancePanel, {});
    yield* TestHost.settle;
    yield* play.fire(control("sepia"), "press", press);
    yield* TestHost.settle;
    expect(play.root.get(preview).props?.theme).toBe("sepia");
    expect(currentTheme()).toBe("sepia");
    expect(
      device.log().filter((entry) => entry._tag === "SetColorScheme"),
    ).not.toEqual([]);
  }).pipe(
    Effect.provide(Layer.mergeAll(TestHost.layer(), TestDevice.layer("ios"))),
    Effect.scoped,
  ),
);

it.effect("keeps the text settings on the device", () =>
  Effect.gen(function* () {
    const stored: Record<string, unknown> = {};
    const settings = {
      getConstants: () => ({ settings: stored }),
      setValues: (values: Record<string, unknown>) =>
        Object.assign(stored, values),
    };
    yield* Effect.gen(function* () {
      const play = yield* Play.make(ReadingAppearancePanel, {});
      yield* TestHost.settle;
      yield* play.fire(control("width"), "select", { id: "800" });
      yield* play.fire(control("numbers"), "change", { value: true });
      yield* TestHost.settle;
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          TestHost.layer(),
          Layer.effect(
            Native.Device,
            Effect.map(Native.Device, (base): Native.Device =>
              Struct.assign(base, {
                module: (name: string): unknown =>
                  name === "SettingsManager" ? settings : base.module(name),
              }),
            ),
          ).pipe(Layer.provideMerge(TestDevice.layer("ios"))),
        ),
      ),
      Effect.scoped,
    );
    expect(JSON.parse(String(stored.lyridReadingType))).toMatchObject({
      width: 800,
      numbers: true,
    });
  }),
);
