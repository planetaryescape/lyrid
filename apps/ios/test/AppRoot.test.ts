import { NativeRouter } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { RouterStack } from "effect/ui";
import { Locator, Play, TestHost } from "effect/ui/testing";
import { AppRoot } from "../src/app/AppRoot";
import { AppRoute } from "../src/app/Routes";

it.effect("navigates back without losing the runtime screen state", () =>
  Effect.gen(function* () {
    const props = yield* RouterStack.props(AppRoute);
    const play = yield* Play.make(AppRoot, props);
    yield* play.fire(Locator.testId("check-runtime"), "activate", {});
    yield* play.expect(Locator.text("Checks: 1")).toExist();
    yield* play.fire(Locator.testId("open-build"), "activate", {});
    yield* play.expect(Locator.text("Effect UI · Fabric · Hermes")).toExist();
    yield* play.fire(Locator.testId("back-to-runtime"), "activate", {});
    yield* play.expect(Locator.text("Checks: 1")).toExist();
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(
        TestHost.layer(),
        TestDevice.layer("ios"),
        NativeRouter.layer({ routes: AppRoute, prefixes: ["lyrid-effect://"] }),
      ),
    ),
  ),
);
