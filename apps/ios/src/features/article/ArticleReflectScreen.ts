import { Native } from "@effect/ui-native";
import { Keyboard, Pressable } from "@effect/ui-native/kit";
import { Effect, Layer, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { AccountApi } from "../../account/AccountApi";
import {
  emptyState,
  hairline,
  loading,
  problem,
  screen,
  screenScroll,
  symbol,
  text,
  textButton,
  title,
  topBar,
} from "../../ui/pieces";
import { theme } from "../../ui/theme";
import { serif, type } from "../../ui/type";
import {
  enqueueOperations,
  flushAccountWrites,
  type QueuedOperation,
} from "../../sync/AccountWriteQueue";

const RATINGS: ReadonlyArray<string> = [
  "Not for me",
  "Meh",
  "Fine",
  "Good",
  "Loved it",
];

const DEFAULT_TAGS: ReadonlyArray<string> = [
  "Changed my mind",
  "Learned a lot",
  "Made me think",
  "Beautifully written",
  "Useful",
  "Disagree",
  "Too long",
  "Want to reread",
];

const MAX_TAGS = 12;

const ArticleDoc = Schema.Struct({
  _id: Schema.String,
  title: Schema.String,
  finishedAt: Schema.optionalKey(Schema.Finite),
});

const ReflectionDoc = Schema.Struct({
  _id: Schema.String,
  strongestPoint: Schema.String,
  weakestAssumption: Schema.String,
  credibleCounterview: Schema.String,
  questionForYou: Schema.String,
  userResponse: Schema.optionalKey(Schema.String),
});

const ImpressionDoc = Schema.Struct({
  _id: Schema.String,
  rating: Schema.optionalKey(Schema.Finite),
  tags: Schema.Array(Schema.String),
  note: Schema.optionalKey(Schema.String),
});

const Impression = Schema.Struct({
  rating: Schema.NullOr(Schema.Finite),
  tags: Schema.Array(Schema.String),
  note: Schema.String,
});

function mergedWords(mine: string, base: string, theirs: string): string {
  const [local, before, remote] = [mine, base, theirs].map((words) =>
    words.trim(),
  );
  if (remote === before) return mine;
  if (local === before) return theirs;
  if (remote === local || !remote) return mine;
  if (!local || remote.endsWith(local)) return theirs;
  if (local.startsWith(remote)) return mine;
  return `${remote}\n\n${local}`;
}

const ArchiveResult = Schema.Struct({
  changed: Schema.Boolean,
  finishedAt: Schema.Finite,
});

const Message = UiSchema.TaggedEnum({
  Back: {},
  Load: {},
  Loaded: {
    articleTitle: Schema.NullOr(Schema.String),
    finishedAt: Schema.NullOr(Schema.Finite),
    reflection: Schema.NullOr(ReflectionDoc),
    rating: Schema.NullOr(Schema.Finite),
    tags: Schema.Array(Schema.String),
    note: Schema.String,
  },
  LoadFailed: { message: Schema.String },
  ResponseChanged: { text: Schema.String },
  SaveResponse: {},
  ResponseSaved: { userResponse: Schema.String },
  ResponseFailed: { message: Schema.String },
  SetRating: { value: Schema.Finite },
  ToggleTag: { tag: Schema.String },
  NoteChanged: { text: Schema.String },
  SaveImpression: {},
  ImpressionSaved: { impression: Impression },
  ImpressionFailed: { message: Schema.String },
  ToggleFinished: {},
  FinishUpdated: { finishedAt: Schema.NullOr(Schema.Finite) },
  FinishFailed: { message: Schema.String },
});

class LoadReflection extends Command.Service<LoadReflection>()(
  "ArticleReflect.load",
  {
    args: { articleId: Schema.String },
    success: Schema.Union([Message.cases.Loaded, Message.cases.LoadFailed]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ articleId }: { readonly articleId: string }) =>
          Effect.gen(function* () {
            yield* flushAccountWrites(api);
            const [article, reflection, impression] = yield* Effect.all([
              api.query(
                "articles:getById",
                { articleId },
                Schema.NullOr(ArticleDoc),
              ),
              api.query(
                "reflections:getByArticle",
                { articleId },
                Schema.NullOr(ReflectionDoc),
              ),
              api.query(
                "impressions:getByArticle",
                { articleId },
                Schema.NullOr(ImpressionDoc),
              ),
            ]);
            return Message.Loaded({
              articleTitle: article?.title ?? null,
              finishedAt: article?.finishedAt ?? null,
              reflection,
              rating: impression?.rating ?? null,
              tags: impression?.tags ?? [],
              note: impression?.note ?? "",
            });
          }).pipe(
            Effect.catch((error) =>
              Effect.succeed(Message.LoadFailed({ message: error.message })),
            ),
          ),
    ),
  );
}

class SaveReflectionResponse extends Command.Service<SaveReflectionResponse>()(
  "ArticleReflect.saveResponse",
  {
    args: {
      articleId: Schema.String,
      reflectionId: Schema.String,
      userResponse: Schema.String,
      base: Schema.String,
    },
    success: Schema.Union([
      Message.cases.ResponseSaved,
      Message.cases.ResponseFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ articleId, reflectionId, userResponse, base }) =>
          Effect.gen(function* () {
            yield* flushAccountWrites(api);
            const outcome = yield* Effect.gen(function* () {
              const remote = yield* api.query(
                "reflections:getByArticle",
                { articleId },
                Schema.NullOr(ReflectionDoc),
              );
              const theirs = remote?.userResponse ?? "";
              const merged = mergedWords(userResponse, base, theirs);
              if (merged !== theirs) {
                yield* api.mutation(
                  "reflections:saveResponse",
                  { reflectionId, userResponse: merged },
                  Schema.Unknown,
                );
              }
              return Message.ResponseSaved({ userResponse: merged });
            }).pipe(
              Effect.match({
                onSuccess: (message) => ({ _tag: "Done" as const, message }),
                onFailure: (error) => ({ _tag: "Failed" as const, error }),
              }),
            );
            if (outcome._tag === "Done") return outcome.message;
            if (outcome.error.reason === "offline") {
              const queued = yield* enqueueOperations(api, [
                {
                  _tag: "Reflection",
                  id: `reflection:${reflectionId}`,
                  articleId,
                  reflectionId,
                  userResponse,
                  base,
                },
              ]);
              if (queued) return Message.ResponseSaved({ userResponse });
            }
            return Message.ResponseFailed({ message: outcome.error.message });
          }),
    ),
  );
}

class SaveImpression extends Command.Service<SaveImpression>()(
  "ArticleReflect.saveImpression",
  {
    args: {
      articleId: Schema.String,
      mine: Impression,
      base: Impression,
    },
    success: Schema.Union([
      Message.cases.ImpressionSaved,
      Message.cases.ImpressionFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ articleId, mine, base }) =>
          Effect.gen(function* () {
            yield* flushAccountWrites(api);
            const outcome = yield* Effect.gen(function* () {
              const remote = yield* api.query(
                "impressions:getByArticle",
                { articleId },
                Schema.NullOr(ImpressionDoc),
              );
              const theirs = {
                rating: remote?.rating ?? null,
                tags: remote?.tags ?? [],
                note: remote?.note ?? "",
              };
              const added = mine.tags.filter((tag) => !base.tags.includes(tag));
              const removed = base.tags.filter(
                (tag) => !mine.tags.includes(tag),
              );
              const rated = mine.rating !== base.rating;
              const tagged = added.length > 0 || removed.length > 0;
              const impression = {
                rating: rated ? mine.rating : theirs.rating,
                tags: [
                  ...theirs.tags.filter(
                    (tag) => !removed.includes(tag) && !added.includes(tag),
                  ),
                  ...added,
                ],
                note: mergedWords(mine.note, base.note, theirs.note),
              };
              const noted = impression.note.trim() !== theirs.note.trim();
              if (rated || tagged || noted) {
                yield* api.mutation(
                  "impressions:save",
                  {
                    articleId,
                    ...(rated ? { rating: impression.rating } : {}),
                    ...(tagged ? { tags: impression.tags } : {}),
                    ...(noted ? { note: impression.note } : {}),
                  },
                  Schema.Unknown,
                );
              }
              return Message.ImpressionSaved({ impression });
            }).pipe(
              Effect.match({
                onSuccess: (message) => ({ _tag: "Done" as const, message }),
                onFailure: (error) => ({ _tag: "Failed" as const, error }),
              }),
            );
            if (outcome._tag === "Done") return outcome.message;
            if (outcome.error.reason === "offline") {
              const queued = yield* enqueueOperations(api, [
                {
                  _tag: "Impression",
                  id: `impression:${articleId}`,
                  articleId,
                  mine,
                  base,
                },
              ]);
              if (queued) return Message.ImpressionSaved({ impression: mine });
            }
            return Message.ImpressionFailed({ message: outcome.error.message });
          }),
    ),
  );
}

class ToggleArticleFinished extends Command.Service<ToggleArticleFinished>()(
  "ArticleReflect.toggleFinished",
  {
    args: {
      articleId: Schema.String,
      finishedAt: Schema.NullOr(Schema.Finite),
    },
    success: Schema.Union([
      Message.cases.FinishUpdated,
      Message.cases.FinishFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ articleId, finishedAt }) =>
          Effect.gen(function* () {
            yield* flushAccountWrites(api);
            const outcome = yield* (
              finishedAt === null
                ? api
                    .mutation("articles:archive", { articleId }, ArchiveResult)
                    .pipe(Effect.map((result) => result.finishedAt))
                : api
                    .mutation(
                      "articles:restore",
                      { articleId, expectedFinishedAt: finishedAt },
                      Schema.Unknown,
                    )
                    .pipe(Effect.as<number | null>(null))
            ).pipe(
              Effect.match({
                onSuccess: (value) => ({ _tag: "Done" as const, value }),
                onFailure: (error) => ({ _tag: "Failed" as const, error }),
              }),
            );
            if (outcome._tag === "Done") {
              return Message.FinishUpdated({ finishedAt: outcome.value });
            }
            if (outcome.error.reason === "offline") {
              const operation: QueuedOperation = {
                _tag: "Lifecycle",
                id: `finish:${articleId}:article`,
                articleId,
                unitIndex: null,
                path:
                  finishedAt === null ? "articles:archive" : "articles:restore",
                args:
                  finishedAt === null
                    ? { articleId }
                    : { articleId, expectedFinishedAt: finishedAt },
                finished: finishedAt === null,
              };
              const queued = yield* enqueueOperations(api, [operation]);
              if (queued) {
                return Message.FinishUpdated({
                  finishedAt: finishedAt === null ? Date.now() : null,
                });
              }
            }
            return Message.FinishFailed({ message: outcome.error.message });
          }),
    ),
  );
}

function promptBlock<M>(
  h: Native.H<M>,
  label: string,
  remark: string | undefined,
  question: string,
) {
  return h.view
    .style({ gap: 4 })
    .children(
      text(h, label, { fontSize: 12, fontWeight: "600" }, theme.muted),
      text(
        h,
        remark ?? question,
        { fontFamily: serif, fontSize: 16, lineHeight: 22 },
        theme.muted,
      ),
    );
}

function finishLabel(toggling: boolean, finished: boolean): string {
  if (toggling) return "Updating…";
  return finished ? "Mark unread" : "Done";
}

const saveImpression = (
  articleId: string,
  model: {
    readonly rating: number | null;
    readonly tags: ReadonlyArray<string>;
    readonly noteDraft: string;
    readonly impressionBase: typeof Impression.Type;
  },
  changes: Partial<typeof Impression.Type> = {},
) =>
  SaveImpression.make({
    articleId,
    mine: {
      rating: model.rating,
      tags: model.tags,
      note: model.noteDraft,
      ...changes,
    },
    base: model.impressionBase,
  });

const ArticleReflectView = Native.component({
  name: "ArticleReflectView",
  props: Schema.Struct({ articleId: Schema.String, canGoBack: Schema.Boolean }),
  model: Schema.Struct({
    loading: Schema.Boolean,
    loadProblem: Schema.NullOr(Schema.String),
    articleTitle: Schema.NullOr(Schema.String),
    finishedAt: Schema.NullOr(Schema.Finite),
    reflection: Schema.NullOr(ReflectionDoc),
    responseDraft: Schema.String,
    savingResponse: Schema.Boolean,
    responseSaved: Schema.Boolean,
    responseProblem: Schema.NullOr(Schema.String),
    rating: Schema.NullOr(Schema.Finite),
    tags: Schema.Array(Schema.String),
    noteDraft: Schema.String,
    impressionBase: Impression,
    savingImpression: Schema.Boolean,
    impressionSaved: Schema.Boolean,
    impressionProblem: Schema.NullOr(Schema.String),
    togglingFinish: Schema.Boolean,
    finishProblem: Schema.NullOr(Schema.String),
  }),
  message: Message,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      loading: true,
      loadProblem: null,
      articleTitle: null,
      finishedAt: null,
      reflection: null,
      responseDraft: "",
      savingResponse: false,
      responseSaved: false,
      responseProblem: null,
      rating: null,
      tags: [],
      noteDraft: "",
      impressionBase: { rating: null, tags: [], note: "" },
      savingImpression: false,
      impressionSaved: false,
      impressionProblem: null,
      togglingFinish: false,
      finishProblem: null,
    }).run(LoadReflection.make({ articleId: $.props.articleId })),
  update: {
    Back: ($) => $.run(Router.Back.make().pipe(Command.asNoop)),
    Load: ($) =>
      $.model.loading
        ? $
        : $.evolve({ loading: true, loadProblem: null }).run(
            LoadReflection.make({ articleId: $.props.articleId }),
          ),
    Loaded: ($, { articleTitle, finishedAt, reflection, rating, tags, note }) =>
      $.evolve({
        loading: false,
        loadProblem: null,
        articleTitle,
        finishedAt,
        reflection,
        responseDraft: reflection?.userResponse ?? "",
        rating,
        tags,
        noteDraft: note,
        impressionBase: { rating, tags, note },
      }),
    LoadFailed: ($, { message }) =>
      $.evolve({ loading: false, loadProblem: message }),
    ResponseChanged: ($, { text: value }) =>
      $.evolve({
        responseDraft: value,
        responseSaved: false,
        responseProblem: null,
      }),
    SaveResponse: ($) => {
      if ($.model.savingResponse || $.model.reflection === null) return $;
      return $.evolve({
        savingResponse: true,
        responseSaved: false,
        responseProblem: null,
      }).run(
        Keyboard.Dismiss.make().pipe(Command.asNoop),
        SaveReflectionResponse.make({
          articleId: $.props.articleId,
          reflectionId: $.model.reflection._id,
          userResponse: $.model.responseDraft,
          base: $.model.reflection.userResponse ?? "",
        }),
      );
    },
    ResponseSaved: ($, { userResponse }) =>
      $.evolve({
        reflection:
          $.model.reflection === null
            ? null
            : { ...$.model.reflection, userResponse },
        responseDraft: userResponse,
        savingResponse: false,
        responseSaved: true,
        responseProblem: null,
      }),
    ResponseFailed: ($, { message }) =>
      $.evolve({
        savingResponse: false,
        responseSaved: false,
        responseProblem: message,
      }),
    SetRating: ($, { value }) => {
      if ($.model.savingImpression) return $;
      const nextRating = $.model.rating === value ? null : value;
      return $.evolve({
        rating: nextRating,
        savingImpression: true,
        impressionSaved: false,
        impressionProblem: null,
      }).run(
        saveImpression($.props.articleId, $.model, { rating: nextRating }),
      );
    },
    ToggleTag: ($, { tag }) => {
      if ($.model.savingImpression) return $;
      const exists = $.model.tags.includes(tag);
      if (!exists && $.model.tags.length >= MAX_TAGS) return $;
      const nextTags = exists
        ? $.model.tags.filter((item) => item !== tag)
        : [...$.model.tags, tag];
      return $.evolve({
        tags: nextTags,
        savingImpression: true,
        impressionSaved: false,
        impressionProblem: null,
      }).run(saveImpression($.props.articleId, $.model, { tags: nextTags }));
    },
    NoteChanged: ($, { text: value }) =>
      $.evolve({
        noteDraft: value,
        impressionSaved: false,
        impressionProblem: null,
      }),
    SaveImpression: ($) => {
      if ($.model.savingImpression) return $;
      return $.evolve({
        savingImpression: true,
        impressionSaved: false,
        impressionProblem: null,
      }).run(
        Keyboard.Dismiss.make().pipe(Command.asNoop),
        saveImpression($.props.articleId, $.model),
      );
    },
    ImpressionSaved: ($, { impression }) =>
      $.evolve({
        rating: impression.rating,
        tags: impression.tags,
        noteDraft: impression.note,
        impressionBase: impression,
        savingImpression: false,
        impressionSaved: true,
        impressionProblem: null,
      }),
    ImpressionFailed: ($, { message }) =>
      $.evolve({
        savingImpression: false,
        impressionSaved: false,
        impressionProblem: message,
      }),
    ToggleFinished: ($) => {
      if ($.model.togglingFinish) return $;
      return $.evolve({ togglingFinish: true, finishProblem: null }).run(
        ToggleArticleFinished.make({
          articleId: $.props.articleId,
          finishedAt: $.model.finishedAt,
        }),
      );
    },
    FinishUpdated: ($, { finishedAt }) =>
      $.evolve({
        togglingFinish: false,
        finishProblem: null,
        finishedAt,
      }),
    FinishFailed: ($, { message }) =>
      $.evolve({ togglingFinish: false, finishProblem: message }),
  },
  view: (h, model) => {
    const allTags = [
      ...DEFAULT_TAGS,
      ...model.tags.filter((tag) => !DEFAULT_TAGS.includes(tag)),
    ];
    const ratingLabel =
      model.rating !== null ? RATINGS[model.rating - 1] : undefined;
    const finished = model.finishedAt !== null;
    const sectionHeadingStyle: Native.TextStyle = {
      fontFamily: serif,
      fontSize: 22,
      fontWeight: "600",
    };

    return screen(h).children(
      topBar(h, {
        title: "Reflect",
        ...(h.props.canGoBack ? { back: Message.Back() } : {}),
      }),
      screenScroll(h, { gap: 34 }).children(
        model.loading &&
          model.articleTitle === null &&
          loading(h, "Loading reflection…"),
        model.loadProblem !== null &&
          problem(h, model.loadProblem, { onPress: Message.Load() }),
        !model.loading &&
          model.loadProblem === null &&
          model.articleTitle === null &&
          emptyState(h, {
            symbol: "doc.text",
            title: "This article is no longer in your library.",
          }),
        model.articleTitle !== null &&
          h.view.style({ gap: 34, paddingVertical: 12 }).children(
            h.view
              .style({ gap: 10 })
              .children(
                text(h, model.articleTitle, type.footnote, theme.muted).prop(
                  "numberOfLines",
                  2,
                ),
                hairline(h),
              ),
            h.view.style({ gap: 18 }).children(
              title(h, "Before you go", sectionHeadingStyle),
              promptBlock(
                h,
                "Strongest point",
                model.reflection?.strongestPoint,
                "What was the strongest point?",
              ),
              promptBlock(
                h,
                "Weakest assumption",
                model.reflection?.weakestAssumption,
                "What does the argument take for granted?",
              ),
              promptBlock(
                h,
                "A credible counterview",
                model.reflection?.credibleCounterview,
                "What would a fair critic say?",
              ),
              promptBlock(
                h,
                "A question for you",
                model.reflection?.questionForYou,
                "What would you need to see to change your mind?",
              ),
              model.reflection !== null &&
                h.view.style({ gap: 8 }).children(
                  h.input
                    .prop("testID", "reflection-answer-input")
                    .prop("accessibilityLabel", "Your answer")
                    .prop("placeholder", "Write your answer")
                    .prop("placeholderTextColor", theme.muted)
                    .prop("value", model.responseDraft)
                    .prop("multiline", true)
                    .prop("editable", !model.savingResponse)
                    .style({
                      fontFamily: serif,
                      fontSize: 17,
                      lineHeight: 24,
                      minHeight: 64,
                      paddingVertical: 8,
                      color: theme.ink,
                      textAlignVertical: "top",
                    })
                    .on("input", ({ value }) =>
                      Message.ResponseChanged({ text: value }),
                    ),
                  hairline(h),
                  model.responseProblem !== null &&
                    problem(h, model.responseProblem, {
                      onPress: Message.SaveResponse(),
                    }),
                  h.view
                    .style({
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 12,
                    })
                    .children(
                      textButton(h, {
                        label: model.savingResponse ? "Saving…" : "Save answer",
                        onPress: Message.SaveResponse(),
                        disabled: model.savingResponse,
                      }).style({ minWidth: 110 }),
                      h.view
                        .style({ minWidth: 48 })
                        .children(
                          model.responseSaved &&
                            text(h, "Saved", type.footnote, theme.muted),
                        ),
                    ),
                ),
            ),
            h.view.style({ gap: 12 }).children(
              title(h, "Your impression", sectionHeadingStyle),
              h.view
                .style({
                  flexDirection: "row",
                  flexWrap: "wrap",
                  alignItems: "center",
                  gap: 0,
                })
                .children(
                  ...RATINGS.map((label, index) => {
                    const value = index + 1;
                    const filled =
                      model.rating !== null && value <= model.rating;
                    const selected = model.rating === value;
                    return Pressable(h, {
                      props: {
                        disabled: model.savingImpression,
                        pressedStyle: { opacity: 0.6 },
                      },
                      onPress: Message.SetRating({ value }),
                    })
                      .key(`star-${value}`)
                      .prop("accessible", true)
                      .prop("role", "button")
                      .prop(
                        "accessibilityLabel",
                        `${value} ${value === 1 ? "star" : "stars"}, ${label}`,
                      )
                      .prop("accessibilityState", { selected })
                      .style({
                        width: 44,
                        height: 44,
                        alignItems: "center",
                        justifyContent: "center",
                      })
                      .children(
                        symbol(h, filled ? "star.fill" : "star", {
                          size: 20,
                          color: filled ? theme.ink : theme.muted,
                        }),
                      );
                  }),
                  ratingLabel !== undefined &&
                    text(
                      h,
                      ratingLabel,
                      { ...type.subheadline, marginLeft: 8 },
                      theme.muted,
                    ),
                ),
              h.view
                .style({ flexDirection: "row", flexWrap: "wrap", gap: 8 })
                .children(
                  ...allTags.map((tag) => {
                    const selected = model.tags.includes(tag);
                    const disabled =
                      model.savingImpression ||
                      (!selected && model.tags.length >= MAX_TAGS);
                    return Pressable(h, {
                      props: {
                        disabled,
                        pressedStyle: { opacity: 0.7 },
                      },
                      onPress: Message.ToggleTag({ tag }),
                    })
                      .key(tag)
                      .prop("accessible", true)
                      .prop("role", "button")
                      .prop("accessibilityLabel", tag)
                      .prop("accessibilityState", { selected, disabled })
                      .style({ minHeight: 44, justifyContent: "center" })
                      .children(
                        h.view
                          .style({
                            minHeight: 36,
                            paddingHorizontal: 12,
                            borderRadius: 8,
                            justifyContent: "center",
                            backgroundColor: selected ? theme.ink : theme.chip,
                          })
                          .children(
                            text(
                              h,
                              tag,
                              type.footnote,
                              selected ? theme.page : theme.soft,
                            ),
                          ),
                      );
                  }),
                ),
              model.tags.length >= MAX_TAGS &&
                text(
                  h,
                  "That’s the most you can choose. Tap one to remove it.",
                  type.footnote,
                  theme.muted,
                ),
              text(
                h,
                "What stayed with you?",
                { ...type.headline, marginTop: 12 },
                theme.ink,
              ),
              h.input
                .prop("testID", "impression-note-input")
                .prop("accessibilityLabel", "What stayed with you?")
                .prop("placeholder", "In your own words")
                .prop("placeholderTextColor", theme.muted)
                .prop("value", model.noteDraft)
                .prop("multiline", true)
                .prop("editable", !model.savingImpression)
                .style({
                  fontFamily: serif,
                  fontSize: 17,
                  lineHeight: 24,
                  minHeight: 64,
                  paddingVertical: 8,
                  color: theme.ink,
                  textAlignVertical: "top",
                })
                .on("input", ({ value }) =>
                  Message.NoteChanged({ text: value }),
                ),
              hairline(h),
              model.impressionProblem !== null &&
                problem(h, model.impressionProblem, {
                  onPress: Message.SaveImpression(),
                }),
              h.view
                .style({
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 12,
                })
                .children(
                  textButton(h, {
                    label: model.savingImpression
                      ? "Saving…"
                      : "Save impression",
                    onPress: Message.SaveImpression(),
                    disabled: model.savingImpression,
                  }).style({ minWidth: 140 }),
                  h.view
                    .style({ minWidth: 48 })
                    .children(
                      model.impressionSaved &&
                        text(h, "Saved", type.footnote, theme.muted),
                    ),
                ),
            ),
            h.view.style({ gap: 10 }).children(
              model.finishProblem !== null &&
                problem(h, model.finishProblem, {
                  onPress: Message.ToggleFinished(),
                }),
              Pressable(h, {
                props: {
                  disabled: model.togglingFinish,
                  pressedStyle: { opacity: 0.7 },
                },
                onPress: Message.ToggleFinished(),
              })
                .prop("accessible", true)
                .prop("role", "button")
                .prop(
                  "accessibilityLabel",
                  finishLabel(model.togglingFinish, finished),
                )
                .style({
                  minHeight: 46,
                  paddingHorizontal: 20,
                  paddingVertical: 8,
                  borderRadius: 6,
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 8,
                  backgroundColor: model.togglingFinish
                    ? theme.chip
                    : theme.ink,
                })
                .children(
                  symbol(h, finished ? "arrow.uturn.backward" : "checkmark", {
                    size: 15,
                    color: model.togglingFinish ? theme.muted : theme.page,
                  }),
                  text(
                    h,
                    finishLabel(model.togglingFinish, finished),
                    type.button,
                    model.togglingFinish ? theme.muted : theme.page,
                  ),
                ),
            ),
          ),
      ),
    );
  },
});

export const ArticleReflectScreen = Component.provide(
  ArticleReflectView,
  Layer.mergeAll(
    LoadReflection.layer,
    SaveReflectionResponse.layer,
    SaveImpression.layer,
    ToggleArticleFinished.layer,
  ),
);
