import { Native } from "@effect/ui-native";
import { Alert, Modal, Progress, Segmented } from "@effect/ui-native/kit";
import { Effect, Layer, Result, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { AccountApi, AccountStatus } from "../../account/AccountApi";
import { AppRoute } from "../../app/Routes";
import {
  alert,
  body,
  button,
  caption,
  colors,
  heading,
  inputStyle,
  page,
  row,
  scrollBody,
  section,
} from "../kit";
import {
  computeStreaks,
  currentRoomDate,
  daysInPeriod,
  formatDayLabel,
  formatPages,
  formatReadingSummary,
  formatTimestampDate,
  formatTodayPages,
  parseGoalPages,
  periodDays,
  periodFromIndex,
  periodIndex,
  plural,
  ROOM_PERIODS,
  RoomPeriod,
} from "./roomHelpers";

const LengthSplit = Schema.Struct({
  short: Schema.Finite,
  middle: Schema.Finite,
  long: Schema.Finite,
});

const FeedReport = Schema.Struct({
  feedId: Schema.String,
  title: Schema.String,
  offered: Schema.Finite,
  opened: Schema.Finite,
  finished: Schema.Finite,
  skipsMost: Schema.Boolean,
});

const RoomTime = Schema.Struct({
  activeTimeMs: Schema.Finite,
  readingDays: Schema.Finite,
  heat: Schema.Array(Schema.Finite),
  shortSlots: Schema.Array(Schema.Finite),
  longSlots: Schema.Array(Schema.Finite),
  weekday: LengthSplit,
  weekend: LengthSplit,
  partial: Schema.Boolean,
  readsPartial: Schema.Boolean,
  feeds: Schema.Array(FeedReport),
});

const PageDay = Schema.Struct({
  day: Schema.String,
  creditedWords: Schema.Finite,
  goalWords: Schema.NullOr(Schema.Finite),
});

const RoomPages = Schema.Struct({
  today: Schema.String,
  timeZone: Schema.String,
  trackedFrom: Schema.NullOr(Schema.String),
  visible: Schema.Boolean,
  goalWords: Schema.NullOr(Schema.Finite),
  pendingGoalWords: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  pendingGoalDay: Schema.optionalKey(Schema.NullOr(Schema.String)),
  history: Schema.Array(PageDay),
});

const HabitChoice = Schema.Struct({
  minutes: Schema.Finite,
  count: Schema.Finite,
});

const RoomHabits = Schema.Struct({
  timesChosen: Schema.Array(HabitChoice),
  anotherPresses: Schema.Finite,
  finishes: Schema.Finite,
  leftUnfinished: Schema.Finite,
  partial: Schema.Boolean,
});

const RoomTopic = Schema.Struct({
  name: Schema.String,
  minutes: Schema.Finite,
  articles: Schema.Finite,
  finished: Schema.Finite,
  skipped: Schema.Finite,
  outcomesPartial: Schema.Boolean,
});

const RoomMerge = Schema.Struct({
  suggestionId: Schema.String,
  into: Schema.String,
  from: Schema.String,
  strong: Schema.Boolean,
  merging: Schema.Boolean,
});

const LingerTopic = Schema.Struct({
  name: Schema.String,
  secondsPerParagraph: Schema.Finite,
  paragraphs: Schema.Finite,
  articles: Schema.Finite,
});

const RoomLinger = Schema.Struct({
  topics: Schema.Array(LingerTopic),
  partial: Schema.Boolean,
});

const EngagementArticle = Schema.Struct({
  articleId: Schema.String,
  title: Schema.String,
  personalHighlights: Schema.Finite,
  personalUnderlines: Schema.Finite,
  notes: Schema.Finite,
  aiMarginNotes: Schema.Finite,
  importedHighlights: Schema.Finite,
  importedUnderlines: Schema.Finite,
  personalMarksPerThousandWords: Schema.NullOr(Schema.Finite),
  lastImportedAt: Schema.NullOr(Schema.Finite),
  lastPersonalAt: Schema.NullOr(Schema.Finite),
  wordCount: Schema.NullOr(Schema.Finite),
});

const RoomEngagement = Schema.Struct({
  articles: Schema.Array(EngagementArticle),
  partial: Schema.Boolean,
  articlesPartial: Schema.Boolean,
});

const PanelResult = <A extends Schema.Top>(schema: A) =>
  Schema.Struct({
    value: Schema.NullOr(schema),
    error: Schema.NullOr(Schema.String),
  });

const Message = UiSchema.TaggedEnum({
  Back: {},
  OpenDictionary: {},
  OpenSources: {},
  OpenArticle: { articleId: Schema.String },
  OpenSignIn: {},
  OpenServer: {},
  AccountState: { status: AccountStatus },
  RoomLoaded: {
    time: PanelResult(RoomTime),
    pages: PanelResult(RoomPages),
    habits: PanelResult(RoomHabits),
    topics: PanelResult(Schema.Array(RoomTopic)),
    merges: PanelResult(Schema.Array(RoomMerge)),
    linger: PanelResult(RoomLinger),
    engagement: PanelResult(RoomEngagement),
  },
  SelectPeriod: { index: Schema.Finite },
  SelectMeasure: { index: Schema.Finite },
  Refresh: {},
  ToggleDailyHistory: {},
  ToggleFeeds: {},
  OpenGoalEditor: {},
  CloseGoalEditor: {},
  GoalDraftChanged: { text: Schema.String },
  SaveGoal: {},
  AskTurnOffGoal: {},
  TurnOffGoalConfirmed: { confirmed: Schema.Boolean },
  GoalSaved: {},
  GoalSaveFailed: { message: Schema.String },
  AskMergeTopics: {
    suggestionId: Schema.String,
    from: Schema.String,
    into: Schema.String,
  },
  MergeTopicsConfirmed: {
    suggestionId: Schema.String,
    confirmed: Schema.Boolean,
  },
  KeepBothTopics: { suggestionId: Schema.String },
  MergeDecided: {},
  MergeFailed: { message: Schema.String },
});

const runPanel = <A>(request: Effect.Effect<A, { readonly message: string }>) =>
  request.pipe(
    Effect.match({
      onSuccess: (value) => ({ value, error: null }),
      onFailure: ({ message }) => ({ value: null, error: message }),
    }),
  );

class LoadRoom extends Command.Service<LoadRoom>()("ReadingRoom.load", {
  args: {
    period: RoomPeriod,
    timeZone: Schema.String,
    today: Schema.String,
    days: Schema.Finite,
  },
  success: Schema.Union([Message.cases.AccountState, Message.cases.RoomLoaded]),
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ period, timeZone, today, days }) =>
          Effect.gen(function* () {
            const status = yield* api.start;
            if (status !== "signed_in") {
              return Message.AccountState({ status });
            }
            const args = { timeZone, today, period };
            const [time, pages, habits, topics, merges, linger, engagement] =
              yield* Effect.all(
                [
                  runPanel(api.query("stats:readingRoom", args, RoomTime)),
                  runPanel(
                    api.query(
                      "readingPages:overview",
                      { today, timeZone, days },
                      RoomPages,
                    ),
                  ),
                  runPanel(
                    api.query("readingHabits:readingHabits", args, RoomHabits),
                  ),
                  runPanel(
                    api.query(
                      "stats:readingTopics",
                      args,
                      Schema.Array(RoomTopic),
                    ),
                  ),
                  runPanel(
                    api.query("tagMerge:pending", {}, Schema.Array(RoomMerge)),
                  ),
                  runPanel(
                    api.query("readingHabits:readingLinger", args, RoomLinger),
                  ),
                  runPanel(
                    api.query("stats:readingEngagement", args, RoomEngagement),
                  ),
                ],
                { concurrency: "unbounded" },
              );
            return Message.RoomLoaded({
              time,
              pages,
              habits,
              topics,
              merges,
              linger,
              engagement,
            });
          }),
    ),
  );
}

class SaveGoal extends Command.Service<SaveGoal>()("ReadingRoom.saveGoal", {
  args: {
    timeZone: Schema.String,
    pages: Schema.NullOr(Schema.Finite),
  },
  success: Schema.Union([
    Message.cases.GoalSaved,
    Message.cases.GoalSaveFailed,
  ]),
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ timeZone, pages }) =>
          api
            .mutation("readingPages:setGoal", { timeZone, pages }, Schema.Null)
            .pipe(
              Effect.match({
                onSuccess: () => Message.GoalSaved(),
                onFailure: ({ message }) =>
                  Message.GoalSaveFailed({
                    message: `Could not save your goal. ${message}`,
                  }),
              }),
            ),
    ),
  );
}

class DecideMerge extends Command.Service<DecideMerge>()(
  "ReadingRoom.decideMerge",
  {
    args: {
      suggestionId: Schema.String,
      merge: Schema.Boolean,
    },
    success: Schema.Union([
      Message.cases.MergeDecided,
      Message.cases.MergeFailed,
    ]),
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ suggestionId, merge }) =>
          api
            .mutation(
              merge ? "tagMerge:accept" : "tagMerge:keepBoth",
              { suggestionId },
              Schema.Null,
            )
            .pipe(
              Effect.match({
                onSuccess: () => Message.MergeDecided(),
                onFailure: ({ message }) =>
                  Message.MergeFailed({
                    message: `Could not save your choice. ${message}`,
                  }),
              }),
            ),
    ),
  );
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MEASURES = ["Minutes", "Short reads", "Long reads"];

const makeLoadCommand = (period: RoomPeriod) => {
  const date = currentRoomDate();
  return LoadRoom.make({
    period,
    timeZone: date.timeZone,
    today: date.today,
    days: periodDays(period),
  });
};

const currentDayOf = (pages: typeof RoomPages.Type) => {
  const scheduled =
    pages.pendingGoalDay !== undefined &&
    pages.pendingGoalDay !== null &&
    pages.pendingGoalDay <= pages.today
      ? (pages.pendingGoalWords ?? null)
      : pages.goalWords;
  return (
    pages.history.find((entry) => entry.day === pages.today) ?? {
      day: pages.today,
      creditedWords: 0,
      goalWords: scheduled,
    }
  );
};

const daySummaryText = (pages: typeof RoomPages.Type, day: string): string => {
  if (pages.trackedFrom === null || day < pages.trackedFrom) {
    return "Not tracked";
  }
  const entry = pages.history.find((item) => item.day === day);
  if (entry === undefined) return "0";
  const count = formatPages(entry.creditedWords);
  if (entry.goalWords === null) return count;
  const reached = entry.creditedWords >= entry.goalWords ? " · Reached" : "";
  return `${count} of ${formatPages(entry.goalWords)}${reached}`;
};

const divider = <M>(h: Native.H<M>) =>
  h.view.style({ height: 1, backgroundColor: colors.line });

const statPair = <M>(h: Native.H<M>, label: string, value: string) =>
  h.view
    .style({
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "center",
      paddingVertical: 4,
      gap: 12,
    })
    .children(
      body(h, label),
      h.text
        .style({ color: colors.soft, fontSize: 16, fontWeight: "500" })
        .children(value),
    );

function heatFor(
  time: typeof RoomTime.Type | null,
  measure: number,
): ReadonlyArray<number> {
  if (time === null) return [];
  if (measure === 1) return time.shortSlots;
  return measure === 2 ? time.longSlots : time.heat;
}

const ReadingRoomView = Native.component({
  name: "ReadingRoomView",
  props: Schema.Struct({ canGoBack: Schema.Boolean }),
  model: Schema.Struct({
    status: Schema.NullOr(AccountStatus),
    period: RoomPeriod,
    measure: Schema.Finite,
    loading: Schema.Boolean,
    time: Schema.NullOr(RoomTime),
    timeError: Schema.NullOr(Schema.String),
    pages: Schema.NullOr(RoomPages),
    pagesError: Schema.NullOr(Schema.String),
    habits: Schema.NullOr(RoomHabits),
    habitsError: Schema.NullOr(Schema.String),
    topics: Schema.NullOr(Schema.Array(RoomTopic)),
    topicsError: Schema.NullOr(Schema.String),
    merges: Schema.NullOr(Schema.Array(RoomMerge)),
    mergesError: Schema.NullOr(Schema.String),
    linger: Schema.NullOr(RoomLinger),
    lingerError: Schema.NullOr(Schema.String),
    engagement: Schema.NullOr(RoomEngagement),
    engagementError: Schema.NullOr(Schema.String),
    showDailyHistory: Schema.Boolean,
    showFeeds: Schema.Boolean,
    editingGoal: Schema.Boolean,
    goalDraft: Schema.String,
    savingGoal: Schema.Boolean,
    goalSaveError: Schema.NullOr(Schema.String),
    decidingMerge: Schema.Boolean,
    mergeError: Schema.NullOr(Schema.String),
  }),
  message: Message,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      status: null,
      period: "month",
      measure: 0,
      loading: true,
      time: null,
      timeError: null,
      pages: null,
      pagesError: null,
      habits: null,
      habitsError: null,
      topics: null,
      topicsError: null,
      merges: null,
      mergesError: null,
      linger: null,
      lingerError: null,
      engagement: null,
      engagementError: null,
      showDailyHistory: false,
      showFeeds: false,
      editingGoal: false,
      goalDraft: "",
      savingGoal: false,
      goalSaveError: null,
      decidingMerge: false,
      mergeError: null,
    }).run(makeLoadCommand("month")),
  update: {
    Back: ($) => $.run(Router.Back.make().pipe(Command.asNoop)),
    OpenDictionary: ($) =>
      $.run(Router.push(AppRoute, AppRoute.Dictionary()).pipe(Command.asNoop)),
    OpenSources: ($) =>
      $.run(Router.push(AppRoute, AppRoute.Sources()).pipe(Command.asNoop)),
    OpenArticle: ($, { articleId }) =>
      $.run(
        Router.push(AppRoute, AppRoute.Article({ params: { articleId } })).pipe(
          Command.asNoop,
        ),
      ),
    OpenSignIn: ($) =>
      $.run(Router.push(AppRoute, AppRoute.SignIn()).pipe(Command.asNoop)),
    OpenServer: ($) =>
      $.run(Router.push(AppRoute, AppRoute.Server()).pipe(Command.asNoop)),
    AccountState: ($, { status }) => $.evolve({ status, loading: false }),
    RoomLoaded: (
      $,
      { time, pages, habits, topics, merges, linger, engagement },
    ) =>
      $.evolve({
        status: "signed_in",
        loading: false,
        time: time.value,
        timeError: time.error,
        pages: pages.value,
        pagesError: pages.error,
        habits: habits.value,
        habitsError: habits.error,
        topics: topics.value,
        topicsError: topics.error,
        merges: merges.value,
        mergesError: merges.error,
        linger: linger.value,
        lingerError: linger.error,
        engagement: engagement.value,
        engagementError: engagement.error,
      }),
    SelectPeriod: ($, { index }) => {
      const next = periodFromIndex(index);
      if (next === $.model.period) return $;
      return $.evolve({
        period: next,
        loading: true,
        timeError: null,
        pagesError: null,
        habitsError: null,
        topicsError: null,
        mergesError: null,
        lingerError: null,
        engagementError: null,
      }).run(makeLoadCommand(next));
    },
    SelectMeasure: ($, { index }) =>
      $.evolve({ measure: index >= 0 && index < MEASURES.length ? index : 0 }),
    Refresh: ($) =>
      $.evolve({
        loading: true,
        timeError: null,
        pagesError: null,
        habitsError: null,
        topicsError: null,
        mergesError: null,
        lingerError: null,
        engagementError: null,
        mergeError: null,
      }).run(makeLoadCommand($.model.period)),
    ToggleDailyHistory: ($) =>
      $.evolve({ showDailyHistory: !$.model.showDailyHistory }),
    ToggleFeeds: ($) => $.evolve({ showFeeds: !$.model.showFeeds }),
    OpenGoalEditor: ($) => {
      if ($.model.pages === null) return $;
      const day = currentDayOf($.model.pages);
      const existingWords =
        $.model.pages.pendingGoalWords ?? day.goalWords ?? 3000;
      const initialPages = Math.max(1, Math.round(existingWords / 300));
      return $.evolve({
        editingGoal: true,
        goalDraft: String(initialPages),
        goalSaveError: null,
      });
    },
    CloseGoalEditor: ($) =>
      $.model.savingGoal
        ? $
        : $.evolve({ editingGoal: false, goalSaveError: null }),
    GoalDraftChanged: ($, { text }) =>
      $.model.savingGoal
        ? $
        : $.evolve({ goalDraft: text, goalSaveError: null }),
    SaveGoal: ($) => {
      if ($.model.savingGoal || $.model.pages === null) return $;
      const parsed = parseGoalPages($.model.goalDraft);
      if (parsed === null) {
        return $.evolve({
          goalSaveError: "Enter a whole number from 1 to 1,000.",
        });
      }
      return $.evolve({ savingGoal: true, goalSaveError: null }).run(
        SaveGoal.make({ timeZone: $.model.pages.timeZone, pages: parsed }),
      );
    },
    AskTurnOffGoal: ($) => {
      if ($.model.savingGoal || $.model.pages === null) return $;
      return $.run(
        Alert.Alert.make({
          title: "Turn off daily goal?",
          message:
            "Turning off your goal hides it now and keeps your daily history.",
          buttons: [
            { id: "cancel", text: "Keep goal", style: "cancel" },
            { id: "off", text: "Turn off goal", style: "destructive" },
          ],
        }).pipe(
          Command.map((pressed) =>
            Message.TurnOffGoalConfirmed({
              confirmed: Result.getOrUndefined(pressed) === "off",
            }),
          ),
        ),
      );
    },
    TurnOffGoalConfirmed: ($, { confirmed }) => {
      if (!confirmed || $.model.savingGoal || $.model.pages === null) return $;
      return $.evolve({ savingGoal: true, goalSaveError: null }).run(
        SaveGoal.make({ timeZone: $.model.pages.timeZone, pages: null }),
      );
    },
    GoalSaved: ($) =>
      $.evolve({
        editingGoal: false,
        savingGoal: false,
        goalSaveError: null,
        loading: true,
      }).run(makeLoadCommand($.model.period)),
    GoalSaveFailed: ($, { message }) =>
      $.evolve({ savingGoal: false, goalSaveError: message }),
    AskMergeTopics: ($, { suggestionId, from, into }) => {
      if ($.model.decidingMerge) return $;
      return $.run(
        Alert.Alert.make({
          title: `Merge "${from}" into "${into}"?`,
          message: `Merging moves article links to "${into}" and cannot be undone.`,
          buttons: [
            { id: "cancel", text: "Cancel", style: "cancel" },
            { id: "merge", text: "Merge topics", style: "destructive" },
          ],
        }).pipe(
          Command.map((pressed) =>
            Message.MergeTopicsConfirmed({
              suggestionId,
              confirmed: Result.getOrUndefined(pressed) === "merge",
            }),
          ),
        ),
      );
    },
    MergeTopicsConfirmed: ($, { suggestionId, confirmed }) => {
      if (!confirmed || $.model.decidingMerge) return $;
      return $.evolve({ decidingMerge: true, mergeError: null }).run(
        DecideMerge.make({ suggestionId, merge: true }),
      );
    },
    KeepBothTopics: ($, { suggestionId }) => {
      if ($.model.decidingMerge) return $;
      return $.evolve({ decidingMerge: true, mergeError: null }).run(
        DecideMerge.make({ suggestionId, merge: false }),
      );
    },
    MergeDecided: ($) =>
      $.evolve({ decidingMerge: false, mergeError: null, loading: true }).run(
        makeLoadCommand($.model.period),
      ),
    MergeFailed: ($, { message }) =>
      $.evolve({ decidingMerge: false, mergeError: message }),
  },
  view: (h, model) => {
    const errors = [
      model.timeError,
      model.pagesError,
      model.habitsError,
      model.topicsError,
      model.mergesError,
      model.lingerError,
      model.engagementError,
    ].filter((item) => item !== null);
    const widespreadFailure = errors.length > 2;

    const heatValues = heatFor(model.time, model.measure);
    const heatPeak = heatValues.reduce((max, value) => Math.max(max, value), 0);

    const pagesDay = model.pages !== null ? currentDayOf(model.pages) : null;
    const streaks =
      model.pages !== null
        ? computeStreaks(model.pages.today, model.pages.history)
        : null;
    const firstMerge = model.merges?.[0] ?? null;
    const maxTopicMinutes = Math.max(0.1, model.topics?.[0]?.minutes ?? 0);
    const parsedDraft = parseGoalPages(model.goalDraft);

    return page(h).children(
      scrollBody(h).children(
        h.view
          .style({
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 12,
          })
          .children(
            h.view
              .style({ flexDirection: "row", gap: 12 })
              .children(
                h.props.canGoBack && button(h, "Back", Message.Back()),
                button(h, "Dictionary", Message.OpenDictionary()),
              ),
            button(h, "Refresh", Message.Refresh(), {
              disabled: model.loading,
            }),
          ),
        heading(h, "Your reading"),
        model.status === null &&
          model.loading &&
          caption(h, "Loading your reading..."),
        model.status === "no_server" &&
          h.view.style({ gap: 12 }).children(
            body(h, "Connect your account to see your reading."),
            button(h, "Connect your account", Message.OpenServer(), {
              primary: true,
            }),
          ),
        model.status === "signed_out" &&
          h.view
            .style({ gap: 12 })
            .children(
              body(h, "Sign in to see your reading."),
              button(h, "Sign in", Message.OpenSignIn(), { primary: true }),
            ),
        model.status === "offline" &&
          h.view
            .style({ gap: 12 })
            .children(
              alert(
                h,
                "Could not reach your server. Check your connection and try again.",
              ),
              button(h, "Try again", Message.Refresh()),
            ),
        model.status === "signed_in" &&
          h.view.style({ gap: 20 }).children(
            Segmented(h, {
              props: {
                segments: ROOM_PERIODS.map((item) => item.label),
                selected: periodIndex(model.period),
                disabled: model.loading,
              },
              onChange: ({ index }) => Message.SelectPeriod({ index }),
            }),
            model.loading && caption(h, "Loading reading reports..."),
            widespreadFailure &&
              h.view
                .style({ gap: 10 })
                .children(
                  alert(h, "Could not load your reading. Try again."),
                  button(h, "Try again", Message.Refresh()),
                ),
            !widespreadFailure &&
              model.timeError !== null &&
              h.view
                .style({ gap: 8 })
                .children(
                  alert(h, `Could not load reading time. ${model.timeError}`),
                  button(h, "Try again", Message.Refresh()),
                ),
            model.time !== null &&
              h.view.style({ gap: 14 }).children(
                h.text
                  .style({
                    color: colors.ink,
                    fontSize: 22,
                    lineHeight: 30,
                    fontWeight: "500",
                  })
                  .children(
                    formatReadingSummary(
                      model.time.activeTimeMs,
                      model.time.readingDays,
                      model.period,
                    ),
                  ),
                (model.time.partial || model.time.readsPartial) &&
                  caption(
                    h,
                    model.time.partial
                      ? "This period has more visits than the room reads, so it shows the most recent ones. Choose a shorter period for every visit."
                      : "Short against long counts your most recent reads only.",
                  ),
                model.time.readingDays > 0 &&
                  h.view.style({ gap: 12 }).children(
                    divider(h),
                    section(h, "When you read"),
                    Segmented(h, {
                      props: {
                        segments: MEASURES,
                        selected: model.measure,
                      },
                      onChange: ({ index }) => Message.SelectMeasure({ index }),
                    }),
                    heatValues.length === 168 && heatPeak > 0
                      ? h.view.style({ gap: 4 }).children(
                          h.view
                            .style({
                              flexDirection: "row",
                              paddingLeft: 40,
                              justifyContent: "space-between",
                            })
                            .children(
                              caption(h, "0"),
                              caption(h, "6"),
                              caption(h, "12"),
                              caption(h, "18"),
                            ),
                          ...WEEKDAYS.map((dayName, dayIndex) => {
                            const rowValues = heatValues.slice(
                              dayIndex * 24,
                              dayIndex * 24 + 24,
                            );
                            return h.view
                              .key(dayName)
                              .style({
                                flexDirection: "row",
                                alignItems: "center",
                                gap: 2,
                              })
                              .children(
                                h.text
                                  .style({
                                    width: 38,
                                    color: colors.soft,
                                    fontSize: 12,
                                  })
                                  .children(dayName),
                                ...rowValues.map((value, hour) =>
                                  h.view.key(`${dayName}-${hour}`).style({
                                    flex: 1,
                                    height: 18,
                                    borderRadius: 2,
                                    backgroundColor: colors.ink,
                                    opacity:
                                      value === 0
                                        ? 0.08
                                        : 0.22 + (0.78 * value) / heatPeak,
                                  }),
                                ),
                              );
                          }),
                        )
                      : caption(h, "No activity for this measure."),
                    caption(
                      h,
                      "Stronger color means more activity. Each visit counts toward the hour it began.",
                    ),
                    statPair(
                      h,
                      "Weekdays (short / medium / long)",
                      `${model.time.weekday.short} / ${model.time.weekday.middle} / ${model.time.weekday.long}`,
                    ),
                    statPair(
                      h,
                      "Weekends (short / medium / long)",
                      `${model.time.weekend.short} / ${model.time.weekend.middle} / ${model.time.weekend.long}`,
                    ),
                  ),
                model.time.feeds.length > 0 &&
                  h.view.style({ gap: 10 }).children(
                    divider(h),
                    section(h, "Your sources"),
                    caption(h, "All time"),
                    button(
                      h,
                      model.showFeeds ? "Hide feeds" : "Show feeds",
                      Message.ToggleFeeds(),
                    ),
                    model.showFeeds &&
                      h.view.style({ gap: 12 }).children(
                        ...model.time.feeds.map((feed) =>
                          h.view
                            .key(feed.feedId)
                            .style({
                              gap: 4,
                              paddingBottom: 10,
                              borderBottomWidth: 1,
                              borderColor: colors.line,
                            })
                            .children(
                              h.text
                                .style({
                                  color: colors.ink,
                                  fontSize: 17,
                                  fontWeight: "600",
                                })
                                .children(feed.title),
                              caption(
                                h,
                                `${feed.offered} offered · ${feed.opened} opened · ${feed.finished} finished`,
                              ),
                              feed.skipsMost &&
                                caption(h, "You rarely open this source."),
                            ),
                        ),
                        button(h, "Manage feeds", Message.OpenSources()),
                      ),
                  ),
              ),
            !widespreadFailure &&
              model.pagesError !== null &&
              h.view
                .style({ gap: 8 })
                .children(
                  divider(h),
                  alert(
                    h,
                    `Could not load estimated pages. ${model.pagesError}`,
                  ),
                  button(h, "Try again", Message.Refresh()),
                ),
            model.pages !== null &&
              pagesDay !== null &&
              streaks !== null &&
              h.view.style({ gap: 12 }).children(
                divider(h),
                section(h, "Reading goal and streak"),
                model.pages.visible &&
                  pagesDay.goalWords !== null &&
                  pagesDay.goalWords > 0
                  ? h.view.style({ gap: 8 }).children(
                      body(
                        h,
                        formatTodayPages(
                          pagesDay.creditedWords,
                          pagesDay.goalWords,
                        ),
                      ),
                      Progress(h, {
                        props: {
                          value: Math.min(
                            1,
                            pagesDay.creditedWords / pagesDay.goalWords,
                          ),
                          shape: "bar",
                          tint: colors.ink,
                        },
                      }),
                      pagesDay.creditedWords >= pagesDay.goalWords &&
                        h.text
                          .style({
                            color: colors.ink,
                            fontSize: 15,
                            fontWeight: "600",
                          })
                          .children("Goal reached today"),
                    )
                  : body(h, formatTodayPages(pagesDay.creditedWords, null)),
                statPair(
                  h,
                  "Reading streak",
                  plural(streaks.readingStreak, "day"),
                ),
                model.pages.visible &&
                  statPair(h, "Goal streak", plural(streaks.goalStreak, "day")),
                statPair(
                  h,
                  "Active days in period",
                  plural(streaks.activeDays, "day"),
                ),
                model.pages.visible &&
                  statPair(
                    h,
                    "Goal days reached",
                    plural(streaks.goalDays, "day"),
                  ),
                model.pages.pendingGoalDay !== undefined &&
                  model.pages.pendingGoalDay !== null &&
                  model.pages.pendingGoalDay > model.pages.today &&
                  (model.pages.pendingGoalWords ?? null) !==
                    pagesDay.goalWords &&
                  caption(
                    h,
                    model.pages.pendingGoalWords !== undefined &&
                      model.pages.pendingGoalWords !== null
                      ? `${formatPages(model.pages.pendingGoalWords)} pages a day from ${formatDayLabel(model.pages.pendingGoalDay, false)}`
                      : `Daily goal off from ${formatDayLabel(model.pages.pendingGoalDay, false)}`,
                  ),
                button(
                  h,
                  model.pages.visible ? "Edit daily goal" : "Set a daily goal",
                  Message.OpenGoalEditor(),
                  { primary: !model.pages.visible },
                ),
                caption(
                  h,
                  "One page is 300 words. Downloads count when their paragraphs match the web article. Visible article text counts once, even if you stop partway through. Rereading, listening alone and books do not add pages.",
                ),
                caption(
                  h,
                  model.pages.trackedFrom !== null
                    ? `Tracking began ${formatDayLabel(model.pages.trackedFrom, true)} in ${model.pages.timeZone}.`
                    : "Page tracking has not started yet.",
                ),
                button(
                  h,
                  model.showDailyHistory
                    ? "Hide daily history"
                    : "Show daily history",
                  Message.ToggleDailyHistory(),
                ),
                model.showDailyHistory &&
                  h.view.style({ gap: 6 }).children(
                    ...daysInPeriod(model.pages.today, model.period).map(
                      (day) =>
                        h.view
                          .key(day)
                          .style({
                            flexDirection: "row",
                            justifyContent: "space-between",
                            paddingVertical: 6,
                            borderBottomWidth: 1,
                            borderColor: colors.line,
                          })
                          .children(
                            caption(h, formatDayLabel(day, true)),
                            caption(
                              h,
                              model.pages !== null
                                ? daySummaryText(model.pages, day)
                                : "0",
                            ),
                          ),
                    ),
                  ),
              ),
            !widespreadFailure &&
              model.habitsError !== null &&
              h.view
                .style({ gap: 8 })
                .children(
                  divider(h),
                  alert(
                    h,
                    `Could not load reading habits. ${model.habitsError}`,
                  ),
                  button(h, "Try again", Message.Refresh()),
                ),
            model.habits !== null &&
              h.view
                .style({ gap: 10 })
                .children(
                  divider(h),
                  section(h, "How you read"),
                  ...model.habits.timesChosen.map((choice) =>
                    h.view
                      .key(`time-${choice.minutes}`)
                      .children(
                        statPair(
                          h,
                          `${choice.minutes} min`,
                          `Chosen ${plural(choice.count, "time")}`,
                        ),
                      ),
                  ),
                  statPair(
                    h,
                    "Asked for another",
                    String(model.habits.anotherPresses),
                  ),
                  statPair(h, "Finished", String(model.habits.finishes)),
                  statPair(
                    h,
                    "Left unfinished",
                    String(model.habits.leftUnfinished),
                  ),
                  model.habits.partial &&
                    caption(
                      h,
                      "Only recent activity is included. Try a shorter period.",
                    ),
                ),
            !widespreadFailure &&
              model.topicsError !== null &&
              h.view
                .style({ gap: 8 })
                .children(
                  divider(h),
                  alert(h, `Could not load topics. ${model.topicsError}`),
                  button(h, "Try again", Message.Refresh()),
                ),
            model.topics !== null &&
              h.view.style({ gap: 12 }).children(
                divider(h),
                section(h, "What held your attention"),
                model.topics.length === 0 &&
                  caption(h, "No reading time on tagged articles yet."),
                ...model.topics.map((topic) =>
                  h.view
                    .key(topic.name)
                    .style({ gap: 6, paddingBottom: 8 })
                    .children(
                      h.text
                        .style({
                          color: colors.ink,
                          fontSize: 17,
                          fontWeight: "600",
                        })
                        .children(topic.name),
                      Progress(h, {
                        props: {
                          value: Math.min(1, topic.minutes / maxTopicMinutes),
                          shape: "bar",
                          tint: colors.ink,
                        },
                      }),
                      caption(
                        h,
                        `${topic.minutes} min · ${topic.articles} read · ${topic.finished}${topic.outcomesPartial ? "+" : ""} finished · ${topic.skipped}${topic.outcomesPartial ? "+" : ""} skipped`,
                      ),
                    ),
                ),
                model.topics.some((topic) => topic.outcomesPartial) &&
                  caption(h, "Some finishes and skips are missing."),
              ),
            firstMerge !== null &&
              h.view.style({ gap: 10 }).children(
                divider(h),
                section(h, "Related topics"),
                firstMerge.merging
                  ? h.view
                      .style({ gap: 8 })
                      .children(
                        body(
                          h,
                          `Merging "${firstMerge.from}" into "${firstMerge.into}".`,
                        ),
                        button(h, "Refresh", Message.Refresh()),
                      )
                  : h.view.style({ gap: 10 }).children(
                      body(
                        h,
                        `Do "${firstMerge.from}" and "${firstMerge.into}" mean the same thing?`,
                      ),
                      h.view.style({ flexDirection: "row", gap: 12 }).children(
                        button(
                          h,
                          "Merge topics",
                          Message.AskMergeTopics({
                            suggestionId: firstMerge.suggestionId,
                            from: firstMerge.from,
                            into: firstMerge.into,
                          }),
                          { danger: true, disabled: model.decidingMerge },
                        ),
                        button(
                          h,
                          "Keep both",
                          Message.KeepBothTopics({
                            suggestionId: firstMerge.suggestionId,
                          }),
                          { disabled: model.decidingMerge },
                        ),
                      ),
                      model.decidingMerge &&
                        caption(h, "Saving your choice..."),
                      model.mergeError !== null && alert(h, model.mergeError),
                    ),
              ),
            !widespreadFailure &&
              model.lingerError !== null &&
              h.view
                .style({ gap: 8 })
                .children(
                  divider(h),
                  alert(
                    h,
                    `Could not load where you linger. ${model.lingerError}`,
                  ),
                  button(h, "Try again", Message.Refresh()),
                ),
            model.linger !== null &&
              h.view.style({ gap: 10 }).children(
                divider(h),
                section(h, "Where you linger"),
                caption(
                  h,
                  "Average time on paragraphs you paused over for at least a second. A topic needs eight such paragraphs.",
                ),
                model.linger.topics.length === 0 &&
                  caption(h, "No topics have enough paragraphs yet."),
                ...model.linger.topics.map((topic) =>
                  h.view
                    .key(topic.name)
                    .style({ gap: 4, paddingBottom: 8 })
                    .children(
                      h.text
                        .style({
                          color: colors.ink,
                          fontSize: 17,
                          fontWeight: "600",
                        })
                        .children(topic.name),
                      body(
                        h,
                        `${topic.secondsPerParagraph} seconds per paragraph`,
                      ),
                      caption(
                        h,
                        `${plural(topic.paragraphs, "paragraph")} · ${plural(topic.articles, "article")}`,
                      ),
                    ),
                ),
                model.linger.partial &&
                  caption(
                    h,
                    "Only recent activity is included. Try a shorter period.",
                  ),
              ),
            !widespreadFailure &&
              model.engagementError !== null &&
              h.view
                .style({ gap: 8 })
                .children(
                  divider(h),
                  alert(
                    h,
                    `Could not load marks and notes. ${model.engagementError}`,
                  ),
                  button(h, "Try again", Message.Refresh()),
                ),
            model.engagement !== null &&
              h.view.style({ gap: 10 }).children(
                divider(h),
                section(h, "Marks and notes"),
                model.engagement.articles.length === 0 &&
                  !model.engagement.partial &&
                  !model.engagement.articlesPartial &&
                  caption(h, "No marks or notes in this period."),
                ...model.engagement.articles.map((article) => {
                  const detailParts = [
                    `${plural(article.personalHighlights, "highlight")} · ${plural(article.personalUnderlines, "underline")} · ${plural(article.notes, "note")}`,
                  ];
                  if (
                    article.personalMarksPerThousandWords !== null &&
                    article.wordCount !== null
                  ) {
                    detailParts.push(
                      `${article.personalMarksPerThousandWords} marks per 1,000 words`,
                    );
                  }
                  if (article.aiMarginNotes > 0) {
                    detailParts.push(
                      `Lyrid notes opened: ${article.aiMarginNotes}`,
                    );
                  }
                  if (article.lastImportedAt !== null) {
                    detailParts.push(
                      `Imported ${article.importedHighlights} highlights and ${article.importedUnderlines} underlines`,
                    );
                  }
                  return row(h, {
                    id: article.articleId,
                    title: article.title,
                    ...(article.lastPersonalAt !== null
                      ? {
                          note: `Last marked ${formatTimestampDate(article.lastPersonalAt)}`,
                        }
                      : {}),
                    detail: detailParts.join(" · "),
                    onPress: Message.OpenArticle({
                      articleId: article.articleId,
                    }),
                  });
                }),
                model.engagement.articlesPartial &&
                  caption(h, "Only some articles are shown."),
                model.engagement.partial &&
                  caption(
                    h,
                    "Only recent activity is included. Try a shorter period.",
                  ),
              ),
          ),
      ),
      model.editingGoal &&
        Modal(h, {
          onRequestClose: Message.CloseGoalEditor(),
          animationType: "slide",
          presentationStyle: "pageSheet",
          allowSwipeDismissal: !model.savingGoal,
        }).children(
          page(h).children(
            scrollBody(h).children(
              h.view
                .style({
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                })
                .children(
                  button(h, "Cancel", Message.CloseGoalEditor(), {
                    disabled: model.savingGoal,
                  }),
                  button(
                    h,
                    model.savingGoal ? "Saving..." : "Save",
                    Message.SaveGoal(),
                    {
                      primary: true,
                      disabled: model.savingGoal || parsedDraft === null,
                    },
                  ),
                ),
              heading(h, "Daily goal"),
              body(h, "Pages a day"),
              h.input
                .prop("testID", "goal-pages-input")
                .prop("accessibilityLabel", "Pages a day")
                .prop("value", model.goalDraft)
                .prop("placeholder", "10")
                .prop("placeholderTextColor", colors.soft)
                .prop("keyboardType", "number-pad")
                .prop("editable", !model.savingGoal)
                .style(inputStyle)
                .on("input", ({ value }) =>
                  Message.GoalDraftChanged({ text: value }),
                ),
              caption(
                h,
                parsedDraft === null && model.goalDraft.trim().length > 0
                  ? "Enter a whole number from 1 to 1,000."
                  : "Your first goal starts today. Changes start tomorrow. Turning off your goal hides it now and keeps your history.",
              ),
              model.goalSaveError !== null && alert(h, model.goalSaveError),
              model.savingGoal && caption(h, "Saving goal..."),
              model.pages !== null &&
                model.pages.visible &&
                button(h, "Turn off goal", Message.AskTurnOffGoal(), {
                  danger: true,
                  disabled: model.savingGoal,
                }),
            ),
          ),
        ),
    );
  },
});

export const ReadingRoomScreen = Component.provide(
  ReadingRoomView,
  Layer.mergeAll(LoadRoom.layer, SaveGoal.layer, DecideMerge.layer),
);
