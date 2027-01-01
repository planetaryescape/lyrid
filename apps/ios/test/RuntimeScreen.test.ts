import { NativeRouter } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { Locator, Play, TestHost } from "effect/ui/testing";
import { AppRoute } from "../src/app/Routes";
import { RuntimeScreen } from "../src/app/RuntimeScreen";

it.effect("checks the native runtime and follows app lifecycle changes", () =>
  Effect.gen(function* () {
    const device = yield* TestDevice.TestDevice;
    const play = yield* Play.make(RuntimeScreen, {});
    yield* play.expect(Locator.text("Checks: 0")).toExist();
    for (const id of [
      "check-runtime",
      "open-build",
      "open-server",
      "open-guest-library",
    ]) {
      expect(play.root.get(Locator.testId(id)).props?.tintColor).toBe(
        "#252b22",
      );
    }
    yield* play.fire(Locator.testId("check-runtime"), "activate", {});
    yield* play.expect(Locator.text("Checks: 1")).toExist();
    device.setAppState("background");
    yield* TestHost.settle;
    yield* play.expect(Locator.text("App state: background")).toExist();
    device.setAppState("active");
    yield* TestHost.settle;
    yield* play.expect(Locator.text("App state: active")).toExist();
    yield* play.expect(Locator.text("Checks: 1")).toExist();
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        TestHost.layer(),
        TestDevice.layer("ios"),
        NativeRouter.layer({ routes: AppRoute, prefixes: ["lyrid-effect://"] }),
      ),
    ),
    Effect.scoped,
  ),
);
