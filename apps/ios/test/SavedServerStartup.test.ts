import { NativeRouter } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { expect, it } from "@effect/vitest";
import { Deferred, Effect, Layer, Option, Ref, Stream } from "effect";
import { Router, RouterStack } from "effect/ui";
import { Locator, Play, TestHost } from "effect/ui/testing";
import { AccountSessionHost } from "../src/app/AccountSessionHost";
import { AppRoot } from "../src/app/AppRoot";
import { AppRoute } from "../src/app/Routes";
import { SavedServerHost } from "../src/app/SavedServerHost";
import { ServerScreen } from "../src/app/ServerScreen";
import { CheckServer, SelectServer } from "../src/app/ServerSelection";
import {
  SelectedServerStorageError,
  type SelectedServerStore,
} from "../src/discovery/NativeSelectedServerStore";
import { PersistedServerOrigin } from "../src/discovery/PersistedServerOrigin";
import { DEFAULT_SERVER_ORIGIN } from "../src/discovery/ServerOrigin";
import {
  noServerAccountLayer,
  openDownloads,
  openServer,
} from "./AccountApiFixture";
import { emptyGuestHostLayer } from "./GuestHostFixture";
import { savedServerLayer } from "./SavedServerFixture";

const origin = PersistedServerOrigin.make("https://saved.example.test:8443");

const platform = (read: SelectedServerStore["Service"]["read"]) =>
  Layer.mergeAll(
    TestHost.layer(),
    noServerAccountLayer,
    TestDevice.layer("ios"),
    savedServerLayer(read),
    emptyGuestHostLayer,
    NativeRouter.layer({ routes: AppRoute, prefixes: ["lyrid-effect://"] }),
    CheckServer.toLayer(() => Effect.die("Unexpected discovery")),
    SelectServer.toLayer(() => Effect.die("Unexpected account activation")),
    Layer.succeed(AccountSessionHost, {
      currentBinding: Effect.succeedNone,
      changes: Stream.make(Option.none()),
      selectServer: () => Effect.die("Unexpected account binding"),
      sessionFor: () => Effect.die("Unexpected account session"),
    }),
  );

it.effect(
  "presents a saved origin on initial open without marking it checked",
  () =>
    Effect.gen(function* () {
      const play = yield* Play.make(ServerScreen, {});
      yield* play
        .expect(Locator.testId("saved-server-status"))
        .toHaveText(`Saved server: ${origin}. Check it before signing in.`);
      expect(play.root.get(Locator.testId("server-address")).props?.value).toBe(
        origin,
      );
      yield* play
        .expect(Locator.testId("server-status"))
        .toHaveText(/without a server/);
      yield* play.expect(Locator.testId("continue-to-sign-in")).toBeAbsent();
      const router = yield* Router.Router;
      expect(router.location().url).toBe("/");
      expect(JSON.stringify(play.root.log())).not.toContain(
        "saved.example.test",
      );
    }).pipe(
      Effect.provide(platform(Effect.succeedSome(origin))),
      Effect.scoped,
    ),
);

it.effect("distinguishes no saved selection from a checked hosted server", () =>
  Effect.gen(function* () {
    const play = yield* Play.make(ServerScreen, {});
    yield* play
      .expect(Locator.testId("saved-server-status"))
      .toHaveText(/No server chosen yet/);
    expect(play.root.get(Locator.testId("server-address")).props?.value).toBe(
      DEFAULT_SERVER_ORIGIN,
    );
    yield* play.expect(Locator.testId("continue-to-sign-in")).toBeAbsent();
  }).pipe(Effect.provide(platform(Effect.succeedNone)), Effect.scoped),
);

for (const draft of [undefined, "http://localhost:3107", ""]) {
  it.effect(
    `does not replace ${draft === undefined ? "an untouched" : "an edited"} draft incorrectly on a delayed read (${String(draft)})`,
    () =>
      Effect.gen(function* () {
        const loaded = yield* Deferred.make<PersistedServerOrigin>();
        yield* Effect.gen(function* () {
          const play = yield* Play.make(ServerScreen, {});
          yield* play
            .expect(Locator.testId("saved-server-status"))
            .toHaveText(/Reading the saved server/);
          if (draft !== undefined) {
            yield* play.fire(Locator.testId("server-address"), "input", {
              value: draft,
            });
          }
          yield* Deferred.succeed(loaded, origin);
          yield* TestHost.settle;
          yield* play
            .expect(Locator.testId("saved-server-status"))
            .toHaveText(/Check it before signing in/);
          expect(
            play.root.get(Locator.testId("server-address")).props?.value,
          ).toBe(draft ?? origin);
          yield* play
            .expect(Locator.testId("continue-to-sign-in"))
            .toBeAbsent();
        }).pipe(
          Effect.provide(platform(Deferred.await(loaded).pipe(Effect.asSome))),
        );
      }).pipe(Effect.scoped),
  );
}

for (const [reason, text] of [
  ["locked", /Unlock your device/],
  ["corrupt", /record is damaged/],
  ["unavailable", /storage is unavailable/],
  ["invalidOrigin", /address is invalid/],
] as const) {
  it.effect(
    `shows ${reason} without fallback and reads again only on explicit retry`,
    () =>
      Effect.gen(function* () {
        const reads = yield* Ref.make(0);
        const read = Ref.getAndUpdate(reads, (count) => count + 1).pipe(
          Effect.flatMap((count) =>
            count === 0
              ? Effect.fail(new SelectedServerStorageError({ reason }))
              : Effect.succeedSome(origin),
          ),
        );
        yield* Effect.gen(function* () {
          const play = yield* Play.make(ServerScreen, {});
          yield* play
            .expect(Locator.testId("saved-server-status"))
            .toHaveText(text);
          expect(
            play.root.get(Locator.testId("saved-server-status")).props?.role,
          ).toBe("alert");
          expect(
            play.root.get(Locator.testId("server-address")).props?.value,
          ).toBe("");
          const device = yield* TestDevice.TestDevice;
          device.setAppState("background");
          device.setAppState("active");
          yield* TestHost.settle;
          expect(yield* Ref.get(reads)).toBe(1);
          yield* play.fire(
            Locator.testId("retry-saved-server"),
            "activate",
            {},
          );
          yield* play
            .expect(Locator.testId("saved-server-status"))
            .toHaveText(/Check it before signing in/);
          expect(
            play.root.get(Locator.testId("server-address")).props?.value,
          ).toBe(origin);
          expect(yield* Ref.get(reads)).toBe(2);
          yield* play
            .expect(Locator.testId("continue-to-sign-in"))
            .toBeAbsent();
        }).pipe(Effect.provide(platform(read)));
      }).pipe(Effect.scoped),
  );
}

it.effect(
  "keeps guest downloads available while hydration is pending and after it fails",
  () =>
    Effect.gen(function* () {
      const loaded = yield* Deferred.make<
        Option.Option<PersistedServerOrigin>,
        SelectedServerStorageError
      >();
      yield* Effect.gen(function* () {
        const props = yield* RouterStack.props(AppRoute);
        const play = yield* Play.make(AppRoot, props);
        yield* play.fire(openDownloads, "activate", {});
        yield* play
          .expect(Locator.testId("guest-library-empty-title"))
          .toExist();
        yield* Deferred.fail(
          loaded,
          new SelectedServerStorageError({ reason: "locked" }),
        );
        yield* TestHost.settle;
        yield* play
          .expect(Locator.testId("guest-library-empty-title"))
          .toExist();
        yield* play.fire(Locator.testId("guest-library-back"), "activate", {});
        yield* play.fire(openServer, "activate", {});
        yield* play
          .expect(Locator.testId("saved-server-status"))
          .toHaveText(/Unlock your device/);
        yield* play.fire(Locator.testId("back-from-server"), "activate", {});
        yield* play.fire(openDownloads, "activate", {});
        yield* play
          .expect(Locator.testId("guest-library-empty-title"))
          .toExist();
        const account = yield* AccountSessionHost;
        expect(yield* account.currentBinding).toEqual(Option.none());
      }).pipe(Effect.provide(platform(Deferred.await(loaded))));
    }).pipe(Effect.scoped),
);

it.effect(
  "finishes a retried read after Back and reopen without replacing an edited draft",
  () =>
    Effect.gen(function* () {
      const reads = yield* Ref.make(0);
      const started = yield* Deferred.make<void>();
      const loaded = yield* Deferred.make<PersistedServerOrigin>();
      const read = Ref.getAndUpdate(reads, (count) => count + 1).pipe(
        Effect.flatMap((count) =>
          count === 0
            ? Effect.fail(new SelectedServerStorageError({ reason: "locked" }))
            : Deferred.succeed(started, undefined).pipe(
                Effect.andThen(Deferred.await(loaded)),
                Effect.asSome,
              ),
        ),
      );
      yield* Effect.gen(function* () {
        const props = yield* RouterStack.props(AppRoute);
        const play = yield* Play.make(AppRoot, props);
        yield* play.fire(openServer, "activate", {});
        yield* play
          .expect(Locator.testId("saved-server-status"))
          .toHaveText(/Unlock your device/);
        yield* play.fire(Locator.testId("retry-saved-server"), "activate", {});
        yield* Deferred.await(started);
        yield* play
          .expect(Locator.testId("saved-server-status"))
          .toHaveText(/Reading the saved server/);
        yield* play.fire(Locator.testId("back-from-server"), "activate", {});
        yield* play.expect(openDownloads).toExist();
        yield* play.fire(openServer, "activate", {});
        yield* play
          .expect(Locator.testId("saved-server-status"))
          .toHaveText(/Reading the saved server/);
        const draft = "http://localhost:3107";
        yield* play.fire(Locator.testId("server-address"), "input", {
          value: draft,
        });
        const host = yield* SavedServerHost;
        yield* host.retry;
        yield* host.retry;
        yield* Deferred.succeed(loaded, origin);
        yield* TestHost.settle;
        yield* play
          .expect(Locator.testId("saved-server-status"))
          .toHaveText(/Check it before signing in/);
        expect(
          play.root.get(Locator.testId("server-address")).props?.value,
        ).toBe(draft);
        expect(yield* Ref.get(reads)).toBe(2);
        yield* play.expect(Locator.testId("continue-to-sign-in")).toBeAbsent();
        const account = yield* AccountSessionHost;
        expect(yield* account.currentBinding).toEqual(Option.none());
      }).pipe(Effect.provide(platform(read)));
    }).pipe(Effect.scoped),
);
