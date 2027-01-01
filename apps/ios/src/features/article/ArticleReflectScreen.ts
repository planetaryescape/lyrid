import { Native } from "@effect/ui-native";
import { Keyboard, Pressable } from "@effect/ui-native/kit";
import { Effect, Layer, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { AccountApi } from "../../account/AccountApi";
import {
  alert,
  body,
  button,
  caption,
  colors,
  heading,
  inputStyle,
  page,
  scrollBody,
  section,
} from "../kit";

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
  ResponseSaved: {},
  ResponseFailed: { message: Schema.String },
  SetRating: { value: Schema.Finite },
  ToggleTag: { tag: Schema.String },
  NoteChanged: { text: Schema.String },
  SaveImpression: {},
  ImpressionSaved: {},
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
      reflectionId: Schema.String,
      userResponse: Schema.String,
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
        ({
          reflectionId,
          userResponse,
        }: {
          readonly reflectionId: string;
          readonly userResponse: string;
        }) =>
          api
            .mutation(
              "reflections:saveResponse",
              { reflectionId, userResponse },
              Schema.Unknown,
            )
            .pipe(
              Effect.match({
                onSuccess: () => Message.ResponseSaved(),
                onFailure: ({ message }) => Message.ResponseFailed({ message }),
              }),
            ),
    ),
  );
}

class SaveImpression extends Command.Service<SaveImpression>()(
  "ArticleReflect.saveImpression",
  {
    args: {
      articleId: Schema.String,
      rating: Schema.NullOr(Schema.Finite),
      tags: Schema.Array(Schema.String),
      note: Schema.String,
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
        ({
          articleId,
          rating,
          tags,
          note,
        }: {
          readonly articleId: string;
          readonly rating: number | null;
          readonly tags: ReadonlyArray<string>;
          readonly note: string;
        }) =>
          api
            .mutation(
              "impressions:save",
              {
                articleId,
                rating,
                tags: [...tags],
                note,
              },
              Schema.Unknown,
            )
            .pipe(
              Effect.match({
                onSuccess: () => Message.ImpressionSaved(),
                onFailure: ({ message }) =>
                  Message.ImpressionFailed({ message }),
              }),
            ),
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
        ({
          articleId,
          finishedAt,
        }: {
          readonly articleId: string;
          readonly finishedAt: number | null;
        }) =>
          finishedAt === null
            ? api
                .mutation("articles:archive", { articleId }, ArchiveResult)
                .pipe(
                  Effect.match({
                    onSuccess: (result) =>
                      Message.FinishUpdated({ finishedAt: result.finishedAt }),
                    onFailure: ({ message }) =>
                      Message.FinishFailed({ message }),
                  }),
                )
            : api
                .mutation(
                  "articles:restore",
                  { articleId, expectedFinishedAt: finishedAt },
                  Schema.Unknown,
                )
                .pipe(
                  Effect.match({
                    onSuccess: () =>
                      Message.FinishUpdated({ finishedAt: null }),
                    onFailure: ({ message }) =>
                      Message.FinishFailed({ message }),
                  }),
                ),
    ),
  );
}

function promptBlock<M>(
  h: Native.H<M>,
  label: string,
  text: string | undefined,
  fallback: string,
) {
  return h.view
    .style({ gap: 4 })
    .children(caption(h, label), body(h, text ?? fallback));
}

function finishLabel(toggling: boolean, finished: boolean): string {
  if (toggling) return "Updating...";
  return finished ? "Mark unread" : "Done";
}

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
      }),
    LoadFailed: ($, { message }) =>
      $.evolve({ loading: false, loadProblem: message }),
    ResponseChanged: ($, { text }) =>
      $.evolve({
        responseDraft: text,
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
          reflectionId: $.model.reflection._id,
          userResponse: $.model.responseDraft,
        }),
      );
    },
    ResponseSaved: ($) =>
      $.evolve({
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
        SaveImpression.make({
          articleId: $.props.articleId,
          rating: nextRating,
          tags: $.model.tags,
          note: $.model.noteDraft,
        }),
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
      }).run(
        SaveImpression.make({
          articleId: $.props.articleId,
          rating: $.model.rating,
          tags: nextTags,
          note: $.model.noteDraft,
        }),
      );
    },
    NoteChanged: ($, { text }) =>
      $.evolve({
        noteDraft: text,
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
        SaveImpression.make({
          articleId: $.props.articleId,
          rating: $.model.rating,
          tags: $.model.tags,
          note: $.model.noteDraft,
        }),
      );
    },
    ImpressionSaved: ($) =>
      $.evolve({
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
    return page(h).children(
      scrollBody(h).children(
        h.props.canGoBack && button(h, "Back", Message.Back()),
        heading(h, "Reflect"),
        model.articleTitle !== null && caption(h, model.articleTitle),
        model.loading && caption(h, "Loading reflection..."),
        model.loadProblem !== null &&
          h.view
            .style({ gap: 8 })
            .children(
              alert(h, model.loadProblem),
              button(h, "Try again", Message.Load()),
            ),
        !model.loading &&
          model.loadProblem === null &&
          model.articleTitle === null &&
          caption(h, "This article is no longer in your library."),
        !model.loading &&
          model.loadProblem === null &&
          model.articleTitle !== null &&
          h.view.style({ gap: 24 }).children(
            h.view.style({ gap: 14 }).children(
              section(h, "Before you go"),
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
              model.reflection === null &&
                caption(
                  h,
                  "Reflection prompts for this article will appear once it is annotated.",
                ),
              model.reflection !== null &&
                h.view.style({ gap: 10 }).children(
                  h.input
                    .prop("testID", "reflection-answer-input")
                    .prop("accessibilityLabel", "Your answer")
                    .prop("placeholder", "Write your answer")
                    .prop("placeholderTextColor", colors.soft)
                    .prop("value", model.responseDraft)
                    .prop("multiline", true)
                    .prop("editable", !model.savingResponse)
                    .style({
                      ...inputStyle,
                      minHeight: 96,
                      textAlignVertical: "top",
                    })
                    .on("input", ({ value }) =>
                      Message.ResponseChanged({ text: value }),
                    ),
                  model.responseProblem !== null &&
                    h.view
                      .style({ gap: 8 })
                      .children(
                        alert(h, model.responseProblem),
                        button(h, "Try again", Message.SaveResponse()),
                      ),
                  model.responseSaved && caption(h, "Answer saved."),
                  button(
                    h,
                    model.savingResponse ? "Saving..." : "Save answer",
                    Message.SaveResponse(),
                    { primary: true, disabled: model.savingResponse },
                  ),
                ),
            ),
            h.view
              .style({
                gap: 14,
                paddingTop: 18,
                borderTopWidth: 1,
                borderColor: colors.line,
              })
              .children(
                section(h, "Your impression"),
                h.view
                  .style({
                    flexDirection: "row",
                    flexWrap: "wrap",
                    alignItems: "center",
                    gap: 8,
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
                          pressedStyle: { opacity: 0.7 },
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
                          minWidth: 44,
                          minHeight: 44,
                          alignItems: "center",
                          justifyContent: "center",
                          borderRadius: 8,
                          borderWidth: 1,
                          borderColor: filled ? colors.ink : colors.line,
                          backgroundColor: filled ? colors.ink : colors.paper,
                        })
                        .children(
                          h.text
                            .style({
                              color: filled ? colors.paper : colors.ink,
                              fontSize: 18,
                              fontWeight: "600",
                            })
                            .children(`${value}`),
                        );
                    }),
                    ratingLabel !== undefined && caption(h, ratingLabel),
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
                        .style({
                          paddingHorizontal: 12,
                          paddingVertical: 10,
                          borderRadius: 8,
                          borderWidth: 1,
                          borderColor: selected ? colors.ink : colors.line,
                          backgroundColor: selected ? colors.ink : colors.paper,
                        })
                        .children(
                          h.text
                            .style({
                              color: selected ? colors.paper : colors.ink,
                              fontSize: 14,
                            })
                            .children(tag),
                        );
                    }),
                  ),
                model.tags.length >= MAX_TAGS &&
                  caption(
                    h,
                    "That is the most you can choose. Tap one to remove it.",
                  ),
                caption(h, "What stayed with you?"),
                h.input
                  .prop("testID", "impression-note-input")
                  .prop("accessibilityLabel", "What stayed with you?")
                  .prop("placeholder", "In your own words")
                  .prop("placeholderTextColor", colors.soft)
                  .prop("value", model.noteDraft)
                  .prop("multiline", true)
                  .prop("editable", !model.savingImpression)
                  .style({
                    ...inputStyle,
                    minHeight: 88,
                    textAlignVertical: "top",
                  })
                  .on("input", ({ value }) =>
                    Message.NoteChanged({ text: value }),
                  ),
                model.impressionProblem !== null &&
                  h.view
                    .style({ gap: 8 })
                    .children(
                      alert(h, model.impressionProblem),
                      button(h, "Try again", Message.SaveImpression()),
                    ),
                model.impressionSaved && caption(h, "Impression saved."),
                button(
                  h,
                  model.savingImpression ? "Saving..." : "Save impression",
                  Message.SaveImpression(),
                  { primary: true, disabled: model.savingImpression },
                ),
              ),
            h.view
              .style({
                gap: 10,
                paddingTop: 18,
                borderTopWidth: 1,
                borderColor: colors.line,
              })
              .children(
                model.finishProblem !== null &&
                  h.view
                    .style({ gap: 8 })
                    .children(
                      alert(h, model.finishProblem),
                      button(h, "Try again", Message.ToggleFinished()),
                    ),
                button(
                  h,
                  finishLabel(model.togglingFinish, model.finishedAt !== null),
                  Message.ToggleFinished(),
                  {
                    primary: model.finishedAt === null,
                    disabled: model.togglingFinish,
                  },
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
