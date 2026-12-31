import { NativeRouter } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { expect, it } from "@effect/vitest";
import { Effect, Layer, Ref } from "effect";
import { RouterStack } from "effect/ui";
import { Locator, Play, TestHost } from "effect/ui/testing";
import { AppRoot } from "../src/app/AppRoot";
import { AppRoute } from "../src/app/Routes";
import { CheckServer } from "../src/app/ServerSelection";
import { ServerDiscovery } from "../src/discovery/ServerDiscovery";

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
    yield* play.fire(Locator.testId("open-server"), "activate", {});
    yield* play.expect(Locator.text("Choose a server")).toExist();
    yield* play.fire(Locator.testId("back-from-server"), "activate", {});
    yield* play.expect(Locator.text("Checks: 1")).toExist();
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(
        TestHost.layer(),
        TestDevice.layer("ios"),
        CheckServer.layer.pipe(
          Layer.provide(
            Layer.succeed(ServerDiscovery, {
              discover: () => Effect.die("Unexpected discovery"),
              discoverDefault: Effect.die("Unexpected discovery"),
              checkBrowserPasskeyHandoff: () =>
                Effect.die("Unexpected handoff"),
            }),
          ),
        ),
        NativeRouter.layer({ routes: AppRoute, prefixes: ["lyrid-effect://"] }),
      ),
    ),
  ),
);

it.effect(
  "leaving server selection cancels its check and does not restart it on return",
  () =>
    Effect.gen(function* () {
      const cancellations = yield* Ref.make(0);
      yield* Effect.gen(function* () {
        const props = yield* RouterStack.props(AppRoute);
        const play = yield* Play.make(AppRoot, props);
        yield* play.fire(Locator.testId("open-server"), "activate", {});
        yield* play.fire(Locator.testId("check-server"), "activate", {});
        yield* play
          .expect(Locator.testId("server-status"))
          .toHaveText("Checking server…");
        yield* play.fire(Locator.testId("back-from-server"), "activate", {});
        yield* play.expect(Locator.text("Checks: 0")).toExist();
        expect(yield* Ref.get(cancellations)).toBe(1);
        yield* play.fire(Locator.testId("open-server"), "activate", {});
        yield* play
          .expect(Locator.testId("server-status"))
          .toHaveText(/Ready to check/);
        expect(yield* Ref.get(cancellations)).toBe(1);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            TestHost.layer(),
            TestDevice.layer("ios"),
            NativeRouter.layer({
              routes: AppRoute,
              prefixes: ["lyrid-effect://"],
            }),
            CheckServer.toLayer(() =>
              Effect.never.pipe(
                Effect.onInterrupt(() =>
                  Ref.update(cancellations, (n) => n + 1),
                ),
              ),
            ),
          ),
        ),
      );
    }).pipe(Effect.scoped),
);
