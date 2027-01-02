import { NativeRouter } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { Locator, Play, TestHost } from "effect/ui/testing";
import { AppRoute } from "../src/app/Routes";
import {
  type DownloadShelf,
  type DownloadStatus,
  Downloads,
} from "../src/downloads/Downloads";
import { OfflinePanel } from "../src/features/settings/OfflinePanel";

const switchLocator = Locator.make("keep unread switch", (root) =>
  Locator.elements(root).filter(
    (node) =>
      node.props?.accessibilityLabel === "Keep unread items on this device",
  ),
);

const readyShelf = (count: number): DownloadShelf => ({
  _tag: "Ready",
  items: Array.from({ length: count }, (_, index) => ({
    articleId: `a${index}`,
    title: `Article ${index}`,
    author: null,
  })),
});

it.effect("toggles automatic retention, syncs and clears from settings", () => {
  const calls: Array<string> = [];
  let shelf = readyShelf(2);
  let status: DownloadStatus = {
    enabled: true,
    syncing: false,
    online: true,
    kept: 2,
    total: 2,
    books: 0,
    failed: 0,
    syncedAt: Date.UTC(2027, 0, 2, 15, 30),
    problem: null,
    activity: null,
    summary: "2 unread items are on this device.",
    waiting: 2,
  };
  const downloads = Layer.mock(Downloads, {
    shelf: Effect.suspend(() => Effect.succeed(shelf)),
    status: Effect.suspend(() => Effect.succeed(status)),
    sync: (manual?: boolean) =>
      Effect.sync(() => {
        calls.push(`sync:${manual === true}`);
      }),
    turn: (on: boolean) =>
      Effect.sync(() => {
        calls.push(`turn:${on}`);
        status = Object.assign({}, status, {
          enabled: on,
          summary: on
            ? "2 unread items are on this device."
            : "Downloads are off. New articles and books aren’t kept here.",
        });
      }),
    clear: Effect.sync(() => {
      calls.push("clear");
      shelf = readyShelf(0);
      status = Object.assign({}, status, {
        kept: 0,
        total: 0,
        syncedAt: null,
        waiting: 0,
        summary: "Nothing is downloaded yet.",
      });
    }),
  });

  return Effect.gen(function* () {
    const play = yield* Play.make(OfflinePanel, { signedIn: true });
    yield* play
      .expect(Locator.text("2 unread items are on this device."))
      .toExist();
    yield* play
      .expect(Locator.text("2 items have changes waiting to sync."))
      .toExist();
    yield* play.expect(Locator.text(/Last synced/)).toExist();
    expect(play.root.get(switchLocator).props?.disabled).toBe(false);
    expect(play.root.get(switchLocator).props?.value).toBe(true);
    calls.length = 0;

    yield* play.fire(Locator.testId("row-sync"), "press");
    yield* TestHost.settle;
    expect(calls).toContain("sync:true");

    yield* play.fire(switchLocator, "change", { checked: false });
    yield* TestHost.settle;
    expect(calls).toContain("turn:false");
    expect(play.root.get(switchLocator).props?.value).toBe(false);
    yield* play
      .expect(
        Locator.text(
          "Downloads are off. New articles and books aren’t kept here.",
        ),
      )
      .toExist();

    yield* play.fire(switchLocator, "change", { checked: true });
    yield* TestHost.settle;
    expect(calls).toContain("turn:true");
    yield* play.expect(Locator.testId("row-sync")).toExist();

    yield* play.fire(Locator.testId("row-clear"), "press");
    const device = yield* TestDevice.TestDevice;
    device.answerAlert("Clear local copy");
    yield* TestHost.settle;
    expect(calls).toContain("clear");
    yield* play.expect(Locator.text("Nothing is downloaded yet.")).toExist();
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        TestHost.layer(),
        TestDevice.layer("ios"),
        downloads,
        NativeRouter.layer({ routes: AppRoute, prefixes: ["lyrid-effect://"] }),
      ),
    ),
    Effect.scoped,
  );
});
