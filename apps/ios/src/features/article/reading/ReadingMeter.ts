import { Native } from "@effect/ui-native";
import { AppState } from "@effect/ui-native/kit";
import { Clock, Effect, Layer, Schedule, Schema, Stream } from "effect";
import { Command, Component, Subscription, UiSchema } from "effect/ui";
import { AccountApi } from "../../../account/AccountApi";
import { loadMeasuring } from "../../settings/readingTimePreference";
import { uuid } from "../ArticleSource";
import { sendReadingCheckpoint } from "./ReadingQueue";
import {
  checkpointFields,
  countWords,
  countPageCredit,
  currentTimeZone,
  dayInZone,
  emptyPageClock,
  emptySample,
  pageSourceKey,
  tickReading,
  type PageClockState,
  type PageSource,
  type ReadingSample,
  type VisibleSpan,
} from "./ReadingTimeCore";

const PageCreditModel = Schema.Struct({
  sourceId: Schema.String,
  coverage: Schema.String,
  visualTimeMs: Schema.Finite,
  timeZone: Schema.String,
  goalWords: Schema.optionalKey(Schema.Finite),
});

const PageSourceModel = Schema.Struct({
  sourceId: Schema.String,
  paragraphWords: Schema.Array(Schema.Finite),
  nativeIndices: Schema.optionalKey(Schema.Array(Schema.Finite)),
  nativeWords: Schema.optionalKey(Schema.Array(Schema.Finite)),
  coverage: Schema.String,
  timeZone: Schema.String,
  goalWords: Schema.optionalKey(Schema.Finite),
  pendingGoalDay: Schema.optionalKey(Schema.String),
  pendingGoalWords: Schema.optionalKey(Schema.Finite),
});

const SampleModel = Schema.Struct({
  id: Schema.String,
  start: Schema.Finite,
  end: Schema.Finite,
  timeZone: Schema.optionalKey(Schema.String),
  pageCredit: Schema.optionalKey(PageCreditModel),
  active: Schema.Finite,
  visible: Schema.Finite,
});

const ClockModel = Schema.Struct({
  visit: Schema.NullOr(Schema.String),
  allowance: Schema.Record(Schema.String, Schema.Finite),
  exposure: Schema.Record(Schema.String, Schema.Finite),
});

const Props = Schema.Struct({
  articleId: Schema.String,
  active: Schema.Boolean,
  eligible: Schema.Boolean,
  reading: Schema.Boolean,
  scrolling: Schema.Boolean,
  paragraphs: Schema.Array(Schema.String),
  visibleParagraphs: Schema.Array(Schema.Finite),
  percent: Schema.Finite,
  paragraphIndex: Schema.Finite,
  visitId: Schema.String,
  startedAt: Schema.Finite,
  activityAt: Schema.Finite,
  departures: Schema.Finite,
});
type PropsType = typeof Props.Type;

const Model = Schema.Struct({
  enabled: Schema.Boolean,
  account: Schema.NullOr(Schema.String),
  appActive: Schema.Boolean,
  source: Schema.NullOr(PageSourceModel),
  clock: ClockModel,
  sample: Schema.NullOr(SampleModel),
  lastTick: Schema.NullOr(Schema.Finite),
  lastActivityWall: Schema.Finite,
  savedAtClock: Schema.Finite,
  seenActivityAt: Schema.Finite,
  activityPending: Schema.Boolean,
  visitId: Schema.String,
});
type ModelType = typeof Model.Type;

const Checkpoint = Schema.Struct({
  articleId: Schema.String,
  visitId: Schema.String,
  day: Schema.String,
  startedAt: Schema.Finite,
  updatedAt: Schema.Finite,
  activeTimeMs: Schema.Finite,
  visibleTimeMs: Schema.Finite,
  timeSpentMs: Schema.Finite,
  maxScrollPercent: Schema.Finite,
  paragraphIndex: Schema.Finite,
  annotationsOpened: Schema.Array(Schema.String),
  finished: Schema.Boolean,
  pageCredit: Schema.optionalKey(
    Schema.Struct({
      sourceId: Schema.String,
      coverage: Schema.String,
      visualTimeMs: Schema.Finite,
      timeZone: Schema.String,
      goalWords: Schema.NullOr(Schema.Finite),
    }),
  ),
});
type CheckpointType = typeof Checkpoint.Type;

const PreparedSource = Schema.Union([
  Schema.Struct({
    sourceId: Schema.String,
    coverage: Schema.String,
    paragraphWords: Schema.Array(Schema.Finite),
    timeZone: Schema.String,
    goalWords: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
    pendingGoalDay: Schema.optionalKey(Schema.NullOr(Schema.String)),
    pendingGoalWords: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  }),
  Schema.Struct({ unavailable: Schema.String }),
]);

const ArticleText = Schema.NullOr(
  Schema.Struct({
    article: Schema.NullOr(
      Schema.Struct({
        content: Schema.optionalKey(Schema.NullOr(Schema.String)),
        contentHtml: Schema.optionalKey(Schema.NullOr(Schema.String)),
      }),
    ),
  }),
);

const MeterMessage = UiSchema.TaggedEnum({
  Loaded: {
    articleId: Schema.String,
    enabled: Schema.Boolean,
    account: Schema.NullOr(Schema.String),
    source: Schema.NullOr(PageSourceModel),
    timeZone: Schema.String,
    at: Schema.Finite,
  },
  Disabled: { articleId: Schema.String },
  Replaced: {},
  NewVisit: {},
  VisitStarted: { at: Schema.Finite },
  Ticked: { at: Schema.Finite },
  ActivityObserved: {},
  Paused: {},
  Departed: {},
  AppStateChanged: { active: Schema.Boolean },
  Checkpointed: {},
});
type MeterMessage = typeof MeterMessage.Type;

const initialModel = (props: PropsType): ModelType => ({
  enabled: false,
  account: null,
  appActive: true,
  source: null,
  clock: { visit: null, allowance: {}, exposure: {} },
  sample: null,
  lastTick: null,
  lastActivityWall: props.startedAt,
  savedAtClock: 0,
  seenActivityAt: props.activityAt,
  activityPending: false,
  visitId: props.visitId,
});

class LoadMeter extends Command.Service<LoadMeter>()("ArticleReading.load", {
  args: {
    articleId: Schema.String,
    paragraphs: Schema.Array(Schema.String),
  },
  success: Schema.Union([
    MeterMessage.cases.Loaded,
    MeterMessage.cases.Disabled,
  ]),
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ articleId, paragraphs }) =>
          Effect.gen(function* () {
            const account = yield* api.account.pipe(
              Effect.orElseSucceed(() => null),
            );
            if (account === null) return MeterMessage.Disabled({ articleId });
            const enabled = yield* loadMeasuring(account).pipe(
              Effect.orElseSucceed(() => false),
            );
            if (!enabled) return MeterMessage.Disabled({ articleId });
            const at = yield* Clock.currentTimeMillis;
            const timeZone = currentTimeZone();
            const words = paragraphs.map(countWords);
            let source: PageSource | null = null;
            if (words.length > 0 && words.every((count) => count > 0)) {
              const found = yield* api
                .query("readerBootstrap:get", { articleId }, ArticleText)
                .pipe(Effect.orElseSucceed(() => null));
              const content = found?.article?.content ?? "";
              const html = found?.article?.contentHtml ?? "";
              const prepared = yield* api
                .mutation(
                  "readingPages:prepareSource",
                  {
                    articleId,
                    sourceKey: pageSourceKey(content, html),
                    paragraphWords: words,
                    timeZone,
                  },
                  PreparedSource,
                )
                .pipe(Effect.orElseSucceed(() => null));
              const owner = yield* api.account.pipe(
                Effect.orElseSucceed(() => null),
              );
              if (owner !== account) {
                return MeterMessage.Disabled({ articleId });
              }
              if (prepared !== null && "sourceId" in prepared) {
                const goalWords = prepared.goalWords ?? undefined;
                const pendingGoalDay = prepared.pendingGoalDay ?? undefined;
                const pendingGoalWords = prepared.pendingGoalWords ?? undefined;
                source = {
                  sourceId: prepared.sourceId,
                  paragraphWords:
                    prepared.paragraphWords.length > 0
                      ? prepared.paragraphWords
                      : words,
                  coverage: prepared.coverage,
                  timeZone: prepared.timeZone,
                  ...(goalWords === undefined ? {} : { goalWords }),
                  ...(pendingGoalDay === undefined ? {} : { pendingGoalDay }),
                  ...(pendingGoalWords === undefined
                    ? {}
                    : { pendingGoalWords }),
                };
              }
            }
            const owner = yield* api.account.pipe(
              Effect.orElseSucceed(() => null),
            );
            if (owner !== account) return MeterMessage.Disabled({ articleId });
            return MeterMessage.Loaded({
              articleId,
              enabled: true,
              account,
              source,
              timeZone,
              at,
            });
          }),
    ),
  );
}

const StartVisit = Command.make("ArticleReading.startVisit", {}, () =>
  Effect.map(Clock.currentTimeMillis, (at) =>
    MeterMessage.VisitStarted({ at }),
  ),
);

const toCheckpointFields = (fields: CheckpointType) => ({
  ...fields,
  annotationsOpened: [...fields.annotationsOpened],
  ...(fields.pageCredit === undefined
    ? {}
    : { pageCredit: { ...fields.pageCredit } }),
});

class SaveReading extends Command.Service<SaveReading>()(
  "ArticleReading.save",
  {
    args: {
      articleId: Schema.String,
      account: Schema.String,
      fields: Checkpoint,
    },
    success: MeterMessage.cases.Checkpointed,
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ articleId, account, fields }) =>
          Effect.gen(function* () {
            const key = `${articleId}:${fields.visitId}:${fields.day}`;
            yield* sendReadingCheckpoint(
              api,
              account,
              key,
              toCheckpointFields(fields),
            );
            return MeterMessage.Checkpointed();
          }),
    ),
  );
}

const readingTick = Subscription.make(
  "article-reading-tick",
  Stream.fromSchedule(Schedule.spaced("2 seconds")).pipe(
    Stream.mapEffect(() =>
      Effect.map(Clock.currentTimeMillis, (at) => MeterMessage.Ticked({ at })),
    ),
  ),
);

const saveCommand = (
  props: PropsType,
  model: ModelType,
  sample: ReadingSample,
) =>
  model.enabled &&
  model.account !== null &&
  (sample.active > 0 || sample.visible > 0)
    ? SaveReading.make({
        articleId: props.articleId,
        account: model.account,
        fields: checkpointFields({
          articleId: props.articleId,
          sample,
          percent: props.percent,
          paragraphIndex: props.paragraphIndex,
        }),
      })
    : undefined;

const visibleMap = (
  source: PageSource,
  positions: ReadonlyArray<number>,
): ReadonlyMap<number, VisibleSpan> => {
  const visible = new Map<number, VisibleSpan>();
  for (const position of positions) {
    const words = source.paragraphWords[position] ?? 0;
    const cells = Math.ceil(words / 8);
    if (cells > 0) visible.set(position, { from: 0, to: cells });
  }
  return visible;
};

const Meter = Native.component({
  name: "ArticleReadingMeter",
  props: Props,
  model: Model,
  message: MeterMessage,
  restore: false,
}).make({
  init: ($) =>
    $.set(initialModel($.props))
      .evolve({ visitId: $.props.visitId })
      .run(
        LoadMeter.make({
          articleId: $.props.articleId,
          paragraphs: [...$.props.paragraphs],
        }),
      ),
  onPropsChange: (props, previous) => {
    if (props.articleId !== previous.articleId) return MeterMessage.Replaced();
    if (
      props.visitId !== previous.visitId ||
      props.startedAt !== previous.startedAt
    ) {
      return MeterMessage.NewVisit();
    }
    if (previous.active && !props.active) return MeterMessage.Paused();
    if (!previous.active && props.active) {
      return MeterMessage.ActivityObserved();
    }
    if (props.departures !== previous.departures) {
      return MeterMessage.Departed();
    }
    return undefined;
  },
  update: {
    Loaded: ($, { articleId, enabled, account, source, timeZone, at }) => {
      if ($.props.articleId !== articleId) return $;
      if (!enabled) {
        return $.evolve({
          enabled: false,
          account: null,
          source: null,
          sample: null,
          clock: { visit: null, allowance: {}, exposure: {} },
        });
      }
      const zone = source?.timeZone ?? timeZone;
      const sample = emptySample($.props.visitId, $.props.startedAt, zone);
      return $.evolve({
        enabled: true,
        account,
        source,
        clock: { ...emptyPageClock },
        sample,
        lastTick: at,
        lastActivityWall: $.props.startedAt,
        savedAtClock: at,
        seenActivityAt: $.props.activityAt,
        activityPending: false,
        visitId: $.props.visitId,
      });
    },
    Disabled: ($, { articleId }) => {
      if ($.props.articleId !== articleId) return $;
      return $.evolve({
        enabled: false,
        account: null,
        source: null,
        sample: null,
        lastTick: null,
        clock: { visit: null, allowance: {}, exposure: {} },
      });
    },
    Replaced: ($) =>
      $.set({ ...initialModel($.props), visitId: $.props.visitId }).run(
        LoadMeter.make({
          articleId: $.props.articleId,
          paragraphs: [...$.props.paragraphs],
        }),
      ),
    NewVisit: ($) => {
      const { account, enabled, sample } = $.model;
      const started = $.evolve({ visitId: $.props.visitId });
      const saved =
        enabled && account !== null && sample !== null
          ? saveCommand($.props, $.model, sample)
          : undefined;
      const next = saved === undefined ? started : started.run(saved);
      return next.run(StartVisit.make({}));
    },
    VisitStarted: ($, { at }) => {
      if (!$.model.enabled || $.model.account === null) return $;
      const zone = $.model.source?.timeZone ?? currentTimeZone();
      return $.evolve({
        sample: emptySample($.props.visitId, $.props.startedAt, zone),
        lastTick: at,
        lastActivityWall: $.props.startedAt,
        savedAtClock: at,
        seenActivityAt: $.props.activityAt,
        activityPending: false,
      });
    },
    Ticked: ($, { at }) => {
      const model = $.model;
      const props = $.props;
      if (!model.enabled || model.account === null || !props.eligible) {
        return $;
      }
      const sample = model.sample;
      if (sample === null) return $.evolve({ lastTick: at });
      const lastTick = model.lastTick;
      if (lastTick === null) {
        return $.evolve({ lastTick: at, seenActivityAt: props.activityAt });
      }
      const elapsed = at - lastTick;
      if (!(elapsed > 0)) return $;
      if (!(props.active && model.appActive)) {
        return $.evolve({
          lastTick: at,
          sample: { ...sample, end: sample.end + elapsed },
          seenActivityAt: props.activityAt,
        });
      }
      const nowWall = sample.end + elapsed;
      let nextSample = sample;
      let nextClock: PageClockState = model.clock;
      let nextSource: PageSource | null = model.source;
      let activityWall =
        model.activityPending || props.activityAt !== model.seenActivityAt
          ? nowWall
          : model.lastActivityWall;
      const zone =
        nextSource?.timeZone ?? nextSample.timeZone ?? currentTimeZone();
      if (
        nextSample.timeZone !== zone ||
        dayInZone(nextSample.start, zone) !== dayInZone(nowWall, zone)
      ) {
        nextSample = emptySample(uuid(), nowWall, zone);
        activityWall = nowWall;
      }
      const activeBefore = nextSample.active;
      nextSample = tickReading(nextSample, nowWall, activityWall, false);
      if (nextSource !== null) {
        const ms =
          props.reading && !props.scrolling
            ? nextSample.active - activeBefore
            : 0;
        const counted = countPageCredit(
          nextClock,
          ms,
          ms > 0 ? visibleMap(nextSource, props.visibleParagraphs) : new Map(),
          nextSource,
          nextSample,
        );
        nextClock = counted.clock;
        nextSource = counted.source;
        nextSample = counted.sample;
      }
      const due =
        !props.scrolling &&
        at - model.savedAtClock >= 30_000 &&
        (nextSample.active > 0 || nextSample.visible > 0);
      const next = $.evolve({
        sample: nextSample,
        source: nextSource,
        clock: nextClock,
        lastTick: at,
        lastActivityWall: activityWall,
        seenActivityAt: props.activityAt,
        activityPending: false,
        ...(due ? { savedAtClock: at } : {}),
      });
      if (!due) return next;
      const command = saveCommand(props, model, nextSample);
      return command === undefined ? next : next.run(command);
    },
    ActivityObserved: ($) =>
      $.evolve({
        activityPending: true,
        seenActivityAt: $.props.activityAt,
      }),
    Paused: ($) => {
      const { enabled, account, sample } = $.model;
      if (!enabled || account === null || sample === null) return $;
      const command = saveCommand($.props, $.model, sample);
      return command === undefined ? $ : $.run(command);
    },
    Departed: ($) => {
      const { enabled, account, sample } = $.model;
      if (!enabled || account === null || sample === null) return $;
      const command = saveCommand($.props, $.model, sample);
      return command === undefined ? $ : $.run(command);
    },
    AppStateChanged: ($, { active }) => {
      const next = $.evolve({ appActive: active });
      if (active) return next;
      const { enabled, account, sample } = $.model;
      if (!enabled || account === null || sample === null) return next;
      const command = saveCommand($.props, $.model, sample);
      return command === undefined ? next : next.run(command);
    },
    Checkpointed: ($) => $,
  },
  subscriptions: ({ model, props }) => [
    ...(model.enabled && model.account !== null && props.eligible
      ? [readingTick]
      : []),
    AppState.onChange((state) =>
      MeterMessage.AppStateChanged({ active: state === "active" }),
    ),
  ],
  view: (h) =>
    h.view
      .prop("testID", "article-reading-meter")
      .style({ width: 0, height: 0 })
      .children(),
});

export const ReadingMeter = Component.provide(
  Meter,
  Layer.mergeAll(LoadMeter.layer, SaveReading.layer),
);
