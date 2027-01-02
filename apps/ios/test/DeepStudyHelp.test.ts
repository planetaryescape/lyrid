import { NativeRouter } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { Locator, Play, TestHost } from "effect/ui/testing";
import { AppRoute } from "../src/app/Routes";
import { DeepStudyHelpScreen } from "../src/features/help/DeepStudyHelpScreen";

const press = {
  locationX: 0,
  locationY: 0,
  pageX: 0,
  pageY: 0,
  timestamp: 0,
};

const platform = Layer.mergeAll(
  TestHost.layer(),
  TestDevice.layer("ios"),
  NativeRouter.layer({ routes: AppRoute, prefixes: ["lyrid-effect://"] }),
);

it.effect(
  "explains deep study, limits and attribution and opens the license",
  () =>
    Effect.gen(function* () {
      const device = yield* TestDevice.TestDevice;
      const play = yield* Play.make(DeepStudyHelpScreen, { canGoBack: true });
      yield* play.expect(Locator.text("How Deep study works")).toExist();
      yield* play.expect(Locator.text("What the study reads")).toExist();
      yield* play
        .expect(Locator.text("Saved results, new requests and cost"))
        .toExist();
      yield* play
        .expect(Locator.text(/Each saved study allows up to 12 completed/))
        .toExist();
      yield* play.expect(Locator.text(/Aquifer Open Study Notes/)).toExist();
      yield* play.fire(Locator.testId("study-help-license"), "press", press);
      yield* TestHost.settle;
      expect(device.log()).toContainEqual({
        _tag: "OpenURL",
        url: "https://creativecommons.org/licenses/by-sa/4.0/",
      });
    }).pipe(Effect.provide(platform), Effect.scoped),
);
