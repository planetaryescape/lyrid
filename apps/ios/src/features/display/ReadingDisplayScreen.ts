import { Native } from "@effect/ui-native";
import { Progress, Switch } from "@effect/ui-native/kit";
import { Effect, Layer, Schema, Stream } from "effect";
import { Command, Component, Router, Subscription, UiSchema } from "effect/ui";
import { AccountApi, AccountStatus } from "../../account/AccountApi";
import { AppRoute } from "../../app/Routes";
import {
  edgeScreen,
  hairline,
  screenScroll,
  text,
  textButton,
  title,
  topBar,
} from "../../ui/pieces";
import { theme } from "../../ui/theme";
import { serif, type } from "../../ui/type";
import { currentRoomDate, formatPages } from "../room/roomHelpers";
import {
  type BoardState,
  DisplayPages,
  DisplayTime,
  displayBoardState,
  footerNote,
  readingDays,
  readingTime,
} from "./displayBoard";

const isKeepAwake = (
  value: unknown,
): value is { setKeepAwake: (enabled: boolean) => void } =>
  typeof value === "object" &&
  value !== null &&
  "setKeepAwake" in value &&
  typeof value.setKeepAwake === "function";

const setKeepAwake = (enabled: boolean) =>
  Native.Device.use((device) =>
    Effect.sync(() => {
      const found: unknown = device.module("LyridDisplay");
      if (isKeepAwake(found)) found.setKeepAwake(enabled);
    }),
  );

const keepAwakeSubscription = () =>
  Subscription.make(
    "display.keepAwake",
    Stream.fromEffect(
      Effect.acquireRelease(setKeepAwake(true), () => setKeepAwake(false)).pipe(
        Effect.andThen(Effect.never),
      ),
    ),
  );

const refreshTick = () =>
  Subscription.make(
    "display.tick",
    Stream.tick("20 seconds").pipe(
      Stream.drop(1),
      Stream.map(() => Message.Refresh()),
    ),
  );

const Message = UiSchema.TaggedEnum({
  Back: {},
  Refresh: {},
  AccountState: {
    status: Schema.Literals([
      "signed_in",
      "signed_out",
      "no_server",
      "offline",
    ]),
  },
  Loaded: { pages: DisplayPages, time: DisplayTime },
  LoadFailed: {},
  ActiveChanged: { active: Schema.Boolean },
  ToggleAwake: { awake: Schema.Boolean },
  OpenSignIn: {},
  OpenServer: {},
  OpenRoom: {},
});

class LoadDisplay extends Command.Service<LoadDisplay>()(
  "ReadingDisplay.load",
  {
    success: Schema.Union([
      Message.cases.AccountState,
      Message.cases.Loaded,
      Message.cases.LoadFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) => () =>
        Effect.gen(function* () {
          const status = yield* api.start;
          if (status !== "signed_in") {
            return Message.AccountState({ status });
          }
          const date = currentRoomDate();
          const pages = yield* api.query(
            "readingPages:overview",
            { timeZone: date.timeZone, today: date.today, days: 30 },
            DisplayPages,
          );
          const time = yield* api.query(
            "stats:readingRoom",
            {
              timeZone: pages.timeZone,
              today: pages.today,
              period: "30days",
            },
            DisplayTime,
          );
          return Message.Loaded({ pages, time });
        }).pipe(Effect.orElseSucceed(() => Message.LoadFailed())),
    ),
  );
}

function metricRow<M>(h: Native.H<M>, label: string, value: string) {
  return h.view
    .style({
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 12,
    })
    .children(
      text(h, label, type.body, theme.ink),
      text(h, value, type.body, theme.muted),
    );
}

function weekChart<M>(h: Native.H<M>, board: BoardState, today: string | null) {
  return h.view
    .style({ flexDirection: "row", alignItems: "flex-end", gap: 8 })
    .children(
      ...board.week.map((bar) => {
        const height =
          bar.words > 0 ? Math.max(5, (120 * bar.words) / board.peak) : 0;
        return h.view
          .key(bar.day)
          .prop("accessible", true)
          .prop("accessibilityLabel", bar.spoken)
          .style({ flex: 1, alignItems: "center", gap: 6 })
          .children(
            text(h, bar.value, type.caption, theme.muted)
              .prop("numberOfLines", 1)
              .prop("minimumFontScale", 0.6),
            h.view
              .style({
                width: "100%",
                height: 120,
                borderRadius: 4,
                backgroundColor: theme.chip,
                justifyContent: "flex-end",
                overflow: "hidden",
              })
              .children(
                h.view.style({
                  width: "100%",
                  height,
                  borderRadius: 4,
                  backgroundColor: bar.day === today ? theme.ink : theme.pencil,
                }),
              ),
            text(h, bar.name, type.caption, theme.muted)
              .prop("numberOfLines", 1)
              .prop("minimumFontScale", 0.6),
          );
      }),
    );
}

const ReadingDisplayView = Native.component({
  name: "ReadingDisplayView",
  props: Schema.Struct({
    canGoBack: Schema.Boolean,
    active: Schema.Boolean,
  }),
  model: Schema.Struct({
    status: Schema.NullOr(AccountStatus),
    active: Schema.Boolean,
    pages: Schema.NullOr(DisplayPages),
    time: Schema.NullOr(DisplayTime),
    failed: Schema.Boolean,
    awake: Schema.Boolean,
  }),
  message: Message,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      status: null,
      active: $.props.active,
      pages: null,
      time: null,
      failed: false,
      awake: false,
    }).run(LoadDisplay.make({})),
  onPropsChange: (props, previous) =>
    props.active === previous.active
      ? undefined
      : Message.ActiveChanged({ active: props.active }),
  subscriptions: ({ model }) => [
    model.active && refreshTick(),
    model.active && model.awake && keepAwakeSubscription(),
  ],
  update: {
    Back: ($) => $.run(Router.Back.make().pipe(Command.asNoop)),
    Refresh: ($) => ($.model.active ? $.run(LoadDisplay.make({})) : $),
    AccountState: ($, { status }) =>
      $.evolve({
        status,
        pages: null,
        time: null,
        failed: status === "offline",
      }),
    Loaded: ($, { pages, time }) =>
      $.evolve({ status: "signed_in", pages, time, failed: false }),
    LoadFailed: ($) => $.evolve({ status: "signed_in", failed: true }),
    ActiveChanged: ($, { active }) => {
      if ($.model.active === active) return $;
      const next = $.evolve({ active });
      return active ? next.run(LoadDisplay.make({})) : next;
    },
    ToggleAwake: ($, { awake }) => $.evolve({ awake }),
    OpenSignIn: ($) =>
      $.run(Router.push(AppRoute, AppRoute.SignIn()).pipe(Command.asNoop)),
    OpenServer: ($) =>
      $.run(Router.push(AppRoute, AppRoute.Server()).pipe(Command.asNoop)),
    OpenRoom: ($) =>
      $.run(Router.push(AppRoute, AppRoute.ReadingRoom()).pipe(Command.asNoop)),
  },
  view: (h, model) => {
    const board = displayBoardState(model.pages, model.time);
    const today = model.pages?.today ?? null;
    const headerRight =
      model.status === "signed_out"
        ? textButton(h, {
            label: "Sign in",
            onPress: Message.OpenSignIn(),
          })
        : model.status === "no_server"
          ? textButton(h, {
              label: "Connect your account",
              onPress: Message.OpenServer(),
            })
          : model.status === "offline" || model.failed
            ? text(
                h,
                model.pages === null
                  ? "Reconnecting…"
                  : "Reconnecting · saved totals",
                type.subheadline,
                theme.muted,
              )
            : false;
    return edgeScreen(h).children(
      topBar(h, {
        title: "Today’s reading",
        ...(h.props.canGoBack ? { back: Message.Back() } : {}),
      }),
      screenScroll(h)
        .prop("contentContainerStyle", {
          paddingHorizontal: 24,
          paddingTop: 6,
          paddingBottom: 48,
          gap: 0,
        })
        .children(
          h.view
            .style({
              width: "100%",
              maxWidth: 660,
              alignSelf: "center",
              gap: 32,
            })
            .children(
              h.view.style({ gap: 10 }).children(
                h.view
                  .style({
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                    minHeight: 24,
                  })
                  .children(
                    text(h, board.today, type.subheadline, theme.muted),
                    headerRight,
                  ),
                h.view
                  .style({
                    flexDirection: "row",
                    alignItems: "baseline",
                    gap: 12,
                  })
                  .children(
                    text(
                      h,
                      model.pages === null ? "—" : formatPages(board.words),
                      {
                        fontFamily: serif,
                        fontSize: 112,
                        lineHeight: 118,
                        fontWeight: "300",
                      },
                      theme.ink,
                    ).prop("numberOfLines", 1),
                    text(h, "estimated pages", type.subheadline, theme.muted),
                  ),
                h.view
                  .style({
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                  })
                  .children(
                    text(h, board.goalLine, type.title2, theme.ink),
                    board.goal !== null &&
                      text(
                        h,
                        `${formatPages(board.words)} / ${formatPages(board.goal)}`,
                        type.body,
                        theme.muted,
                      ).prop("numberOfLines", 1),
                  ),
                board.goal !== null &&
                  board.goal > 0 &&
                  Progress(h, {
                    props: {
                      value: Math.min(board.words, board.goal) / board.goal,
                      tint: theme.ink,
                    },
                  }).prop("accessibilityLabel", "Today’s page goal"),
                board.pending !== null &&
                  text(h, board.pending, type.footnote, theme.muted),
              ),
              h.view.style({ gap: 14 }).children(
                h.view
                  .style({
                    flexDirection: "row",
                    alignItems: "baseline",
                    justifyContent: "space-between",
                    gap: 12,
                  })
                  .children(
                    title(h, "The last seven days", {
                      fontFamily: serif,
                      fontSize: 20,
                      lineHeight: 26,
                    }),
                    model.pages !== null &&
                      text(
                        h,
                        `${formatPages(board.weekTotal)} pages`,
                        type.subheadline,
                        theme.muted,
                      ),
                  ),
                model.pages !== null && weekChart(h, board, today),
              ),
              h.view.style({ gap: 12 }).children(
                title(h, "Last 30 days", {
                  fontFamily: serif,
                  fontSize: 20,
                  lineHeight: 26,
                }),
                metricRow(h, "Reading time", readingTime(model.time)),
                metricRow(h, "Days with reading", readingDays(model.time)),
                model.time?.partial === true &&
                  text(
                    h,
                    "Time and days cover your most recent visits only.",
                    type.footnote,
                    theme.muted,
                  ),
              ),
              h.view.style({ gap: 12 }).children(
                hairline(h),
                h.view
                  .style({
                    minHeight: 44,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 14,
                  })
                  .children(
                    text(
                      h,
                      "Keep the screen on",
                      { ...type.body, flex: 1 },
                      theme.ink,
                    ),
                    Switch(h, {
                      props: {
                        checked: model.awake,
                        trackColor: { true: theme.ink },
                      },
                      onToggle: ({ checked }) =>
                        Message.ToggleAwake({ awake: checked }),
                    })
                      .prop("accessibilityLabel", "Keep the screen on")
                      .style({ alignSelf: "center" }),
                  ),
                textButton(h, {
                  label: "Goals and stats",
                  onPress: Message.OpenRoom(),
                }),
                text(h, footerNote(model.pages), type.footnote, theme.muted),
              ),
            ),
        ),
    );
  },
});

export const ReadingDisplayScreen = Component.provide(
  ReadingDisplayView,
  LoadDisplay.layer,
);
