import { Native, NativeRouter } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { expect, it } from "@effect/vitest";
import { Effect, Layer, Schema, Struct } from "effect";
import { Locator, Play, TestHost } from "effect/ui/testing";
import { AccountApi, AccountApiError } from "../src/account/AccountApi";
import { AppRoute } from "../src/app/Routes";
import {
  DisplayPages,
  DisplayTime,
  displayBoardState,
} from "../src/features/display/displayBoard";
import { ReadingDisplayScreen } from "../src/features/display/ReadingDisplayScreen";

const reply = <A>(result: Schema.ConstraintDecoder<A>, value: unknown) =>
  Schema.decodeUnknownEffect(result)(value).pipe(Effect.orDie);

const pages = {
  today: "2026-12-13",
  timeZone: "Europe/London",
  trackedFrom: "2026-12-10",
  visible: true,
  pendingGoalWords: 600,
  pendingGoalDay: "2026-12-14",
  history: [{ day: "2026-12-13", creditedWords: 1500, goalWords: 3000 }],
};

const time = {
  activeTimeMs: 5_400_000,
  readingDays: 4,
  partial: false,
};

it("builds the board from pages and time", () => {
  const board = displayBoardState(pages, time);
  expect(board.goalLine).toBe("5 pages to your goal");
  expect(board.week.map((bar) => bar.day)).toEqual([
    "2026-12-07",
    "2026-12-08",
    "2026-12-09",
    "2026-12-10",
    "2026-12-11",
    "2026-12-12",
    "2026-12-13",
  ]);
  expect(board.week.map((bar) => bar.tracked)).toEqual([
    false,
    false,
    false,
    true,
    true,
    true,
    true,
  ]);
  expect(board.week.at(-1)?.words).toBe(1500);
  expect(board.peak).toBe(1500);
  expect(board.pending).toBe("From December 14: 2 pages a day");
  expect(board.today).toBe("Sunday, December 13");
});

const switchLocator = Locator.make("keep screen on switch", (root) =>
  Locator.elements(root).filter(
    (node) => node.props?.accessibilityLabel === "Keep the screen on",
  ),
);

const displayCalls: Array<boolean> = [];

const displayModule = {
  setKeepAwake(enabled: boolean) {
    displayCalls.push(enabled);
  },
};

const deviceLayer = Layer.effect(
  Native.Device,
  Effect.map(Native.Device, (base): Native.Device =>
    Struct.assign(base, {
      module: (name: string): unknown =>
        name === "LyridDisplay" ? displayModule : base.module(name),
    }),
  ),
).pipe(Layer.provideMerge(TestDevice.layer("ios")));

const makeApi = (
  options: {
    readonly fail?: () => boolean;
    readonly calls?: Array<string>;
  } = {},
): typeof AccountApi.Service => ({
  start: Effect.succeed("signed_in"),
  account: Effect.succeed("reader"),
  signOut: Effect.die("Unexpected sign out"),
  origin: Effect.die("Unexpected origin"),
  query: (path, _args, result) => {
    options.calls?.push(path);
    if (options.fail?.() === true) {
      return Effect.fail(
        new AccountApiError({ reason: "offline", message: "offline" }),
      );
    }
    if (path === "readingPages:overview") return reply(result, pages);
    if (path === "stats:readingRoom") return reply(result, time);
    return Effect.die(`Unexpected query ${path}`);
  },
  mutation: () => Effect.die("Unexpected mutation"),
  action: () => Effect.die("Unexpected action"),
});

it.effect(
  "shows today, the week and the month, and toggles keep-awake while shown",
  () => {
    displayCalls.length = 0;
    const calls: Array<string> = [];
    const api = makeApi({ calls });
    return Effect.gen(function* () {
      const play = yield* Play.make(ReadingDisplayScreen, {
        canGoBack: true,
        active: true,
      });
      yield* TestHost.settle;
      expect(calls).toEqual(["readingPages:overview", "stats:readingRoom"]);
      yield* play.expect(Locator.text("Sunday, December 13")).toExist();
      yield* play.expect(Locator.text("5 pages to your goal")).toExist();
      yield* play.expect(Locator.text("5 / 10")).toExist();
      yield* play.expect(Locator.text("1 hour 30 minutes")).toExist();
      yield* play.expect(Locator.text("4 / 30")).toExist();
      yield* play
        .expect(Locator.text("From December 14: 2 pages a day"))
        .toExist();
      yield* play
        .expect(
          Locator.text(
            "300 words = 1 estimated page · Europe/London. Only saved reading counts. Page tracking from December 10, 2026.",
          ),
        )
        .toExist();
      const sunday = Locator.make("sunday bar", (root) =>
        Locator.elements(root).filter(
          (node) =>
            node.props?.accessibilityLabel === "Sunday, 5 estimated pages",
        ),
      );
      const monday = Locator.make("monday bar", (root) =>
        Locator.elements(root).filter(
          (node) => node.props?.accessibilityLabel === "Monday, not tracked",
        ),
      );
      yield* play.expect(sunday).toExist();
      yield* play.expect(monday).toExist();

      yield* play.fire(switchLocator, "change", { checked: true });
      yield* TestHost.settle;
      expect(displayCalls).toEqual([true]);

      play.root.setProps({ canGoBack: true, active: false });
      yield* TestHost.settle;
      expect(displayCalls).toEqual([true, false]);

      play.root.setProps({ canGoBack: true, active: true });
      yield* TestHost.settle;
      expect(displayCalls).toEqual([true, false, true]);
      expect(calls).toEqual([
        "readingPages:overview",
        "stats:readingRoom",
        "readingPages:overview",
        "stats:readingRoom",
      ]);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          TestHost.layer(),
          deviceLayer,
          Layer.succeed(AccountApi, api),
          NativeRouter.layer({
            routes: AppRoute,
            prefixes: ["lyrid-effect://"],
          }),
        ),
      ),
      Effect.scoped,
    );
  },
);

it.effect("keeps saved totals when the connection drops on refresh", () => {
  let fail = false;
  const api = makeApi({ fail: () => fail });
  return Effect.gen(function* () {
    const play = yield* Play.make(ReadingDisplayScreen, {
      canGoBack: true,
      active: true,
    });
    yield* TestHost.settle;
    yield* play.expect(Locator.text("5 pages to your goal")).toExist();

    fail = true;
    play.root.setProps({ canGoBack: true, active: false });
    play.root.setProps({ canGoBack: true, active: true });
    yield* TestHost.settle;
    yield* play.expect(Locator.text("5 pages to your goal")).toExist();
    yield* play.expect(Locator.text("Reconnecting · saved totals")).toExist();
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        TestHost.layer(),
        deviceLayer,
        Layer.succeed(AccountApi, api),
        NativeRouter.layer({ routes: AppRoute, prefixes: ["lyrid-effect://"] }),
      ),
    ),
    Effect.scoped,
  );
});

it("decodes the display schemas", () => {
  expect(Schema.decodeSync(DisplayPages)(pages)).toEqual(pages);
  expect(Schema.decodeSync(DisplayTime)(time)).toEqual(time);
});
