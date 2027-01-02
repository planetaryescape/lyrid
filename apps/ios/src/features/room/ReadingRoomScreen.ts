import { Native } from "@effect/ui-native";
import { Alert, Modal, Pressable } from "@effect/ui-native/kit";
import { Effect, Layer, Result, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { AccountApi, AccountStatus } from "../../account/AccountApi";
import { AppRoute } from "../../app/Routes";
import { nativeButtons } from "../../ui/native";
import {
  emptyState,
  hairline,
  loading,
  problem,
  screenScroll,
  symbol,
  text,
  textButton,
  title,
  topBar,
  edgeScreen,
} from "../../ui/pieces";
import { actionColor, theme } from "../../ui/theme";
import { serif, type } from "../../ui/type";
import {
  ArticleOption,
  DictionarySummary,
  DictModelFields,
  EnglishMeaning,
  HeadwordsResult,
  initialDictState,
  loadArticlesEffect,
  MonthCountResult,
  PrepareResult,
  renderDictionarySheets,
  renderRoomDictionary,
  SensesResult,
} from "./RoomDictionary";
import {
  currentRoomDate,
  daysInPeriod,
  extractEnglishHeadword,
  formatDayLabel,
  formatPages,
  formatReadingSummary,
  formatTimestampDate,
  formatTodayPages,
  parseGoalPages,
  periodDays,
  periodLabel,
  plural,
  ROOM_PERIODS,
  RoomPeriod,
  splitSummary,
  utf8ByteLength,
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

const isPeriod = Schema.is(RoomPeriod);

const Message = UiSchema.TaggedEnum({
  Back: {},
  ToggleDictionary: {},
  DictMenuChosen: { item: Schema.String },
  OpenSources: {},
  OpenArticle: { articleId: Schema.String },
  OpenAddLink: {},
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
  SelectPeriod: { period: Schema.String },
  SelectMeasure: { measure: Schema.String },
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
  ReviewMerge: {
    suggestionId: Schema.String,
    from: Schema.String,
    into: Schema.String,
  },
  MergeChoiceConfirmed: {
    suggestionId: Schema.String,
    choice: Schema.Literals(["merge", "keep", "cancel"]),
  },
  MergeDecided: {},
  MergeFailed: { message: Schema.String },
  DictSummaryLoaded: {
    summary: DictionarySummary,
    monthStart: Schema.Finite,
    monthEnd: Schema.Finite,
  },
  DictSummaryFailed: { message: Schema.String },
  DictRefresh: {},
  DictSearchDraftChanged: { text: Schema.String },
  DictSubmitSearch: {},
  DictClearSearch: {},
  DictSelectLetter: { letter: Schema.String },
  DictHeadwordsLoaded: { result: HeadwordsResult },
  DictHeadwordsFailed: { message: Schema.String },
  DictNextHeadwords: {},
  DictPrevHeadwords: {},
  DictToggleHeadword: { wordKey: Schema.String },
  DictSensesLoaded: { wordKey: Schema.String, result: SensesResult },
  DictSensesFailed: { wordKey: Schema.String, message: Schema.String },
  DictNextSenses: {},
  DictPrevSenses: {},
  DictFallbackPageLoaded: { result: SensesResult },
  DictFallbackPageFailed: { message: Schema.String },
  DictNextFallbackPage: {},
  DictPrevFallbackPage: {},
  DictCountMoreMonth: {},
  DictMonthCounted: { result: MonthCountResult },
  DictMonthCountFailed: { message: Schema.String },
  DictSortMoreWords: {},
  DictWordsSorted: {},
  DictSortFailed: { message: Schema.String },
  DictCloseSheet: {},
  DictLookupDraftChanged: { text: Schema.String },
  DictSubmitLookup: {},
  DictLookupSucceeded: { meaning: EnglishMeaning },
  DictLookupFailed: { message: Schema.String },
  DictPrefillAddWord: { word: Schema.String, sense: Schema.String },
  DictArticlesLoaded: { articles: Schema.Array(ArticleOption) },
  DictArticlesFailed: { message: Schema.String },
  DictRetryArticles: {},
  DictSelectAddArticle: { articleId: Schema.String },
  DictAddWordChanged: { text: Schema.String },
  DictAddSenseChanged: { text: Schema.String },
  DictAddSentenceChanged: { text: Schema.String },
  DictSubmitAddWord: {},
  DictWordAdded: { word: Schema.String },
  DictAddWordFailed: { message: Schema.String },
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
                    message: `Couldn’t save your goal. ${message}`,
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
                    message: `Couldn’t save your choice. ${message}`,
                  }),
              }),
            ),
    ),
  );
}

class LoadDictSummary extends Command.Service<LoadDictSummary>()(
  "ReadingRoom.dictSummary",
  {
    args: { monthStart: Schema.Finite, monthEnd: Schema.Finite },
    success: Schema.Union([
      Message.cases.DictSummaryLoaded,
      Message.cases.DictSummaryFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ monthStart, monthEnd }) =>
          api
            .query(
              "dictionary:summary",
              { monthStart, monthEnd },
              DictionarySummary,
            )
            .pipe(
              Effect.match({
                onSuccess: (summary) =>
                  Message.DictSummaryLoaded({ summary, monthStart, monthEnd }),
                onFailure: ({ message }) =>
                  Message.DictSummaryFailed({ message }),
              }),
            ),
    ),
  );
}

class LoadDictHeadwords extends Command.Service<LoadDictHeadwords>()(
  "ReadingRoom.dictHeadwords",
  {
    args: {
      query: Schema.String,
      letter: Schema.String,
      after: Schema.NullOr(Schema.String),
      delayMs: Schema.Finite,
    },
    success: Schema.Union([
      Message.cases.DictHeadwordsLoaded,
      Message.cases.DictHeadwordsFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ query, letter, after, delayMs }) =>
          (delayMs > 0 ? Effect.sleep(delayMs) : Effect.void).pipe(
            Effect.andThen(
              api.query(
                "dictionary:headwords",
                {
                  query,
                  after,
                  ...(letter.length > 0 ? { letter } : {}),
                },
                HeadwordsResult,
              ),
            ),
            Effect.match({
              onSuccess: (result) => Message.DictHeadwordsLoaded({ result }),
              onFailure: ({ message }) =>
                Message.DictHeadwordsFailed({ message }),
            }),
          ),
    ),
  );
}

class LoadDictSenses extends Command.Service<LoadDictSenses>()(
  "ReadingRoom.dictSenses",
  {
    args: { wordKey: Schema.String, cursor: Schema.NullOr(Schema.String) },
    success: Schema.Union([
      Message.cases.DictSensesLoaded,
      Message.cases.DictSensesFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ wordKey, cursor }) =>
          api
            .query(
              "dictionary:senses",
              { wordKey, paginationOpts: { cursor, numItems: 4 } },
              SensesResult,
            )
            .pipe(
              Effect.match({
                onSuccess: (result) =>
                  Message.DictSensesLoaded({ wordKey, result }),
                onFailure: ({ message }) =>
                  Message.DictSensesFailed({ wordKey, message }),
              }),
            ),
    ),
  );
}

class LoadDictFallback extends Command.Service<LoadDictFallback>()(
  "ReadingRoom.dictFallback",
  {
    args: { cursor: Schema.NullOr(Schema.String) },
    success: Schema.Union([
      Message.cases.DictFallbackPageLoaded,
      Message.cases.DictFallbackPageFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ cursor }) =>
          api
            .query(
              "dictionary:page",
              { paginationOpts: { cursor, numItems: 40 } },
              SensesResult,
            )
            .pipe(
              Effect.match({
                onSuccess: (result) =>
                  Message.DictFallbackPageLoaded({ result }),
                onFailure: ({ message }) =>
                  Message.DictFallbackPageFailed({ message }),
              }),
            ),
    ),
  );
}

class LoadDictMonthCount extends Command.Service<LoadDictMonthCount>()(
  "ReadingRoom.dictMonthCount",
  {
    args: {
      monthStart: Schema.Finite,
      monthEnd: Schema.Finite,
      cursor: Schema.String,
    },
    success: Schema.Union([
      Message.cases.DictMonthCounted,
      Message.cases.DictMonthCountFailed,
    ]),
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ monthStart, monthEnd, cursor }) =>
          api
            .query(
              "dictionary:monthCount",
              {
                monthStart,
                monthEnd,
                paginationOpts: { cursor, numItems: 256 },
              },
              MonthCountResult,
            )
            .pipe(
              Effect.match({
                onSuccess: (result) => Message.DictMonthCounted({ result }),
                onFailure: ({ message }) =>
                  Message.DictMonthCountFailed({ message }),
              }),
            ),
    ),
  );
}

class PrepareDictWords extends Command.Service<PrepareDictWords>()(
  "ReadingRoom.dictPrepare",
  {
    success: Schema.Union([
      Message.cases.DictWordsSorted,
      Message.cases.DictSortFailed,
    ]),
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) => () =>
        api.mutation("dictionary:preparePage", {}, PrepareResult).pipe(
          Effect.match({
            onSuccess: () => Message.DictWordsSorted(),
            onFailure: ({ message }) =>
              Message.DictSortFailed({
                message: `Couldn’t sort your words. ${message}`,
              }),
          }),
        ),
    ),
  );
}

class LookupEnglishWord extends Command.Service<LookupEnglishWord>()(
  "ReadingRoom.dictLookup",
  {
    args: { word: Schema.String },
    success: Schema.Union([
      Message.cases.DictLookupSucceeded,
      Message.cases.DictLookupFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ word }) =>
          api
            .action("actions/bible:defineEnglishWord", { word }, EnglishMeaning)
            .pipe(
              Effect.match({
                onSuccess: (meaning) =>
                  Message.DictLookupSucceeded({ meaning }),
                onFailure: ({ message }) =>
                  Message.DictLookupFailed({ message }),
              }),
            ),
    ),
  );
}

class LoadArticlesForAdd extends Command.Service<LoadArticlesForAdd>()(
  "ReadingRoom.dictArticles",
  {
    success: Schema.Union([
      Message.cases.DictArticlesLoaded,
      Message.cases.DictArticlesFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) => () =>
        loadArticlesEffect(api).pipe(
          Effect.map((outcome) =>
            outcome.ok
              ? Message.DictArticlesLoaded({ articles: outcome.articles })
              : Message.DictArticlesFailed({
                  message: outcome.error ?? "Could not load articles.",
                }),
          ),
        ),
    ),
  );
}

class RecordLookupWord extends Command.Service<RecordLookupWord>()(
  "ReadingRoom.dictRecord",
  {
    args: {
      articleId: Schema.String,
      word: Schema.String,
      sense: Schema.String,
      sentence: Schema.String,
    },
    success: Schema.Union([
      Message.cases.DictWordAdded,
      Message.cases.DictAddWordFailed,
    ]),
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ articleId, word, sense, sentence }) =>
          api
            .mutation(
              "lookups:record",
              { articleId, word, sense, sentence },
              Schema.String,
            )
            .pipe(
              Effect.match({
                onSuccess: () => Message.DictWordAdded({ word }),
                onFailure: ({ message }) =>
                  Message.DictAddWordFailed({
                    message: `Couldn’t save this word. ${message}`,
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

const makeDictSummaryCommand = () => {
  const date = currentRoomDate();
  return LoadDictSummary.make({
    monthStart: date.monthStart,
    monthEnd: date.monthEnd,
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

function heatFor(
  time: typeof RoomTime.Type | null,
  measure: number,
): ReadonlyArray<number> {
  if (time === null) return [];
  if (measure === 1) return time.shortSlots;
  return measure === 2 ? time.longSlots : time.heat;
}

function roomSection<M>(
  h: Native.H<M>,
  headingText: string,
  children: ReadonlyArray<Native.NoTextInput<M>>,
) {
  return h.view.style({ gap: 12 }).children(
    hairline(h),
    title(h, headingText, {
      fontFamily: serif,
      fontSize: 22,
      fontWeight: "600",
    }),
    ...children,
  );
}

function foldRow<M>(
  h: Native.H<M>,
  options: {
    readonly id: string;
    readonly label: string;
    readonly expanded: boolean;
    readonly onPress: M;
  },
) {
  return Pressable(h, {
    props: { pressedStyle: { opacity: 0.6 } },
    onPress: options.onPress,
  })
    .key(options.id)
    .prop("testID", options.id)
    .prop("accessible", true)
    .prop("role", "button")
    .prop("accessibilityLabel", options.label)
    .style({
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      minHeight: 44,
      gap: 12,
    })
    .children(
      text(h, options.label, type.body, theme.ink),
      symbol(h, options.expanded ? "chevron.down" : "chevron.right", {
        size: 13,
        color: theme.muted,
      }),
    );
}

function roomyTextButton<M>(
  h: Native.H<M>,
  options: {
    readonly label: string;
    readonly onPress: M;
    readonly disabled?: boolean;
    readonly danger?: boolean;
    readonly serifTitle?: boolean;
  },
) {
  return Pressable(h, {
    props: {
      disabled: options.disabled === true,
      pressedStyle: { opacity: 0.55 },
    },
    onPress: options.onPress,
  })
    .prop("accessible", true)
    .prop("role", "button")
    .prop("accessibilityLabel", options.label)
    .style({ minHeight: 44, justifyContent: "center", alignSelf: "flex-start" })
    .children(
      text(
        h,
        options.label,
        options.serifTitle === true
          ? { fontFamily: serif, fontSize: 17, fontWeight: "600" }
          : type.body,
        actionColor(options.disabled, options.danger, theme.ink),
      ),
    );
}

function labeledRow<M>(
  h: Native.H<M>,
  key: string,
  label: string,
  value: string,
) {
  return h.view
    .key(key)
    .style({
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "center",
      paddingVertical: 4,
      gap: 12,
    })
    .children(
      text(h, label, type.body, theme.ink),
      text(h, value, type.body, theme.muted),
    );
}

function thinBar<M>(h: Native.H<M>, ratio: number) {
  const pct = Math.max(0, Math.min(100, Math.round(ratio * 100)));
  const width: `${number}%` = `${pct}%`;
  return h.view
    .style({
      height: 4,
      borderRadius: 2,
      backgroundColor: theme.rule,
      overflow: "hidden",
    })
    .children(
      h.view.style({
        height: 4,
        borderRadius: 2,
        width,
        backgroundColor: theme.ink,
      }),
    );
}

function splitBarRow<M>(
  h: Native.H<M>,
  name: string,
  split: typeof LengthSplit.Type,
) {
  const info = splitSummary(split);
  const shortWidth: `${number}%` =
    info.total > 0 ? `${(split.short / info.total) * 100}%` : "0%";
  const longWidth: `${number}%` =
    info.total > 0 ? `${(split.long / info.total) * 100}%` : "0%";
  return h.view.style({ gap: 6 }).children(
    text(h, name, type.subheadline, theme.ink),
    info.total > 0 &&
      h.view
        .style({
          height: 8,
          borderRadius: 4,
          backgroundColor: theme.chip,
          overflow: "hidden",
          flexDirection: "row",
        })
        .children(
          split.short > 0 &&
            h.view.style({
              width: shortWidth,
              height: 8,
              backgroundColor: theme.ink,
              opacity: 0.8,
            }),
          split.long > 0 &&
            h.view.style({
              width: longWidth,
              height: 8,
              backgroundColor: theme.ink,
              opacity: 0.28,
            }),
        ),
    text(h, info.text, type.footnote, theme.muted),
  );
}

function mergeChoice(id: string | undefined) {
  if (id === "merge") return "merge";
  return id === "keep" ? "keep" : "cancel";
}

const ReadingRoomView = Native.component({
  name: "ReadingRoomView",
  props: Schema.Struct({ canGoBack: Schema.Boolean }),
  model: Schema.Struct({
    status: Schema.NullOr(AccountStatus),
    dictionary: Schema.Boolean,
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
    ...DictModelFields,
  }),
  message: Message,
  restore: false,
}).make({
  init: ($) => {
    const date = currentRoomDate();
    return $.set({
      status: null,
      dictionary: false,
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
      ...initialDictState(date.monthStart, date.monthEnd),
    }).run(makeLoadCommand("month"));
  },
  update: {
    Back: ($) => $.run(Router.Back.make().pipe(Command.asNoop)),
    ToggleDictionary: ($) => {
      const nextDict = !$.model.dictionary;
      if (nextDict && !$.model.dictLoaded && !$.model.dictLoadingSummary) {
        return $.evolve({
          dictionary: true,
          dictLoadingSummary: true,
          dictSummaryError: null,
        }).run(makeDictSummaryCommand());
      }
      return $.evolve({ dictionary: nextDict, dictSheet: "none" });
    },
    DictMenuChosen: ($, { item }) => {
      if (item === "lookup") {
        return $.evolve({ dictSheet: "lookup" });
      }
      if (item === "add-word") {
        const needsArticles =
          $.model.status === "signed_in" &&
          !$.model.dictArticlesLoaded &&
          !$.model.dictLoadingArticles;
        const next = $.evolve({
          dictSheet: "add",
          ...(needsArticles
            ? { dictLoadingArticles: true, dictArticlesError: null }
            : {}),
        });
        return needsArticles ? next.run(LoadArticlesForAdd.make({})) : next;
      }
      if (item === "refresh") {
        return $.evolve({
          dictLoadingSummary: true,
          dictSummaryError: null,
          dictHeadwordsError: null,
          dictSensesError: null,
          dictFallbackError: null,
          dictSortError: null,
          dictMonthCountError: null,
        }).run(makeDictSummaryCommand());
      }
      return $;
    },
    OpenSources: ($) =>
      $.run(Router.push(AppRoute, AppRoute.Sources()).pipe(Command.asNoop)),
    OpenArticle: ($, { articleId }) =>
      $.run(
        Router.push(AppRoute, AppRoute.Article({ params: { articleId } })).pipe(
          Command.asNoop,
        ),
      ),
    OpenAddLink: ($) =>
      $.run(
        Router.push(AppRoute, AppRoute.AddLink({ search: {} })).pipe(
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
    SelectPeriod: ($, { period }) => {
      if (!isPeriod(period) || period === $.model.period) return $;
      return $.evolve({
        period,
        loading: true,
        timeError: null,
        pagesError: null,
        habitsError: null,
        topicsError: null,
        mergesError: null,
        lingerError: null,
        engagementError: null,
      }).run(makeLoadCommand(period));
    },
    SelectMeasure: ($, { measure }) => {
      const idx = Number(measure);
      return $.evolve({
        measure:
          Number.isInteger(idx) && idx >= 0 && idx < MEASURES.length ? idx : 0,
      });
    },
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
    GoalDraftChanged: ($, { text: draft }) =>
      $.model.savingGoal
        ? $
        : $.evolve({ goalDraft: draft, goalSaveError: null }),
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
          message: "Turning off your goal hides it now and keeps your history.",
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
    ReviewMerge: ($, { suggestionId, from, into }) => {
      if ($.model.decidingMerge) return $;
      return $.run(
        Alert.Alert.make({
          title: `Merge “${from}” into “${into}”?`,
          message: `Merging moves article links to “${into}” and can’t be undone. Keeping both dismisses this suggestion for good.`,
          buttons: [
            { id: "merge", text: "Merge topics", style: "destructive" },
            { id: "keep", text: "Keep both" },
            { id: "cancel", text: "Decide later", style: "cancel" },
          ],
        }).pipe(
          Command.map((pressed) => {
            const id = Result.getOrUndefined(pressed);
            const choice = mergeChoice(id);
            return Message.MergeChoiceConfirmed({ suggestionId, choice });
          }),
        ),
      );
    },
    MergeChoiceConfirmed: ($, { suggestionId, choice }) => {
      if (choice === "cancel" || $.model.decidingMerge) return $;
      return $.evolve({ decidingMerge: true, mergeError: null }).run(
        DecideMerge.make({ suggestionId, merge: choice === "merge" }),
      );
    },
    MergeDecided: ($) =>
      $.evolve({ decidingMerge: false, mergeError: null, loading: true }).run(
        makeLoadCommand($.model.period),
      ),
    MergeFailed: ($, { message }) =>
      $.evolve({ decidingMerge: false, mergeError: message }),
    DictSummaryLoaded: ($, { summary, monthStart, monthEnd }) => {
      const base = $.evolve({
        dictLoaded: true,
        dictLoadingSummary: false,
        dictSummary: summary,
        dictSummaryError: null,
        dictMonthStart: monthStart,
        dictMonthEnd: monthEnd,
        dictExtraMonthCount: 0,
        dictMonthCursor: summary.monthCursor,
        dictMonthComplete: summary.monthComplete,
        dictMonthCountError: null,
        dictExpandedWordKey: null,
        dictSenseCursors: [],
        dictSenses: null,
        dictSensesError: null,
      });
      if (summary.complete && summary.total === 0) {
        return base.evolve({
          dictLoadingHeadwords: false,
          dictHeadwords: null,
          dictLoadingFallback: false,
          dictFallbackPage: null,
        });
      }
      if (summary.complete) {
        const after =
          $.model.dictHeadwordCursors[$.model.dictHeadwordCursors.length - 1] ??
          null;
        return base
          .evolve({ dictLoadingHeadwords: true, dictHeadwordsError: null })
          .run(
            LoadDictHeadwords.make({
              query: $.model.dictAppliedQuery,
              letter: $.model.dictSelectedLetter,
              after,
              delayMs: 0,
            }),
          );
      }
      const cursor =
        $.model.dictFallbackCursors[$.model.dictFallbackCursors.length - 1] ??
        null;
      return base
        .evolve({ dictLoadingFallback: true, dictFallbackError: null })
        .run(LoadDictFallback.make({ cursor }));
    },
    DictSummaryFailed: ($, { message }) =>
      $.evolve({ dictLoadingSummary: false, dictSummaryError: message }),
    DictRefresh: ($) =>
      $.evolve({
        dictLoadingSummary: true,
        dictSummaryError: null,
        dictHeadwordsError: null,
        dictSensesError: null,
        dictFallbackError: null,
        dictSortError: null,
        dictMonthCountError: null,
      }).run(makeDictSummaryCommand()),
    DictSearchDraftChanged: ($, { text: draft }) => {
      if (utf8ByteLength(draft) > 256) {
        return $.evolve({ dictSearchDraft: draft });
      }
      if ($.model.dictSummary === null || !$.model.dictSummary.complete) {
        return $.evolve({ dictSearchDraft: draft, dictAppliedQuery: draft });
      }
      return $.evolve({
        dictSearchDraft: draft,
        dictAppliedQuery: draft,
        dictHeadwordCursors: [],
        dictExpandedWordKey: null,
        dictSenseCursors: [],
        dictSenses: null,
        dictSensesError: null,
        dictLoadingHeadwords: true,
        dictHeadwordsError: null,
      }).run(
        LoadDictHeadwords.make({
          query: draft,
          letter: $.model.dictSelectedLetter,
          after: null,
          delayMs: 300,
        }),
      );
    },
    DictSubmitSearch: ($) => {
      const query = $.model.dictSearchDraft;
      if (utf8ByteLength(query) > 256) return $;
      if ($.model.dictSummary === null || !$.model.dictSummary.complete) {
        return $.evolve({ dictAppliedQuery: query });
      }
      return $.evolve({
        dictAppliedQuery: query,
        dictHeadwordCursors: [],
        dictExpandedWordKey: null,
        dictSenseCursors: [],
        dictSenses: null,
        dictSensesError: null,
        dictLoadingHeadwords: true,
        dictHeadwordsError: null,
      }).run(
        LoadDictHeadwords.make({
          query,
          letter: $.model.dictSelectedLetter,
          after: null,
          delayMs: 0,
        }),
      );
    },
    DictClearSearch: ($) => {
      if ($.model.dictSummary === null || !$.model.dictSummary.complete) {
        return $.evolve({ dictSearchDraft: "", dictAppliedQuery: "" });
      }
      return $.evolve({
        dictSearchDraft: "",
        dictAppliedQuery: "",
        dictHeadwordCursors: [],
        dictExpandedWordKey: null,
        dictSenseCursors: [],
        dictSenses: null,
        dictSensesError: null,
        dictLoadingHeadwords: true,
        dictHeadwordsError: null,
      }).run(
        LoadDictHeadwords.make({
          query: "",
          letter: $.model.dictSelectedLetter,
          after: null,
          delayMs: 0,
        }),
      );
    },
    DictSelectLetter: ($, { letter }) => {
      if (letter === $.model.dictSelectedLetter) return $;
      return $.evolve({
        dictSelectedLetter: letter,
        dictHeadwordCursors: [],
        dictExpandedWordKey: null,
        dictSenseCursors: [],
        dictSenses: null,
        dictSensesError: null,
        dictLoadingHeadwords: true,
        dictHeadwordsError: null,
      }).run(
        LoadDictHeadwords.make({
          query: $.model.dictAppliedQuery,
          letter,
          after: null,
          delayMs: 0,
        }),
      );
    },
    DictHeadwordsLoaded: ($, { result }) =>
      $.evolve({
        dictLoadingHeadwords: false,
        dictHeadwords: result,
        dictHeadwordsError: null,
      }),
    DictHeadwordsFailed: ($, { message }) =>
      $.evolve({ dictLoadingHeadwords: false, dictHeadwordsError: message }),
    DictNextHeadwords: ($) => {
      if (
        $.model.dictLoadingHeadwords ||
        $.model.dictHeadwords === null ||
        $.model.dictHeadwords.done ||
        $.model.dictHeadwords.after === null
      ) {
        return $;
      }
      const nextCursor = $.model.dictHeadwords.after;
      return $.evolve({
        dictHeadwordCursors: [...$.model.dictHeadwordCursors, nextCursor],
        dictExpandedWordKey: null,
        dictSenseCursors: [],
        dictSenses: null,
        dictSensesError: null,
        dictLoadingHeadwords: true,
        dictHeadwordsError: null,
      }).run(
        LoadDictHeadwords.make({
          query: $.model.dictAppliedQuery,
          letter: $.model.dictSelectedLetter,
          after: nextCursor,
          delayMs: 0,
        }),
      );
    },
    DictPrevHeadwords: ($) => {
      if (
        $.model.dictLoadingHeadwords ||
        $.model.dictHeadwordCursors.length === 0
      ) {
        return $;
      }
      const nextStack = $.model.dictHeadwordCursors.slice(0, -1);
      const after = nextStack[nextStack.length - 1] ?? null;
      return $.evolve({
        dictHeadwordCursors: nextStack,
        dictExpandedWordKey: null,
        dictSenseCursors: [],
        dictSenses: null,
        dictSensesError: null,
        dictLoadingHeadwords: true,
        dictHeadwordsError: null,
      }).run(
        LoadDictHeadwords.make({
          query: $.model.dictAppliedQuery,
          letter: $.model.dictSelectedLetter,
          after,
          delayMs: 0,
        }),
      );
    },
    DictToggleHeadword: ($, { wordKey }) => {
      if ($.model.dictExpandedWordKey === wordKey) {
        return $.evolve({
          dictExpandedWordKey: null,
          dictSenseCursors: [],
          dictSenses: null,
          dictSensesError: null,
          dictLoadingSenses: false,
        });
      }
      return $.evolve({
        dictExpandedWordKey: wordKey,
        dictSenseCursors: [],
        dictSenses: null,
        dictSensesError: null,
        dictLoadingSenses: true,
      }).run(LoadDictSenses.make({ wordKey, cursor: null }));
    },
    DictSensesLoaded: ($, { wordKey, result }) =>
      $.model.dictExpandedWordKey === wordKey
        ? $.evolve({
            dictLoadingSenses: false,
            dictSenses: result,
            dictSensesError: null,
          })
        : $,
    DictSensesFailed: ($, { wordKey, message }) =>
      $.model.dictExpandedWordKey === wordKey
        ? $.evolve({ dictLoadingSenses: false, dictSensesError: message })
        : $,
    DictNextSenses: ($) => {
      if (
        $.model.dictLoadingSenses ||
        $.model.dictExpandedWordKey === null ||
        $.model.dictSenses === null ||
        $.model.dictSenses.isDone
      ) {
        return $;
      }
      const nextCursor = $.model.dictSenses.continueCursor;
      return $.evolve({
        dictSenseCursors: [...$.model.dictSenseCursors, nextCursor],
        dictLoadingSenses: true,
        dictSensesError: null,
      }).run(
        LoadDictSenses.make({
          wordKey: $.model.dictExpandedWordKey,
          cursor: nextCursor,
        }),
      );
    },
    DictPrevSenses: ($) => {
      if (
        $.model.dictLoadingSenses ||
        $.model.dictExpandedWordKey === null ||
        $.model.dictSenseCursors.length === 0
      ) {
        return $;
      }
      const nextStack = $.model.dictSenseCursors.slice(0, -1);
      const cursor = nextStack[nextStack.length - 1] ?? null;
      return $.evolve({
        dictSenseCursors: nextStack,
        dictLoadingSenses: true,
        dictSensesError: null,
      }).run(
        LoadDictSenses.make({
          wordKey: $.model.dictExpandedWordKey,
          cursor,
        }),
      );
    },
    DictFallbackPageLoaded: ($, { result }) =>
      $.evolve({
        dictLoadingFallback: false,
        dictFallbackPage: result,
        dictFallbackError: null,
      }),
    DictFallbackPageFailed: ($, { message }) =>
      $.evolve({ dictLoadingFallback: false, dictFallbackError: message }),
    DictNextFallbackPage: ($) => {
      if (
        $.model.dictLoadingFallback ||
        $.model.dictFallbackPage === null ||
        $.model.dictFallbackPage.isDone
      ) {
        return $;
      }
      const nextCursor = $.model.dictFallbackPage.continueCursor;
      return $.evolve({
        dictFallbackCursors: [...$.model.dictFallbackCursors, nextCursor],
        dictLoadingFallback: true,
        dictFallbackError: null,
      }).run(LoadDictFallback.make({ cursor: nextCursor }));
    },
    DictPrevFallbackPage: ($) => {
      if (
        $.model.dictLoadingFallback ||
        $.model.dictFallbackCursors.length === 0
      ) {
        return $;
      }
      const nextStack = $.model.dictFallbackCursors.slice(0, -1);
      const cursor = nextStack[nextStack.length - 1] ?? null;
      return $.evolve({
        dictFallbackCursors: nextStack,
        dictLoadingFallback: true,
        dictFallbackError: null,
      }).run(LoadDictFallback.make({ cursor }));
    },
    DictCountMoreMonth: ($) => {
      if ($.model.dictCountingMonth || $.model.dictMonthCursor === null) {
        return $;
      }
      return $.evolve({
        dictCountingMonth: true,
        dictMonthCountError: null,
      }).run(
        LoadDictMonthCount.make({
          monthStart: $.model.dictMonthStart,
          monthEnd: $.model.dictMonthEnd,
          cursor: $.model.dictMonthCursor,
        }),
      );
    },
    DictMonthCounted: ($, { result }) =>
      $.evolve({
        dictCountingMonth: false,
        dictExtraMonthCount: $.model.dictExtraMonthCount + result.count,
        dictMonthCursor: result.cursor,
        dictMonthComplete: result.done && !result.partial,
        dictMonthCountError: null,
      }),
    DictMonthCountFailed: ($, { message }) =>
      $.evolve({ dictCountingMonth: false, dictMonthCountError: message }),
    DictSortMoreWords: ($) => {
      if ($.model.dictSortingWords) return $;
      return $.evolve({ dictSortingWords: true, dictSortError: null }).run(
        PrepareDictWords.make({}),
      );
    },
    DictWordsSorted: ($) =>
      $.evolve({
        dictSortingWords: false,
        dictSortError: null,
        dictLoadingSummary: true,
      }).run(makeDictSummaryCommand()),
    DictSortFailed: ($, { message }) =>
      $.evolve({ dictSortingWords: false, dictSortError: message }),
    DictCloseSheet: ($) => $.evolve({ dictSheet: "none" }),
    DictLookupDraftChanged: ($, { text: draft }) =>
      $.evolve({ dictLookupDraft: draft, dictLookupError: null }),
    DictSubmitLookup: ($) => {
      if ($.model.dictLookingUp) return $;
      const headword = extractEnglishHeadword($.model.dictLookupDraft);
      if (headword === null) {
        return $.evolve({
          dictLookupResult: null,
          dictLookupError:
            "Choose one English word. The dictionary cannot look up a phrase.",
        });
      }
      return $.evolve({
        dictLookingUp: true,
        dictLookupResult: null,
        dictLookupError: null,
      }).run(LookupEnglishWord.make({ word: headword }));
    },
    DictLookupSucceeded: ($, { meaning }) =>
      $.evolve({
        dictLookingUp: false,
        dictLookupResult: meaning,
        dictLookupError: null,
      }),
    DictLookupFailed: ($, { message }) =>
      $.evolve({ dictLookingUp: false, dictLookupError: message }),
    DictPrefillAddWord: ($, { word, sense }) => {
      const needsArticles =
        $.model.status === "signed_in" &&
        !$.model.dictArticlesLoaded &&
        !$.model.dictLoadingArticles;
      const updated = $.evolve({
        dictSheet: "add",
        dictAddWord: word,
        dictAddSense: sense,
        dictSaveWordError: null,
        dictSavedWordNotice: null,
        ...(needsArticles
          ? { dictLoadingArticles: true, dictArticlesError: null }
          : {}),
      });
      return needsArticles ? updated.run(LoadArticlesForAdd.make({})) : updated;
    },
    DictArticlesLoaded: ($, { articles }) =>
      $.evolve({
        dictLoadingArticles: false,
        dictArticlesLoaded: true,
        dictArticles: articles,
        dictArticlesError: null,
        dictAddArticleId:
          $.model.dictAddArticleId !== null &&
          articles.some((item) => item._id === $.model.dictAddArticleId)
            ? $.model.dictAddArticleId
            : (articles[0]?._id ?? null),
      }),
    DictArticlesFailed: ($, { message }) =>
      $.evolve({ dictLoadingArticles: false, dictArticlesError: message }),
    DictRetryArticles: ($) =>
      $.model.dictLoadingArticles
        ? $
        : $.evolve({ dictLoadingArticles: true, dictArticlesError: null }).run(
            LoadArticlesForAdd.make({}),
          ),
    DictSelectAddArticle: ($, { articleId }) =>
      $.evolve({ dictAddArticleId: articleId }),
    DictAddWordChanged: ($, { text: value }) =>
      $.model.dictSavingWord
        ? $
        : $.evolve({
            dictAddWord: value,
            dictSaveWordError: null,
            dictSavedWordNotice: null,
          }),
    DictAddSenseChanged: ($, { text: value }) =>
      $.model.dictSavingWord
        ? $
        : $.evolve({
            dictAddSense: value,
            dictSaveWordError: null,
            dictSavedWordNotice: null,
          }),
    DictAddSentenceChanged: ($, { text: value }) =>
      $.model.dictSavingWord
        ? $
        : $.evolve({
            dictAddSentence: value,
            dictSaveWordError: null,
            dictSavedWordNotice: null,
          }),
    DictSubmitAddWord: ($) => {
      if ($.model.dictSavingWord) return $;
      const word = $.model.dictAddWord.trim();
      const sense = $.model.dictAddSense.trim();
      if (word.length === 0) {
        return $.evolve({ dictSaveWordError: "Enter a word to save." });
      }
      if (sense.length === 0) {
        return $.evolve({ dictSaveWordError: "Enter a definition to save." });
      }
      if ($.model.dictAddArticleId === null) {
        return $.evolve({
          dictSaveWordError: "Choose an article from your library first.",
        });
      }
      return $.evolve({
        dictSavingWord: true,
        dictSaveWordError: null,
        dictSavedWordNotice: null,
      }).run(
        RecordLookupWord.make({
          articleId: $.model.dictAddArticleId,
          word,
          sense,
          sentence: $.model.dictAddSentence.trim(),
        }),
      );
    },
    DictWordAdded: ($, { word }) =>
      $.evolve({
        dictSavingWord: false,
        dictAddWord: "",
        dictAddSense: "",
        dictAddSentence: "",
        dictSaveWordError: null,
        dictSavedWordNotice: `Saved “${word}” to your dictionary.`,
        dictLoadingSummary: true,
      }).run(makeDictSummaryCommand()),
    DictAddWordFailed: ($, { message }) =>
      $.evolve({ dictSavingWord: false, dictSaveWordError: message }),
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
    const firstMerge = model.merges?.[0] ?? null;
    const maxTopicMinutes = Math.max(0.1, model.topics?.[0]?.minutes ?? 0);
    const parsedDraft = parseGoalPages(model.goalDraft);

    const dictActions = {
      onSearchInput: (value: string) =>
        Message.DictSearchDraftChanged({ text: value }),
      onSearchSubmit: Message.DictSubmitSearch(),
      onSearchClear: Message.DictClearSearch(),
      onRefresh: Message.DictRefresh(),
      onSelectLetter: (letter: string) => Message.DictSelectLetter({ letter }),
      onToggleHeadword: (wordKey: string) =>
        Message.DictToggleHeadword({ wordKey }),
      onPrevHeadwords: Message.DictPrevHeadwords(),
      onNextHeadwords: Message.DictNextHeadwords(),
      onPrevSenses: Message.DictPrevSenses(),
      onNextSenses: Message.DictNextSenses(),
      onPrevFallback: Message.DictPrevFallbackPage(),
      onNextFallback: Message.DictNextFallbackPage(),
      onCountMoreMonth: Message.DictCountMoreMonth(),
      onSortMoreWords: Message.DictSortMoreWords(),
      onOpenArticle: (articleId: string) => Message.OpenArticle({ articleId }),
      onOpenAddLink: Message.OpenAddLink(),
      onCloseSheet: Message.DictCloseSheet(),
      onLookupInput: (value: string) =>
        Message.DictLookupDraftChanged({ text: value }),
      onLookupSubmit: Message.DictSubmitLookup(),
      onPrefillAddWord: (word: string, sense: string) =>
        Message.DictPrefillAddWord({ word, sense }),
      onRetryArticles: Message.DictRetryArticles(),
      onSelectAddArticle: (articleId: string) =>
        Message.DictSelectAddArticle({ articleId }),
      onAddWordInput: (value: string) =>
        Message.DictAddWordChanged({ text: value }),
      onAddSenseInput: (value: string) =>
        Message.DictAddSenseChanged({ text: value }),
      onAddSentenceInput: (value: string) =>
        Message.DictAddSentenceChanged({ text: value }),
      onSubmitAddWord: Message.DictSubmitAddWord(),
    };

    return edgeScreen(h).children(
      topBar(h, {
        title: model.dictionary ? "Dictionary" : "Your reading",
        ...(h.props.canGoBack ? { back: Message.Back() } : {}),
        ...(model.status === "signed_in"
          ? {
              trailing: model.dictionary
                ? [
                    {
                      id: "toggle-dict",
                      title: "Your reading",
                      label: "Your reading",
                    },
                    {
                      id: "dict-menu",
                      symbol: "ellipsis",
                      label: "More",
                      menu: [
                        {
                          items: [
                            {
                              id: "lookup",
                              title: "Look up a word",
                              symbol: "magnifyingglass",
                            },
                            {
                              id: "add-word",
                              title: "Add a word",
                              symbol: "plus",
                            },
                            {
                              id: "refresh",
                              title: "Refresh",
                              symbol: "arrow.clockwise",
                            },
                          ],
                        },
                      ],
                    },
                  ]
                : [
                    {
                      id: "toggle-dict",
                      title: "Dictionary",
                      label: "Dictionary",
                    },
                  ],
              onPress: (id) =>
                id === "toggle-dict" ? Message.ToggleDictionary() : undefined,
              onSelect: (item) => Message.DictMenuChosen({ item }),
            }
          : {}),
      }),
      screenScroll(h, { gap: 24 }).children(
        model.status === null &&
          model.loading &&
          loading(h, "Loading your reading…"),
        model.status === "no_server" &&
          emptyState(h, {
            symbol: "book.closed",
            title: "Connect your account to see your reading",
            action: {
              label: "Connect your account",
              onPress: Message.OpenServer(),
            },
          }),
        model.status === "signed_out" &&
          emptyState(h, {
            symbol: "book.closed",
            title: "Sign in to see your reading",
            action: { label: "Sign in", onPress: Message.OpenSignIn() },
          }),
        model.status === "offline" &&
          problem(
            h,
            "Couldn’t reach your server. Check your connection and try again.",
            { onPress: Message.Refresh() },
          ),
        model.status === "signed_in" &&
          model.dictionary &&
          renderRoomDictionary(h, model, dictActions),
        model.status === "signed_in" &&
          !model.dictionary &&
          h.view.style({ gap: 24 }).children(
            h.view.style({ alignItems: "flex-start" }).children(
              nativeButtons(h, {
                id: "reading-period",
                look: "text",
                items: [
                  {
                    id: "period",
                    title: periodLabel(model.period),
                    label: "Reading period",
                    disabled: model.loading,
                    menu: [
                      {
                        items: ROOM_PERIODS.map((item) => ({
                          id: item.value,
                          title: item.label,
                          checked: item.value === model.period,
                        })),
                      },
                    ],
                  },
                ],
                onSelect: (period) => Message.SelectPeriod({ period }),
              }),
            ),
            widespreadFailure &&
              problem(h, "Couldn’t load your reading. Try again.", {
                onPress: Message.Refresh(),
              }),
            model.loading && model.time === null && loading(h, "Reading time"),
            !widespreadFailure &&
              model.timeError !== null &&
              problem(h, `Couldn’t load reading time. ${model.timeError}`, {
                onPress: Message.Refresh(),
              }),
            model.time !== null &&
              h.view.style({ gap: 18 }).children(
                text(
                  h,
                  formatReadingSummary(
                    model.time.activeTimeMs,
                    model.time.readingDays,
                    model.period,
                    {
                      heat: model.time.heat,
                      shortSlots: model.time.shortSlots,
                      longSlots: model.time.longSlots,
                    },
                  ),
                  { fontFamily: serif, fontSize: 28, lineHeight: 36 },
                  theme.ink,
                ),
                (model.time.partial || model.time.readsPartial) &&
                  text(
                    h,
                    model.time.partial
                      ? "This period has more visits than the room reads, so it shows the most recent ones. Choose a shorter period for every visit."
                      : "Short against long counts your most recent reads only.",
                    type.footnote,
                    theme.muted,
                  ),
                model.time.readingDays > 0 &&
                  roomSection(h, "When you read", [
                    h.view.style({ alignItems: "flex-start" }).children(
                      nativeButtons(h, {
                        id: "reading-measure",
                        look: "text",
                        items: [
                          {
                            id: "measure",
                            title: MEASURES[model.measure] ?? "Minutes",
                            label: "Show",
                            menu: [
                              {
                                items: MEASURES.map((label, idx) => ({
                                  id: String(idx),
                                  title: label,
                                  checked: idx === model.measure,
                                })),
                              },
                            ],
                          },
                        ],
                        onSelect: (measure) =>
                          Message.SelectMeasure({ measure }),
                      }),
                    ),
                    heatValues.length === 168 && heatPeak > 0
                      ? h.view.style({ gap: 3 }).children(
                          h.view
                            .style({
                              flexDirection: "row",
                              paddingLeft: 42,
                            })
                            .children(
                              ...["0", "6", "12", "18"].map((hour) =>
                                text(h, hour, type.caption, theme.ink)
                                  .key(`hour-${hour}`)
                                  .style({ flex: 1 }),
                              ),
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
                                text(h, dayName, type.caption, theme.ink).style(
                                  { width: 42 },
                                ),
                                ...rowValues.map((value, hour) =>
                                  h.view.key(`${dayName}-${hour}`).style({
                                    flex: 1,
                                    height: 21,
                                    borderRadius: 2,
                                    backgroundColor: theme.ink,
                                    opacity:
                                      value === 0
                                        ? 0.07
                                        : 0.22 + (0.78 * value) / heatPeak,
                                  }),
                                ),
                              );
                          }),
                        )
                      : text(
                          h,
                          "No activity for this measure.",
                          type.body,
                          theme.muted,
                        ),
                    text(
                      h,
                      "Stronger color means more activity. Each visit counts toward the hour it began.",
                      type.footnote,
                      theme.muted,
                    ),
                    h.view
                      .style({ gap: 12, paddingTop: 4 })
                      .children(
                        title(h, "Short against long", type.headline),
                        text(
                          h,
                          "Short is 10 minutes or less, long is 20 or more. In between isn’t drawn.",
                          type.footnote,
                          theme.muted,
                        ),
                        splitBarRow(h, "Weekdays", model.time.weekday),
                        splitBarRow(h, "Weekends", model.time.weekend),
                      ),
                  ]),
                model.time.feeds.length > 0 &&
                  roomSection(h, "Your sources", [
                    text(h, "All time", type.body, theme.muted),
                    foldRow(h, {
                      id: "room-feeds-toggle",
                      label: "From your feeds",
                      expanded: model.showFeeds,
                      onPress: Message.ToggleFeeds(),
                    }),
                    model.showFeeds &&
                      h.view.style({ gap: 12 }).children(
                        ...model.time.feeds.map((feed) =>
                          h.view
                            .key(feed.feedId)
                            .style({ gap: 4, paddingVertical: 6 })
                            .children(
                              text(h, feed.title, type.headline, theme.ink),
                              text(
                                h,
                                `${feed.offered} offered · ${feed.opened} opened · ${feed.finished} finished`,
                                type.body,
                                theme.ink,
                              ),
                              feed.skipsMost &&
                                text(
                                  h,
                                  "You rarely open this source.",
                                  type.body,
                                  theme.muted,
                                ),
                            ),
                        ),
                        roomyTextButton(h, {
                          label: "Manage feeds",
                          onPress: Message.OpenSources(),
                        }),
                      ),
                  ]),
              ),
            model.loading &&
              model.pages === null &&
              loading(h, "Estimated pages"),
            !widespreadFailure &&
              model.pagesError !== null &&
              problem(h, `Couldn’t load estimated pages. ${model.pagesError}`, {
                onPress: Message.Refresh(),
              }),
            model.pages !== null &&
              pagesDay !== null &&
              roomSection(h, "Estimated pages", [
                model.pages.visible &&
                pagesDay.goalWords !== null &&
                pagesDay.goalWords > 0
                  ? h.view.style({ gap: 8 }).children(
                      text(
                        h,
                        formatTodayPages(
                          pagesDay.creditedWords,
                          pagesDay.goalWords,
                        ),
                        type.body,
                        theme.ink,
                      ),
                      thinBar(h, pagesDay.creditedWords / pagesDay.goalWords),
                      pagesDay.creditedWords >= pagesDay.goalWords &&
                        h.view
                          .style({
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 8,
                          })
                          .children(
                            symbol(h, "checkmark.circle", {
                              size: 17,
                              color: theme.ink,
                            }),
                            text(h, "Goal reached", type.body, theme.ink),
                          ),
                    )
                  : text(
                      h,
                      formatTodayPages(pagesDay.creditedWords, null),
                      type.body,
                      theme.ink,
                    ),
                model.pages.pendingGoalDay !== undefined &&
                  model.pages.pendingGoalDay !== null &&
                  model.pages.pendingGoalDay > model.pages.today &&
                  (model.pages.pendingGoalWords ?? null) !==
                    pagesDay.goalWords &&
                  text(
                    h,
                    model.pages.pendingGoalWords !== undefined &&
                      model.pages.pendingGoalWords !== null
                      ? `${formatPages(model.pages.pendingGoalWords)} pages a day from ${formatDayLabel(model.pages.pendingGoalDay, false)}`
                      : `Daily goal off from ${formatDayLabel(model.pages.pendingGoalDay, false)}`,
                    type.body,
                    theme.muted,
                  ),
                roomyTextButton(h, {
                  label: model.pages.visible
                    ? "Edit daily goal"
                    : "Set a daily goal",
                  onPress: Message.OpenGoalEditor(),
                }),
                text(
                  h,
                  "One page is 300 words. Downloads count when their paragraphs match the web article. Visible article text counts once, even if you stop partway through. Rereading, listening alone and books don’t add pages.",
                  type.footnote,
                  theme.muted,
                ),
                text(
                  h,
                  model.pages.trackedFrom !== null
                    ? `Tracking began ${formatDayLabel(model.pages.trackedFrom, true)} in ${model.pages.timeZone}.`
                    : "Page tracking hasn’t started yet.",
                  type.footnote,
                  theme.muted,
                ),
                foldRow(h, {
                  id: "room-daily-history-toggle",
                  label: "Daily history",
                  expanded: model.showDailyHistory,
                  onPress: Message.ToggleDailyHistory(),
                }),
                model.showDailyHistory &&
                  h.view
                    .style({ gap: 4 })
                    .children(
                      ...daysInPeriod(model.pages.today, model.period).map(
                        (day) =>
                          labeledRow(
                            h,
                            day,
                            formatDayLabel(day, true),
                            model.pages !== null
                              ? daySummaryText(model.pages, day)
                              : "0",
                          ),
                      ),
                    ),
              ]),
            !widespreadFailure &&
              model.habitsError !== null &&
              problem(h, `Couldn’t load reading habits. ${model.habitsError}`, {
                onPress: Message.Refresh(),
              }),
            model.habits !== null &&
              roomSection(h, "How you read", [
                ...model.habits.timesChosen.map((choice) =>
                  labeledRow(
                    h,
                    `time-${choice.minutes}`,
                    `${choice.minutes} min`,
                    `Chosen ${choice.count}×`,
                  ),
                ),
                labeledRow(
                  h,
                  "another",
                  "Asked for another",
                  String(model.habits.anotherPresses),
                ),
                labeledRow(
                  h,
                  "finished",
                  "Finished",
                  String(model.habits.finishes),
                ),
                labeledRow(
                  h,
                  "unfinished",
                  "Left unfinished",
                  String(model.habits.leftUnfinished),
                ),
                model.habits.partial &&
                  text(
                    h,
                    "Only recent activity is included. Try a shorter period.",
                    type.footnote,
                    theme.muted,
                  ),
              ]),
            !widespreadFailure &&
              model.topicsError !== null &&
              problem(h, `Couldn’t load topics. ${model.topicsError}`, {
                onPress: Message.Refresh(),
              }),
            model.topics !== null &&
              roomSection(h, "What held your attention", [
                model.topics.length === 0 &&
                  text(
                    h,
                    "No reading time on tagged articles yet.",
                    type.body,
                    theme.muted,
                  ),
                ...model.topics.map((topic) =>
                  h.view
                    .key(topic.name)
                    .style({ gap: 6, paddingBottom: 4 })
                    .children(
                      text(h, topic.name, type.headline, theme.ink),
                      thinBar(h, topic.minutes / maxTopicMinutes),
                      text(
                        h,
                        `${topic.minutes} min · ${topic.articles} read · ${topic.finished}${topic.outcomesPartial ? "+" : ""} finished · ${topic.skipped}${topic.outcomesPartial ? "+" : ""} skipped`,
                        type.subheadline,
                        theme.muted,
                      ),
                    ),
                ),
                model.topics.some((topic) => topic.outcomesPartial) &&
                  text(
                    h,
                    "Some finishes and skips are missing.",
                    type.footnote,
                    theme.muted,
                  ),
              ]),
            firstMerge !== null &&
              roomSection(h, "Related topics", [
                firstMerge.merging
                  ? h.view.style({ gap: 8 }).children(
                      text(
                        h,
                        `Merging “${firstMerge.from}” into “${firstMerge.into}”.`,
                        type.body,
                        theme.ink,
                      ),
                      roomyTextButton(h, {
                        label: "Refresh",
                        onPress: Message.Refresh(),
                      }),
                    )
                  : h.view.style({ gap: 8 }).children(
                      text(
                        h,
                        `Do “${firstMerge.from}” and “${firstMerge.into}” mean the same thing?`,
                        type.body,
                        theme.ink,
                      ),
                      roomyTextButton(h, {
                        label: "Review suggestion",
                        onPress: Message.ReviewMerge({
                          suggestionId: firstMerge.suggestionId,
                          from: firstMerge.from,
                          into: firstMerge.into,
                        }),
                        disabled: model.decidingMerge,
                      }),
                      model.decidingMerge && loading(h, "Saving your choice"),
                      model.mergeError !== null && problem(h, model.mergeError),
                    ),
              ]),
            !widespreadFailure &&
              model.lingerError !== null &&
              problem(
                h,
                `Couldn’t load where you linger. ${model.lingerError}`,
                { onPress: Message.Refresh() },
              ),
            model.linger !== null &&
              roomSection(h, "Where you linger", [
                text(
                  h,
                  "Average time on paragraphs you paused over for at least a second. A topic needs eight such paragraphs.",
                  type.footnote,
                  theme.muted,
                ),
                model.linger.topics.length === 0 &&
                  text(
                    h,
                    "No topics have enough paragraphs yet.",
                    type.body,
                    theme.ink,
                  ),
                ...model.linger.topics.map((topic) =>
                  h.view
                    .key(topic.name)
                    .style({ gap: 4 })
                    .children(
                      text(h, topic.name, type.headline, theme.ink),
                      text(
                        h,
                        `${topic.secondsPerParagraph} seconds per paragraph`,
                        type.body,
                        theme.ink,
                      ),
                      text(
                        h,
                        `${plural(topic.paragraphs, "paragraph")} · ${plural(topic.articles, "article")}`,
                        type.footnote,
                        theme.muted,
                      ),
                    ),
                ),
                model.linger.partial &&
                  text(
                    h,
                    "Only recent activity is included. Try a shorter period.",
                    type.footnote,
                    theme.muted,
                  ),
              ]),
            !widespreadFailure &&
              model.engagementError !== null &&
              problem(
                h,
                `Couldn’t load marks and notes. ${model.engagementError}`,
                { onPress: Message.Refresh() },
              ),
            model.engagement !== null &&
              roomSection(h, "Marks and notes", [
                model.engagement.articles.length === 0 &&
                  !model.engagement.partial &&
                  !model.engagement.articlesPartial &&
                  text(
                    h,
                    "No marks or notes in this period.",
                    type.body,
                    theme.muted,
                  ),
                ...model.engagement.articles.map((article) =>
                  h.view
                    .key(article.articleId)
                    .style({ gap: 6, paddingBottom: 8 })
                    .children(
                      roomyTextButton(h, {
                        label: article.title,
                        serifTitle: true,
                        onPress: Message.OpenArticle({
                          articleId: article.articleId,
                        }),
                      }),
                      text(
                        h,
                        `${plural(article.personalHighlights, "highlight")} · ${plural(article.personalUnderlines, "underline")} · ${plural(article.notes, "note")}`,
                        type.subheadline,
                        theme.ink,
                      ),
                      article.personalMarksPerThousandWords !== null &&
                        article.wordCount !== null &&
                        text(
                          h,
                          `${article.personalMarksPerThousandWords} marks per 1,000 words · ${article.wordCount} words`,
                          type.subheadline,
                          theme.ink,
                        ),
                      article.lastPersonalAt !== null &&
                        text(
                          h,
                          `Last marked ${formatTimestampDate(article.lastPersonalAt)}`,
                          type.subheadline,
                          theme.ink,
                        ),
                      article.aiMarginNotes > 0 &&
                        text(
                          h,
                          `Lyrid’s notes opened · ${article.aiMarginNotes}`,
                          type.subheadline,
                          theme.ink,
                        ),
                      article.lastImportedAt !== null &&
                        text(
                          h,
                          `Readwise imported ${article.importedHighlights} highlights and ${article.importedUnderlines} underlines. Last import ${formatTimestampDate(article.lastImportedAt)}.`,
                          type.subheadline,
                          theme.ink,
                        ),
                    ),
                ),
                model.engagement.articlesPartial &&
                  text(
                    h,
                    "Only some articles are shown.",
                    type.footnote,
                    theme.muted,
                  ),
                model.engagement.partial &&
                  text(
                    h,
                    "Only recent activity is included. Try a shorter period.",
                    type.footnote,
                    theme.muted,
                  ),
              ]),
          ),
      ),
      model.dictionary && renderDictionarySheets(h, model, dictActions),
      model.editingGoal &&
        Modal(h, {
          onRequestClose: Message.CloseGoalEditor(),
          animationType: "slide",
          presentationStyle: "pageSheet",
          allowSwipeDismissal: !model.savingGoal,
        }).children(
          h.view.style({ flex: 1, backgroundColor: theme.page }).children(
            h.view.style({
              alignSelf: "center",
              marginTop: 6,
              width: 36,
              height: 5,
              borderRadius: 3,
              backgroundColor: theme.rule,
            }),
            h.view
              .style({
                minHeight: 60,
                paddingHorizontal: 16,
                flexDirection: "row",
                alignItems: "center",
              })
              .children(
                h.view.style({ width: 88, alignItems: "flex-start" }).children(
                  nativeButtons(h, {
                    id: "goal-cancel",
                    items: [
                      {
                        id: "cancel",
                        title: "Cancel",
                        label: "Cancel",
                        disabled: model.savingGoal,
                      },
                    ],
                    onPress: () => Message.CloseGoalEditor(),
                  }),
                ),
                h.view
                  .style({ flex: 1, alignItems: "center" })
                  .children(title(h, "Daily goal", type.headline)),
                h.view.style({ width: 88, alignItems: "flex-end" }).children(
                  nativeButtons(h, {
                    id: "goal-save",
                    items: [
                      {
                        id: "save",
                        title: "Save",
                        label: "Save",
                        disabled: model.savingGoal || parsedDraft === null,
                      },
                    ],
                    onPress: () => Message.SaveGoal(),
                  }),
                ),
              ),
            screenScroll(h, { gap: 16 }).children(
              h.view.style({ gap: 8 }).children(
                h.view
                  .style({
                    backgroundColor: theme.surface,
                    borderRadius: 26,
                    paddingHorizontal: 16,
                    minHeight: 52,
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                  })
                  .children(
                    text(h, "Pages a day", type.body, theme.ink),
                    h.input
                      .key("goal-pages-input")
                      .prop("testID", "goal-pages-input")
                      .prop("accessibilityLabel", "Pages a day")
                      .prop("value", model.goalDraft)
                      .prop("placeholder", "1")
                      .prop("placeholderTextColor", theme.muted)
                      .prop("keyboardType", "number-pad")
                      .prop("editable", !model.savingGoal)
                      .style({
                        flex: 1,
                        minHeight: 44,
                        fontSize: 17,
                        color: theme.ink,
                        textAlign: "right",
                      })
                      .on("input", ({ value }) =>
                        Message.GoalDraftChanged({ text: value }),
                      ),
                  ),
                text(
                  h,
                  parsedDraft === null && model.goalDraft.trim().length > 0
                    ? "Enter a whole number from 1 to 1,000."
                    : "Your first goal starts today. Changes start tomorrow. Turning off your goal hides it now and keeps your history.",
                  { ...type.footnote, paddingHorizontal: 16 },
                  theme.muted,
                ),
              ),
              model.goalSaveError !== null && problem(h, model.goalSaveError),
              model.savingGoal && loading(h, "Saving goal"),
              model.pages !== null &&
                model.pages.visible &&
                h.view
                  .style({
                    backgroundColor: theme.surface,
                    borderRadius: 26,
                    paddingHorizontal: 16,
                    overflow: "hidden",
                  })
                  .children(
                    textButton(h, {
                      label: "Turn off goal",
                      onPress: Message.AskTurnOffGoal(),
                      danger: true,
                      disabled: model.savingGoal,
                    }),
                  ),
            ),
          ),
        ),
    );
  },
});

export const ReadingRoomScreen = Component.provide(
  ReadingRoomView,
  Layer.mergeAll(
    LoadRoom.layer,
    SaveGoal.layer,
    DecideMerge.layer,
    LoadDictSummary.layer,
    LoadDictHeadwords.layer,
    LoadDictSenses.layer,
    LoadDictFallback.layer,
    LoadDictMonthCount.layer,
    PrepareDictWords.layer,
    LookupEnglishWord.layer,
    LoadArticlesForAdd.layer,
    RecordLookupWord.layer,
  ),
);
