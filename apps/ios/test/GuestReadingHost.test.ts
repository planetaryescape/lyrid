import { NativeRouter } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { expect, it } from "@effect/vitest";
import { Context, Effect, Layer, Metric, Option, Stream } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { OtlpExporter } from "effect/observability";
import { Router, RouterStack } from "effect/ui";
import { Locator, Play, TestHost } from "effect/ui/testing";
import { AccountSessionHost } from "../src/app/AccountSessionHost";
import { AppRoot } from "../src/app/AppRoot";
import { AppRoute } from "../src/app/Routes";
import { CheckServer, SelectServer } from "../src/app/ServerSelection";
import { StoryId } from "../src/story/SwiftPrimitives";
import { localTelemetry } from "../src/telemetry/Telemetry";
import { makeGuestHostFixture } from "./GuestHostFixture";

const FERRY_ID = StoryId.make("9B1DEB4D-3B7D-4BAD-9BDD-2B0D7B3DCB6D");
const ACCOUNT_ID = "B1234567-89AB-4CDE-8F01-23456789ABCD";
const NOTE = "synthetic-private-host-note-87";
const row = Locator.testId(`guest-library-row-${FERRY_ID}`);

function platformLayer(initialURL?: string) {
  const device = Layer.tap(TestDevice.layer("ios"), (context) =>
    Effect.sync(() => {
      if (initialURL !== undefined) {
        Context.get(context, TestDevice.TestDevice).setInitialURL(initialURL);
      }
    }),
  );
  return Layer.mergeAll(
    TestHost.layer(),
    NativeRouter.layer({ routes: AppRoute, prefixes: ["lyrid-effect://"] }),
    CheckServer.toLayer(() => Effect.die("Unexpected discovery")),
    SelectServer.toLayer(() => Effect.die("Unexpected account selection")),
    Layer.succeed(AccountSessionHost, {
      currentBinding: Effect.succeedNone,
      changes: Stream.make(Option.none()),
      selectServer: () => Effect.die("Unexpected account creation"),
      sessionFor: () => Effect.die("Unexpected account session"),
    }),
  ).pipe(Layer.provideMerge(device));
}

it.effect(
  "opens guest downloads without an account and keeps one library across list, reader, save, back and reopen",
  () =>
    Effect.gen(function* () {
      const fixture = yield* makeGuestHostFixture();
      yield* Effect.gen(function* () {
        const router = yield* Router.Router;
        const props = yield* RouterStack.props(AppRoute);
        const play = yield* Play.make(AppRoot, props);
        yield* play.fire(Locator.testId("open-guest-library"), "activate", {});
        yield* play.expect(row).toExist();
        yield* play
          .expect(Locator.testId(`guest-library-row-${ACCOUNT_ID}`))
          .toBeAbsent();
        expect(router.location().url).toBe("/library");
        yield* play.fire(row, "press", { x: 0, y: 0 });
        yield* play
          .expect(Locator.testId("guest-reader-title"))
          .toHaveText("The Ferry at Dawn");
        expect(router.location().url).toBe("/reader");
        expect(JSON.stringify(router.location())).not.toContain(FERRY_ID);
        yield* play.fire(
          Locator.testId("guest-reader-margin-indicator-1"),
          "press",
          { x: 0, y: 0 },
        );
        yield* play.fire(Locator.testId("margin-note-input"), "input", {
          value: NOTE,
        });
        yield* play.fire(Locator.testId("margin-note-save"), "activate", {});
        yield* play
          .expect(Locator.testId("margin-note-status"))
          .toHaveText("Saved on this device.");
        expect(fixture.revision()).toBe(2);
        yield* play.fire(Locator.testId("guest-reader-back"), "activate", {});
        yield* play.expect(row).toExist();
        expect(router.location().url).toBe("/library");
        yield* play.expect(Locator.text("Continue reading")).toExist();
        yield* play.fire(row, "press", { x: 0, y: 0 });
        yield* play
          .expect(Locator.testId("guest-reader-margin-indicator-1"))
          .toHaveText(new RegExp(NOTE));
        yield* play.fire(
          Locator.testId("guest-reader-margin-indicator-1"),
          "press",
          { x: 0, y: 0 },
        );
        expect(
          play.root.get(Locator.testId("margin-note-input")).props?.value,
        ).toBe(NOTE);
      }).pipe(Effect.provide(Layer.merge(fixture.layer(), platformLayer())));

      yield* Effect.gen(function* () {
        const props = yield* RouterStack.props(AppRoute);
        const play = yield* Play.make(AppRoot, props);
        yield* play.fire(Locator.testId("open-guest-library"), "activate", {});
        yield* play.expect(row).toExist();
        yield* play.fire(row, "press", { x: 0, y: 0 });
        yield* play
          .expect(Locator.testId("guest-reader-margin-indicator-1"))
          .toHaveText(new RegExp(NOTE));
      }).pipe(Effect.provide(Layer.merge(fixture.layer(), platformLayer())));
    }).pipe(Effect.scoped),
);

it.effect(
  "holds back and deep links until Closed and never replays a cancelled exit after a failed save",
  () =>
    Effect.gen(function* () {
      const fixture = yield* makeGuestHostFixture();
      yield* Effect.gen(function* () {
        const router = yield* Router.Router;
        const device = yield* TestDevice.TestDevice;
        const props = yield* RouterStack.props(AppRoute);
        const play = yield* Play.make(AppRoot, props);
        yield* play.fire(Locator.testId("open-guest-library"), "activate", {});
        yield* play.expect(row).toExist();
        yield* play.fire(row, "press", { x: 0, y: 0 });
        yield* play
          .expect(Locator.testId("guest-reader-margin-indicator-1"))
          .toExist();
        yield* play.fire(
          Locator.testId("guest-reader-margin-indicator-1"),
          "press",
          { x: 0, y: 0 },
        );
        expect(
          play.root.get(Locator.testId("guest-reader-margin-modal")).props
            ?.allowSwipeDismissal,
        ).toBe(false);
        yield* play.fire(Locator.testId("margin-note-input"), "input", {
          value: NOTE,
        });
        fixture.setFailure("disk_full");
        yield* play.fire(Locator.testId("margin-note-save"), "activate", {});
        yield* play
          .expect(Locator.testId("margin-note-status"))
          .toHaveText(/storage is full/);
        expect(yield* router.back).toBe("blocked");
        yield* TestHost.settle;
        yield* play
          .expect(Locator.testId("margin-note-discard-prompt"))
          .toExist();
        expect(router.location().url).toBe("/reader");
        expect(fixture.revision()).toBe(1);
        yield* play.fire(
          Locator.testId("margin-note-keep-editing"),
          "activate",
          {},
        );
        device.receiveURL("lyrid-effect://build");
        yield* Effect.yieldNow;
        yield* TestHost.settle;
        yield* play
          .expect(Locator.testId("margin-note-discard-prompt"))
          .toExist();
        expect(router.location().url).toBe("/reader");
        yield* play.fire(
          Locator.testId("margin-note-keep-editing"),
          "activate",
          {},
        );
        device.setAppState("inactive");
        device.setAppState("background");
        device.setAppState("active");
        yield* TestHost.settle;
        yield* play
          .expect(Locator.testId("guest-reader-margin-modal"))
          .toExist();
        expect(
          play.root.get(Locator.testId("margin-note-input")).props?.value,
        ).toBe(NOTE);
        fixture.setFailure(undefined);
        yield* play.fire(Locator.testId("margin-note-retry"), "activate", {});
        yield* play
          .expect(Locator.testId("margin-note-status"))
          .toHaveText("Saved on this device.");
        yield* play.fire(
          Locator.testId("guest-reader-margin-modal"),
          "requestClose",
          {},
        );
        yield* play
          .expect(Locator.testId("guest-reader-margin-modal"))
          .toBeAbsent();
        expect(router.location().url).toBe("/reader");
        yield* play
          .expect(Locator.testId("guest-reader-margin-indicator-1"))
          .toHaveText(new RegExp(NOTE));
        yield* play.fire(
          Locator.testId("guest-reader-margin-indicator-1"),
          "press",
          { x: 0, y: 0 },
        );
        device.receiveURL("lyrid-effect://build");
        yield* Effect.yieldNow;
        yield* TestHost.settle;
        yield* play
          .expect(Locator.text("Effect UI · Fabric · Hermes"))
          .toExist();
        expect(router.location().url).toBe("/build");
      }).pipe(Effect.provide(Layer.merge(fixture.layer(), platformLayer())));
    }).pipe(Effect.scoped),
);

it.effect(
  "opens a safe cold reader deep link without restoring story selection",
  () =>
    Effect.gen(function* () {
      const fixture = yield* makeGuestHostFixture();
      yield* Effect.gen(function* () {
        const props = yield* RouterStack.props(AppRoute);
        const play = yield* Play.make(AppRoot, props);
        yield* play
          .expect(Locator.testId("guest-reader-unavailable"))
          .toHaveText("Choose an article from Downloads.");
        yield* play.expect(Locator.testId("guest-reader-title")).toBeAbsent();
        yield* play.fire(
          Locator.testId("guest-reader-open-library"),
          "activate",
          {},
        );
        yield* play.expect(row).toExist();
      }).pipe(
        Effect.provide(
          Layer.merge(fixture.layer(), platformLayer("lyrid-effect://reader")),
        ),
      );
    }).pipe(Effect.scoped),
);

it.live(
  "exports guest operations without story IDs, notes, titles, links or private navigation attempts",
  () =>
    Effect.gen(function* () {
      const fixture = yield* makeGuestHostFixture();
      const deliveries: Array<string> = [];
      const client = HttpClient.make((request) =>
        Effect.sync(() => {
          if (request.body._tag === "Uint8Array") {
            deliveries.push(new TextDecoder().decode(request.body.body));
          }
          return HttpClientResponse.fromWeb(request, new Response("{}"));
        }),
      );
      yield* Effect.gen(function* () {
        const router = yield* Router.Router;
        const props = yield* RouterStack.props(AppRoute);
        const play = yield* Play.make(AppRoot, props);
        yield* play.fire(Locator.testId("open-guest-library"), "activate", {});
        yield* play.expect(row).toExist();
        yield* play.fire(row, "press", { x: 0, y: 0 });
        yield* play
          .expect(Locator.testId("guest-reader-title"))
          .toHaveText("The Ferry at Dawn");
        yield* play.fire(
          Locator.testId("guest-reader-margin-indicator-1"),
          "press",
          { x: 0, y: 0 },
        );
        yield* play.fire(Locator.testId("margin-note-input"), "input", {
          value: NOTE,
        });
        fixture.setFailure("disk_full");
        yield* play.fire(Locator.testId("margin-note-save"), "activate", {});
        yield* play
          .expect(Locator.testId("margin-note-status"))
          .toHaveText(/storage is full/);
        expect(yield* router.navigate(`/build?private=${NOTE}`)).toBe(
          "blocked",
        );
        yield* TestHost.settle;
        yield* play
          .expect(Locator.testId("margin-note-discard-prompt"))
          .toExist();
        yield* play.fire(
          Locator.testId("margin-note-keep-editing"),
          "activate",
          {},
        );
        fixture.setFailure(undefined);
        yield* play.fire(Locator.testId("margin-note-retry"), "activate", {});
        yield* play
          .expect(Locator.testId("margin-note-status"))
          .toHaveText("Saved on this device.");
        expect(router.location().url).toBe("/reader");
        const log = JSON.stringify(play.root.log());
        expect(log).not.toContain(NOTE);
        expect(log).not.toContain("The Ferry at Dawn");
        expect(log).not.toContain("Second lowercase tea after astral clef");
        yield* Effect.void.pipe(
          Effect.withSpan("LibraryPersistence.read", {
            attributes: { storyId: FERRY_ID },
          }),
          Effect.withSpan("LibraryPersistence.commit", {
            attributes: { note: NOTE },
          }),
        );
        const flusher = yield* OtlpExporter.Flusher;
        yield* flusher.flush;
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            fixture.layer(),
            platformLayer(),
            localTelemetry.pipe(
              Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
            ),
          ),
        ),
        Effect.provideService(Metric.MetricRegistry, new Map()),
      );
      const exported = deliveries.join("\n");
      expect(exported).toContain("App.selectGuestStory");
      expect(exported).toContain("Library.openGuestDocument");
      expect(exported).toContain("ReadingLibrary.saveNote");
      expect(exported).toContain("LibraryPersistence.read");
      expect(exported).toContain("LibraryPersistence.commit");
      for (const secret of [
        NOTE,
        FERRY_ID,
        ACCOUNT_ID,
        "The Ferry at Dawn",
        "Synthetic Fixture Author",
        "https://example.com/wait",
      ]) {
        expect(exported).not.toContain(secret);
      }
    }).pipe(Effect.scoped),
);
