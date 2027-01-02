import { NativeRouter } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { expect, it } from "@effect/vitest";
import {
  Deferred,
  Effect,
  Layer,
  Metric,
  Option,
  Redacted,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { OtlpExporter } from "effect/observability";
import { Router, RouterStack } from "effect/ui";
import { Locator, Play, Scene, TestHost } from "effect/ui/testing";
import { AccountSessionHost } from "../src/app/AccountSessionHost";
import { AppRoot } from "../src/app/AppRoot";
import { GuestReaderRoute } from "../src/app/GuestReaderRoute";
import {
  GuestReadingHost,
  type GuestSelection,
} from "../src/app/GuestReadingHost";
import { AppRoute } from "../src/app/Routes";
import { CheckServer, SelectServer } from "../src/app/ServerSelection";
import { ReadingLibrary } from "../src/library/ReadingLibrary";
import { GuestReaderEvents } from "../src/reader/GuestReaderCommand";
import { GuestReaderScreen } from "../src/reader/GuestReaderScreen";
import { SafeLinkUrl } from "../src/reader/ParagraphView";
import { StoryId } from "../src/story/SwiftPrimitives";
import { localTelemetry } from "../src/telemetry/Telemetry";
import { noServerAccountLayer, accountMenu } from "./AccountApiFixture";
import { makeGuestHostFixture } from "./GuestHostFixture";
import { emptySavedServerLayer } from "./SavedServerFixture";

const FERRY_ID = StoryId.make("9B1DEB4D-3B7D-4BAD-9BDD-2B0D7B3DCB6D");
const MINIMAL_ID = StoryId.make("0A1B2C3D-4E5F-4678-9ABC-DEF012345678");
const ACCOUNT_ID = "B1234567-89AB-4CDE-8F01-23456789ABCD";
const NOTE = "synthetic-private-host-note-87";
const LINK_URL = "https://example.com/wait";
const ferryRow = Locator.testId(`guest-library-row-${FERRY_ID}`);

const OtlpTraceId = Schema.String.check(Schema.isPattern(/^[0-9a-f]{32}$/));
const OtlpSpanId = Schema.String.check(Schema.isPattern(/^[0-9a-f]{16}$/));
const OtlpSpanRecord = Schema.Struct({
  traceId: OtlpTraceId,
  spanId: OtlpSpanId,
  parentSpanId: Schema.optionalKey(OtlpSpanId),
  name: Schema.String,
});
type OtlpSpanRecord = Schema.Schema.Type<typeof OtlpSpanRecord>;

const decodeOtlpTraces = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      resourceSpans: Schema.Array(
        Schema.Struct({
          scopeSpans: Schema.Array(
            Schema.Struct({
              spans: Schema.Array(OtlpSpanRecord),
            }),
          ),
        }),
      ),
    }),
  ),
);

function linkedChildren(
  spans: ReadonlyArray<OtlpSpanRecord>,
  parents: ReadonlyArray<OtlpSpanRecord>,
  name: string,
) {
  const bySpanId = new Map(parents.map((parent) => [parent.spanId, parent]));
  const matched = spans.filter((span) => span.name === name);
  for (const span of matched) {
    const parent =
      span.parentSpanId === undefined
        ? undefined
        : bySpanId.get(span.parentSpanId);
    expect(parent).toBeDefined();
    expect(span.traceId).toBe(parent?.traceId);
  }
  return matched;
}

function appLayer(
  fixture: Effect.Success<ReturnType<typeof makeGuestHostFixture>>,
  options?: {
    readonly initialURL?: string;
    readonly hostLayer?: Layer.Layer<GuestReadingHost>;
  },
) {
  return Layer.mergeAll(
    TestHost.layer(),
    noServerAccountLayer,
    emptySavedServerLayer,
    NativeRouter.layer({ routes: AppRoute, prefixes: ["lyrid-effect://"] }),
    CheckServer.toLayer(() => Effect.die("Unexpected discovery")),
    SelectServer.toLayer(() => Effect.die("Unexpected account selection")),
    Layer.succeed(AccountSessionHost, {
      currentBinding: Effect.succeedNone,
      changes: Stream.make(Option.none()),
      selectServer: () => Effect.die("Unexpected account creation"),
      sessionFor: () => Effect.die("Unexpected account session"),
    }),
    fixture.layer(options?.hostLayer),
  ).pipe(Layer.provideMerge(fixture.deviceLayer(options?.initialURL)));
}

it.effect(
  "opens guest downloads without an account, avoids nested safe areas and fallback flash, and shares one library across save and reopen",
  () =>
    Effect.gen(function* () {
      const fixture = yield* makeGuestHostFixture();
      const readerSelectionGate = yield* Deferred.make<void>();
      const selectionRef = yield* SubscriptionRef.make<GuestSelection>(null);
      let subscriptions = 0;
      const gatedInitialSelectionHost = Layer.succeed(GuestReadingHost, {
        changes: Stream.suspend(() => {
          subscriptions += 1;
          const gate =
            subscriptions === 2
              ? Stream.fromEffect(Deferred.await(readerSelectionGate)).pipe(
                  Stream.drain,
                )
              : Stream.empty;
          return Stream.concat(gate, SubscriptionRef.changes(selectionRef));
        }),
        select: (storyId) =>
          SubscriptionRef.set(selectionRef, Redacted.make(storyId)),
      });

      yield* Effect.gen(function* () {
        const router = yield* Router.Router;
        const props = yield* RouterStack.props(AppRoute);
        const play = yield* Play.make(AppRoot, props);
        yield* play.fire(accountMenu, "select", { id: "device" });
        yield* play.expect(ferryRow).toExist();
        const safeAreas = play.root.all(Locator.tag("safeArea"));
        expect(safeAreas.length).toBeGreaterThanOrEqual(2);
        const hasDescendantSafeArea = (node: Locator.Node): boolean =>
          (node.children ?? []).some(
            (child) => child.tag === "safeArea" || hasDescendantSafeArea(child),
          );
        for (const area of safeAreas) {
          expect(hasDescendantSafeArea(area)).toBe(false);
        }
        yield* play
          .expect(Locator.testId(`guest-library-row-${ACCOUNT_ID}`))
          .toBeAbsent();
        expect(router.location().url).toBe("/library");
        yield* play.fire(ferryRow, "press", { x: 0, y: 0 });
        expect(router.location().url).toBe("/reader");
        yield* play
          .expect(Locator.testId("guest-reader-unavailable"))
          .toBeAbsent();
        yield* Deferred.succeed(readerSelectionGate, undefined);
        yield* play
          .expect(Locator.testId("guest-reader-title"))
          .toHaveText("The Ferry at Dawn");
        expect(JSON.stringify(play.root.log())).not.toContain(
          "Choose an article from Downloads.",
        );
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
        yield* play.expect(ferryRow).toExist();
        expect(router.location().url).toBe("/library");
        yield* play.expect(Locator.text("Continue reading")).toExist();
        yield* play.fire(ferryRow, "press", { x: 0, y: 0 });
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
      }).pipe(
        Effect.provide(
          appLayer(fixture, { hostLayer: gatedInitialSelectionHost }),
        ),
      );

      yield* Effect.gen(function* () {
        const props = yield* RouterStack.props(AppRoute);
        const play = yield* Play.make(AppRoot, props);
        yield* play.fire(accountMenu, "select", { id: "device" });
        yield* play.expect(ferryRow).toExist();
        yield* play.fire(ferryRow, "press", { x: 0, y: 0 });
        yield* play
          .expect(Locator.testId("guest-reader-margin-indicator-1"))
          .toHaveText(new RegExp(NOTE));
      }).pipe(Effect.provide(appLayer(fixture)));
    }).pipe(Effect.scoped),
);

it.effect(
  "flushes on background, holds back and deep links until Closed, forgets cancelled exits, and retries only on discard",
  () =>
    Effect.gen(function* () {
      const fixture = yield* makeGuestHostFixture();
      yield* Effect.gen(function* () {
        const router = yield* Router.Router;
        const device = yield* TestDevice.TestDevice;
        const props = yield* RouterStack.props(AppRoute);
        const play = yield* Play.make(AppRoot, props);
        yield* play.fire(accountMenu, "select", { id: "device" });
        yield* play.expect(ferryRow).toExist();
        yield* play.fire(ferryRow, "press", { x: 0, y: 0 });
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

        // Backgrounding while Editing flushes durably without unmounting.
        yield* play.fire(Locator.testId("margin-note-input"), "input", {
          value: "synthetic-background-flush-note",
        });
        device.setAppState("inactive");
        device.setAppState("background");
        device.setAppState("active");
        yield* TestHost.settle;
        expect(fixture.revision()).toBe(2);
        yield* play
          .expect(Locator.testId("guest-reader-margin-modal"))
          .toExist();
        yield* play
          .expect(Locator.testId("margin-note-status"))
          .toHaveText("Saved on this device.");

        // Failed save blocks back; editing draft cancels the pending back.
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
        expect(fixture.revision()).toBe(2);
        yield* play.fire(Locator.testId("margin-note-input"), "input", {
          value: `${NOTE}-revised`,
        });
        yield* play
          .expect(Locator.testId("margin-note-discard-prompt"))
          .toBeAbsent();

        // Deep link blocked -> Keep writing cancels pending navigation.
        yield* play.fire(Locator.testId("margin-note-save"), "activate", {});
        yield* play
          .expect(Locator.testId("margin-note-status"))
          .toHaveText(/storage is full/);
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

        // Retry save then close manually -> cancelled back and deep link never replay.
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

        // Dirty editor -> deep link blocked -> Leave without saving -> Router.Retry executes after Closed.
        yield* play.fire(
          Locator.testId("guest-reader-margin-indicator-1"),
          "press",
          { x: 0, y: 0 },
        );
        yield* play.fire(Locator.testId("margin-note-input"), "input", {
          value: "synthetic-discard-draft",
        });
        fixture.setFailure("disk_full");
        yield* play.fire(Locator.testId("margin-note-save"), "activate", {});
        yield* play
          .expect(Locator.testId("margin-note-status"))
          .toHaveText(/storage is full/);
        device.receiveURL("lyrid-effect://build");
        yield* Effect.yieldNow;
        yield* TestHost.settle;
        yield* play
          .expect(Locator.testId("margin-note-discard-prompt"))
          .toExist();
        yield* play.fire(
          Locator.testId("margin-note-discard-close"),
          "activate",
          {},
        );
        yield* play
          .expect(Locator.text("Effect UI · Fabric · Hermes"))
          .toExist();
        expect(router.location().url).toBe("/build");
      }).pipe(Effect.provide(appLayer(fixture)));
    }).pipe(Effect.scoped),
);

it.effect(
  "restores host selection on CloseCancelled, resists null unmount while dirty, and guards stale or colliding retries",
  () =>
    Effect.gen(function* () {
      const fixture = yield* makeGuestHostFixture();
      const selectionRef = yield* SubscriptionRef.make<GuestSelection>(null);
      const controlledHost = Layer.succeed(GuestReadingHost, {
        changes: SubscriptionRef.changes(selectionRef),
        select: (storyId) =>
          SubscriptionRef.set(selectionRef, Redacted.make(storyId)),
      });

      yield* Effect.gen(function* () {
        const router = yield* Router.Router;
        const props = yield* RouterStack.props(AppRoute);
        const play = yield* Play.make(AppRoot, props);
        yield* play.fire(accountMenu, "select", { id: "device" });
        yield* play.expect(ferryRow).toExist();
        yield* play.fire(ferryRow, "press", { x: 0, y: 0 });
        yield* play
          .expect(Locator.testId("guest-reader-margin-indicator-1"))
          .toExist();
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

        // Host switches to Minimal Guest while Ferry editor is dirty -> Keep writing restores Ferry.
        yield* SubscriptionRef.set(selectionRef, Redacted.make(MINIMAL_ID));
        yield* TestHost.settle;
        yield* play
          .expect(Locator.testId("margin-note-discard-prompt"))
          .toExist();
        yield* play.fire(
          Locator.testId("margin-note-keep-editing"),
          "activate",
          {},
        );
        const afterCancel = yield* SubscriptionRef.get(selectionRef);
        expect(afterCancel === null ? null : Redacted.value(afterCancel)).toBe(
          FERRY_ID,
        );
        yield* play
          .expect(Locator.testId("guest-reader-title"))
          .toHaveText("The Ferry at Dawn");

        // Null host selection while dirty must neither unmount editor nor deadlock navigation.
        yield* SubscriptionRef.set(selectionRef, null);
        yield* TestHost.settle;
        yield* play
          .expect(Locator.testId("guest-reader-margin-modal"))
          .toExist();
        expect(
          play.root.get(Locator.testId("margin-note-input")).props?.value,
        ).toBe(NOTE);

        // Save succeeds -> close editor -> guard releases and Back returns cleanly to Downloads.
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
        expect(yield* router.back).toBe("navigated");
        yield* TestHost.settle;
        expect(router.location().url).toBe("/library");

        // Reopen Ferry and verify switching to Minimal Guest works because props.storyId was restored.
        yield* play.fire(ferryRow, "press", { x: 0, y: 0 });
        yield* play
          .expect(Locator.testId("guest-reader-title"))
          .toHaveText("The Ferry at Dawn");
        yield* SubscriptionRef.set(selectionRef, Redacted.make(MINIMAL_ID));
        yield* TestHost.settle;
        yield* play
          .expect(Locator.testId("guest-reader-title"))
          .toHaveText("Minimal Guest");
      }).pipe(Effect.provide(appLayer(fixture, { hostLayer: controlledHost })));

      // Guard collisions and visibility subscriptions verified directly on GuestReaderRoute Scene:
      const scene = yield* Scene.make(GuestReaderRoute, {
        canGoBack: true,
        active: true,
      });
      expect(scene.subscriptions).toEqual(["guest-reader-selection"]);
      scene
        .subscription("guest-reader-selection", {
          _tag: "SelectionObserved",
          selection: Redacted.make(FERRY_ID),
        })
        .expectNone();

      // Pending navigation + SwitchStory arrival + BackRequested collision must only run Router.Retry.
      scene
        .childEmit(
          GuestReaderScreen,
          "guest-reader",
          GuestReaderEvents.DismissGuardChanged({
            storyId: FERRY_ID,
            blocked: true,
          }),
        )
        .expectNone();
      expect(scene.subscriptions).toEqual([
        "guest-reader-selection",
        'effect/ui/Router/blocked:"guest-reader-margin"',
      ]);
      scene
        .subscription('effect/ui/Router/blocked:"guest-reader-margin"', {
          _tag: "NavigationBlocked",
          attempt: Redacted.make({
            _tag: "Navigate",
            href: "/build",
            replace: false,
          }),
        })
        .expectNone()
        .subscription("guest-reader-selection", {
          _tag: "SelectionObserved",
          selection: Redacted.make(MINIMAL_ID),
        })
        .expectNone()
        .childEmit(
          GuestReaderScreen,
          "guest-reader",
          GuestReaderEvents.DismissGuardChanged({
            storyId: FERRY_ID,
            blocked: false,
          }),
        )
        .expectExact(Router.Retry)
        .keepPending(Router.Retry)
        .childEmit(
          GuestReaderScreen,
          "guest-reader",
          GuestReaderEvents.BackRequested({ storyId: FERRY_ID }),
        )
        .expectExact(Router.Retry)
        .childEmit(
          GuestReaderScreen,
          "guest-reader",
          GuestReaderEvents.LinkActivated({
            storyId: MINIMAL_ID,
            paragraphIndex: 0,
            url: Redacted.make(SafeLinkUrl.make(LINK_URL)),
          }),
        )
        .expectExact(Router.Retry)
        .keepPending(Router.Retry)
        .props({ canGoBack: true, active: false })
        .expectNone();

      // Becoming covered interrupts pending Router.Retry and drops subscriptions.
      expect(
        scene.interrupted.some(
          (command) => command.name === "effect/ui/Router/Retry",
        ),
      ).toBe(true);
      expect(scene.subscriptions).toEqual([]);
    }).pipe(Effect.scoped),
);

it.effect(
  "suppresses covered route navigation hijacks and hidden reader reloads",
  () =>
    Effect.gen(function* () {
      const fixture = yield* makeGuestHostFixture();
      const selectionGate = yield* Deferred.make<void>();
      const selectionStarted = yield* Deferred.make<void>();
      const selectionRef = yield* SubscriptionRef.make<GuestSelection>(null);
      const gatedHost = Layer.succeed(GuestReadingHost, {
        changes: SubscriptionRef.changes(selectionRef),
        select: (storyId) =>
          Effect.gen(function* () {
            yield* Deferred.succeed(selectionStarted, undefined);
            yield* Deferred.await(selectionGate);
            yield* SubscriptionRef.set(selectionRef, Redacted.make(storyId));
          }),
      });

      yield* Effect.gen(function* () {
        const router = yield* Router.Router;
        const device = yield* TestDevice.TestDevice;
        const props = yield* RouterStack.props(AppRoute);
        const play = yield* Play.make(AppRoot, props);
        yield* play.fire(accountMenu, "select", { id: "device" });
        yield* play.expect(ferryRow).toExist();

        // Start opening Ferry while SelectGuestStory is paused, then cover /library with /build.
        yield* play.fire(ferryRow, "press", { x: 0, y: 0 });
        yield* Deferred.await(selectionStarted);
        device.receiveURL("lyrid-effect://build");
        yield* Effect.yieldNow;
        yield* TestHost.settle;
        expect(router.location().url).toBe("/build");

        // Releasing the paused selection must not let covered /library push /reader.
        yield* Deferred.succeed(selectionGate, undefined);
        yield* Effect.yieldNow;
        yield* TestHost.settle;
        expect(router.location().url).toBe("/build");

        // Return to /library, open Ferry, then cover /reader with /build and mutate host selection.
        yield* play.fire(Locator.testId("back-to-runtime"), "activate", {});
        yield* play.expect(ferryRow).toExist();
        yield* play.fire(ferryRow, "press", { x: 0, y: 0 });
        yield* play
          .expect(Locator.testId("guest-reader-title"))
          .toHaveText("The Ferry at Dawn");
        device.receiveURL("lyrid-effect://build");
        yield* Effect.yieldNow;
        yield* TestHost.settle;
        expect(router.location().url).toBe("/build");
        // Covered /reader ignores hidden library updates and host switches until it returns to top.
        const library = yield* ReadingLibrary;
        const openedFerry = yield* library.open(FERRY_ID);
        yield* library.saveNote({
          storyId: FERRY_ID,
          paragraphIndex: 1,
          expectedGeneration: openedFerry.generation,
          text: "synthetic-hidden-update-note",
        });
        yield* TestHost.settle;
        yield* play
          .expect(Locator.testId("guest-reader-margin-indicator-1"))
          .toHaveText(/Second lowercase tea after astral clef/);
        yield* SubscriptionRef.set(selectionRef, Redacted.make(MINIMAL_ID));
        yield* TestHost.settle;
        yield* play
          .expect(Locator.testId("guest-reader-title"))
          .toHaveText("The Ferry at Dawn");
        yield* play.fire(Locator.testId("back-to-runtime"), "activate", {});
        yield* play
          .expect(Locator.testId("guest-reader-title"))
          .toHaveText("Minimal Guest");
      }).pipe(Effect.provide(appLayer(fixture, { hostLayer: gatedHost })));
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
        yield* play.expect(ferryRow).toExist();
      }).pipe(
        Effect.provide(
          appLayer(fixture, { initialURL: "lyrid-effect://reader" }),
        ),
      );
    }).pipe(Effect.scoped),
);

it.live(
  "exports real guest persistence spans with trace parentage and redacts story data across logs, device, and OTLP",
  () =>
    Effect.gen(function* () {
      const fixture = yield* makeGuestHostFixture();
      const deliveries: Array<{ readonly url: string; readonly body: string }> =
        [];
      const client = HttpClient.make((request) =>
        Effect.sync(() => {
          if (request.body._tag === "Uint8Array") {
            deliveries.push({
              url: request.url,
              body: new TextDecoder().decode(request.body.body),
            });
          }
          return HttpClientResponse.fromWeb(request, new Response("{}"));
        }),
      );
      yield* Effect.gen(function* () {
        const router = yield* Router.Router;
        const device = yield* TestDevice.TestDevice;
        const props = yield* RouterStack.props(AppRoute);
        const play = yield* Play.make(AppRoot, props);
        yield* play.fire(accountMenu, "select", { id: "device" });
        yield* play.expect(ferryRow).toExist();
        yield* play.fire(ferryRow, "press", { x: 0, y: 0 });
        yield* play
          .expect(Locator.testId("guest-reader-title"))
          .toHaveText("The Ferry at Dawn");
        yield* play.fire(
          Locator.testId("guest-reader-paragraph-0"),
          "linkActivated",
          {
            version: 1,
            storyId: FERRY_ID,
            textVersion: 1,
            paragraphIndex: 0,
            url: LINK_URL,
          },
        );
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

        const rootLog = JSON.stringify(play.root.log());
        for (const forbidden of [
          NOTE,
          LINK_URL,
          "The Ferry at Dawn",
          "Second lowercase tea after astral clef",
        ]) {
          expect(rootLog).not.toContain(forbidden);
        }

        const deviceEntries = device.log();
        expect(deviceEntries).toContainEqual({
          _tag: "OpenURL",
          url: LINK_URL,
        });
        const nonLinkDeviceLog = JSON.stringify(
          deviceEntries.filter((entry) => entry._tag !== "OpenURL"),
        );
        for (const forbidden of [
          NOTE,
          FERRY_ID,
          ACCOUNT_ID,
          LINK_URL,
          "The Ferry at Dawn",
          "Synthetic Fixture Author",
        ]) {
          expect(nonLinkDeviceLog).not.toContain(forbidden);
        }

        const flusher = yield* OtlpExporter.Flusher;
        yield* flusher.flush;
      }).pipe(
        Effect.provide(
          Layer.merge(
            appLayer(fixture),
            localTelemetry.pipe(
              Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
            ),
          ),
        ),
        Effect.provideService(Metric.MetricRegistry, new Map()),
      );

      const spans = deliveries
        .filter((entry) => entry.url.endsWith("/v1/traces"))
        .flatMap((entry) => decodeOtlpTraces(entry.body).resourceSpans)
        .flatMap((resourceSpan) => resourceSpan.scopeSpans)
        .flatMap((scopeSpan) => scopeSpan.spans);

      const loadGuest = spans.filter(
        (span) => span.name === "Library.loadGuest",
      );
      const libraryList = linkedChildren(
        spans,
        loadGuest,
        "ReadingLibrary.list",
      );
      const libraryLoad = linkedChildren(
        spans,
        libraryList,
        "ReadingLibrary.load",
      );
      expect(
        linkedChildren(spans, libraryLoad, "LibraryPersistence.read").length,
      ).toBeGreaterThanOrEqual(1);

      const selectStory = spans.filter(
        (span) => span.name === "App.selectGuestStory",
      );
      expect(
        linkedChildren(spans, selectStory, "GuestReadingHost.select").length,
      ).toBeGreaterThanOrEqual(1);

      const openStory = spans.filter(
        (span) => span.name === "Library.openGuestStory",
      );
      const openDoc = spans.filter(
        (span) => span.name === "Library.openGuestDocument",
      );
      const openNote = spans.filter(
        (span) => span.name === "Library.openMarginNote",
      );
      const libraryOpens = linkedChildren(
        spans,
        [...openStory, ...openDoc, ...openNote],
        "ReadingLibrary.open",
      );
      const openParentNames = new Set(
        libraryOpens.map(
          (span) =>
            spans.find((parent) => parent.spanId === span.parentSpanId)?.name,
        ),
      );
      expect(openParentNames).toEqual(
        new Set([
          "Library.openGuestStory",
          "Library.openGuestDocument",
          "Library.openMarginNote",
        ]),
      );

      const saveCommand = spans.filter(
        (span) => span.name === "Library.saveNote",
      );
      const saveWorkflow = linkedChildren(
        spans,
        saveCommand,
        "ReadingLibrary.saveNote",
      );
      expect(
        linkedChildren(spans, saveWorkflow, "LibraryPersistence.commit").length,
      ).toBeGreaterThanOrEqual(1);

      expect(spans.some((span) => span.name === "App.openGuestLink")).toBe(
        true,
      );

      const exported = deliveries.map((entry) => entry.body).join("\n");
      for (const secret of [
        NOTE,
        FERRY_ID,
        ACCOUNT_ID,
        LINK_URL,
        "The Ferry at Dawn",
        "Synthetic Fixture Author",
      ]) {
        expect(exported).not.toContain(secret);
      }
    }).pipe(Effect.scoped),
);
