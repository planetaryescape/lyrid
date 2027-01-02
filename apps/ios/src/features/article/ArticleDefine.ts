import { Native } from "@effect/ui-native";
import { Pressable } from "@effect/ui-native/kit";
import { Effect, Layer, Option, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { AccountApi } from "../../account/AccountApi";
import { AccountSessionHost } from "../../app/AccountSessionHost";
import {
  DictionarySense,
  EnglishDictionary,
  lookupEnglishWord,
  NativeEnglishDictionaryLive,
} from "../../dictionary/EnglishDictionary";
import {
  field,
  hairline,
  loading,
  problem,
  quietButton,
  text,
  textButton,
  title,
} from "../../ui/pieces";
import { theme } from "../../ui/theme";
import { serif, type } from "../../ui/type";
import { clipText, postSiteEndpoint } from "../ask/AskTransport";
import {
  definitionContext,
  definitionSense,
  passageWords,
} from "./ArticleDefinition";
import { uuid } from "./ArticleSource";

const Context = Schema.Struct({
  word: Schema.String,
  sentence: Schema.String,
  offset: Schema.Finite,
  occurrence: Schema.Finite,
  excerpt: Schema.String,
  contextOccurrence: Schema.Finite,
});
type Context = typeof Context.Type;

const DefineMessage = UiSchema.TaggedEnum({
  Chosen: { word: Schema.String, offset: Schema.Finite },
  Typed: { words: Schema.String },
  Submitted: {},
  Found: { senses: Schema.Array(DictionarySense), source: Schema.String },
  LookupFailed: {},
  LookupMissing: {},
  Answered: {
    answer: Schema.NullOr(Schema.String),
    problem: Schema.NullOr(Schema.String),
  },
  Retry: {},
  Recorded: { ok: Schema.Boolean, round: Schema.Finite },
  RecordAgain: {},
  Keep: {},
  Kept: { ok: Schema.Boolean, round: Schema.Finite },
  Others: {},
  Another: {},
  Follow: {},
});

export const DefineEvents = UiSchema.TaggedEnum({
  Followed: {},
});

class LookUp extends Command.Service<LookUp>()("ArticleDefine.lookUp", {
  args: {
    word: Schema.String,
    sentence: Schema.String,
    offset: Schema.Finite,
  },
  success: Schema.Union([
    DefineMessage.cases.Found,
    DefineMessage.cases.LookupFailed,
    DefineMessage.cases.LookupMissing,
  ]),
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AccountApi;
      const dictionary = yield* EnglishDictionary;
      return ({ word, sentence, offset }) =>
        lookupEnglishWord(api, dictionary, { word, sentence, offset }).pipe(
          Effect.map((result) => {
            switch (result._tag) {
              case "Found":
                return DefineMessage.Found({
                  senses: [...result.senses],
                  source: result.source,
                });
              case "Missing":
                return DefineMessage.LookupMissing();
              case "Unavailable":
                return DefineMessage.LookupFailed();
            }
          }),
        );
    }),
  );
}

class DefineInContext extends Command.Service<DefineInContext>()(
  "ArticleDefine.answer",
  {
    args: {
      articleId: Schema.String,
      title: Schema.String,
      unitIndex: Schema.NullOr(Schema.Finite),
      paragraphIndex: Schema.Finite,
      context: Context,
    },
    success: DefineMessage.cases.Answered,
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const host = yield* AccountSessionHost;
      return ({ articleId, title, unitIndex, paragraphIndex, context }) =>
        Effect.gen(function* () {
          const binding = yield* host.currentBinding;
          if (Option.isNone(binding)) {
            return DefineMessage.Answered({ answer: null, problem: null });
          }
          return yield* postSiteEndpoint("/api/companion", {
            mode: "define",
            articleId,
            ...(unitIndex === null ? {} : { unitIndex }),
            title: clipText(title, 500),
            selection: context.word,
            sentence: context.sentence,
            occurrence: context.occurrence,
            paragraphIndex,
            paragraphIndices: [paragraphIndex],
            paragraphs: [context.excerpt],
            contextOccurrence: context.contextOccurrence,
            history: [],
            web: false,
          }).pipe(
            Effect.provideService(AccountSessionHost, host),
            Effect.map((reply) =>
              DefineMessage.Answered({ answer: reply.text, problem: null }),
            ),
            Effect.catch(({ message }) =>
              Effect.succeed(
                DefineMessage.Answered({ answer: null, problem: message }),
              ),
            ),
          );
        });
    }),
  );
}

class RecordDefinition extends Command.Service<RecordDefinition>()(
  "ArticleDefine.record",
  {
    args: {
      articleId: Schema.String,
      unitIndex: Schema.NullOr(Schema.Finite),
      paragraphIndex: Schema.Finite,
      occurrence: Schema.Finite,
      word: Schema.String,
      sentence: Schema.String,
      sense: Schema.String,
      round: Schema.Finite,
    },
    success: DefineMessage.cases.Recorded,
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ unitIndex, round, ...args }) =>
          api
            .mutation(
              "lookups:record",
              { ...args, ...(unitIndex === null ? {} : { unitIndex }) },
              Schema.Unknown,
            )
            .pipe(
              Effect.match({
                onSuccess: () => DefineMessage.Recorded({ ok: true, round }),
                onFailure: () => DefineMessage.Recorded({ ok: false, round }),
              }),
            ),
    ),
  );
}

class KeepDefinition extends Command.Service<KeepDefinition>()(
  "ArticleDefine.keep",
  {
    args: {
      articleId: Schema.String,
      unitIndex: Schema.NullOr(Schema.Finite),
      paragraphIndex: Schema.Finite,
      selection: Schema.String,
      content: Schema.String,
      round: Schema.Finite,
    },
    success: DefineMessage.cases.Kept,
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ unitIndex, content, round, ...args }) =>
          api
            .mutation(
              "companionThreads:keep",
              {
                ...args,
                ...(unitIndex === null ? {} : { unitIndex }),
                answerId: uuid(),
                mode: "define",
                turns: [{ role: "assistant", content }],
              },
              Schema.Unknown,
            )
            .pipe(
              Effect.match({
                onSuccess: () => DefineMessage.Kept({ ok: true, round }),
                onFailure: () => DefineMessage.Kept({ ok: false, round }),
              }),
            ),
    ),
  );
}

const Model = Schema.Struct({
  context: Schema.NullOr(Context),
  typed: Schema.String,
  senses: Schema.NullOr(Schema.Array(DictionarySense)),
  source: Schema.String,
  unavailable: Schema.Boolean,
  answer: Schema.NullOr(Schema.String),
  working: Schema.Boolean,
  problem: Schema.NullOr(Schema.String),
  recorded: Schema.Boolean,
  unsaved: Schema.Boolean,
  kept: Schema.Boolean,
  others: Schema.Boolean,
  round: Schema.Finite,
});

const blank = {
  context: null,
  typed: "",
  senses: null,
  source: "",
  unavailable: false,
  answer: null,
  working: false,
  problem: null,
  recorded: false,
  unsaved: false,
  kept: false,
  others: false,
};

const Props = Schema.Struct({
  articleId: Schema.String,
  title: Schema.String,
  unitIndex: Schema.NullOr(Schema.Finite),
  paragraphIndex: Schema.Finite,
  paragraph: Schema.String,
});

const record = (
  props: typeof Props.Type,
  context: Context,
  answer: string,
  round: number,
) =>
  RecordDefinition.make({
    round,
    articleId: props.articleId,
    unitIndex: props.unitIndex,
    paragraphIndex: props.paragraphIndex,
    occurrence: context.occurrence,
    word: context.word,
    sentence: context.sentence,
    sense: definitionSense(answer),
  });

const answerFor = (props: typeof Props.Type, context: Context) =>
  DefineInContext.make({
    articleId: props.articleId,
    title: props.title,
    unitIndex: props.unitIndex,
    paragraphIndex: props.paragraphIndex,
    context,
  });

const View = Native.component({
  name: "ArticleDefine",
  model: Model,
  message: DefineMessage,
  props: Props,
  events: DefineEvents,
  restore: false,
}).make({
  init: ($) => $.set({ ...blank, round: 0 }),
  update: {
    Chosen: ($, { word, offset }) => {
      const context = definitionContext($.props.paragraph, word, offset);
      if (context === null)
        return $.evolve({
          problem: "Select a word or phrase up to 200 characters long.",
        });
      return $.evolve({
        ...blank,
        context,
        working: true,
        round: $.model.round + 1,
      })
        .run(
          LookUp.make({
            word: context.word,
            sentence: context.sentence,
            offset: context.offset,
          }),
        )
        .run(answerFor($.props, context));
    },
    Typed: ($, { words }) => $.evolve({ typed: words, problem: null }),
    Submitted: ($) => {
      const term = $.model.typed.trim();
      if (term === "") return $;
      const context = definitionContext($.props.paragraph, term);
      if (context === null)
        return $.evolve({
          problem: `“${term}” wasn’t found in this passage.`,
        });
      return $.evolve({
        ...blank,
        context,
        working: true,
        round: $.model.round + 1,
      })
        .run(
          LookUp.make({
            word: context.word,
            sentence: context.sentence,
            offset: context.offset,
          }),
        )
        .run(answerFor($.props, context));
    },
    Found: ($, { senses, source }) =>
      $.evolve({
        senses,
        source,
        ...(senses.length > 0 &&
        $.model.answer === null &&
        $.model.problem !== null
          ? { problem: null }
          : {}),
      }),
    LookupFailed: ($) => $.evolve({ senses: [], unavailable: true }),
    LookupMissing: ($) => $.evolve({ senses: [], unavailable: false }),
    Answered: ($, { answer, problem }) => {
      const { context } = $.model;
      const locallyAnswered =
        answer === null && $.model.senses !== null && $.model.senses.length > 0;
      const next = $.evolve({
        answer,
        problem: locallyAnswered ? null : problem,
        working: false,
      });
      return answer === null || context === null || !definitionSense(answer)
        ? next
        : next.run(record($.props, context, answer, $.model.round));
    },
    Retry: ($) => {
      const { context } = $.model;
      return context === null
        ? $
        : $.evolve({ working: true, problem: null }).run(
            answerFor($.props, context),
          );
    },
    Recorded: ($, { ok, round }) =>
      round === $.model.round ? $.evolve({ recorded: ok, unsaved: !ok }) : $,
    RecordAgain: ($) => {
      const { context, answer } = $.model;
      return context === null || answer === null
        ? $
        : $.evolve({ unsaved: false }).run(
            record($.props, context, answer, $.model.round),
          );
    },
    Keep: ($) => {
      const { context, answer, senses } = $.model;
      const content = answer ?? senses?.[0]?.definition;
      if (context === null || content === undefined || $.model.kept) return $;
      return $.evolve({ kept: true }).run(
        KeepDefinition.make({
          articleId: $.props.articleId,
          unitIndex: $.props.unitIndex,
          paragraphIndex: $.props.paragraphIndex,
          selection: context.word,
          content,
          round: $.model.round,
        }),
      );
    },
    Kept: ($, { ok, round }) =>
      ok || round !== $.model.round
        ? $
        : $.evolve({ kept: false, problem: "Couldn’t keep it. Try again." }),
    Others: ($) => $.evolve({ others: !$.model.others }),
    Another: ($) => $.evolve({ ...blank, round: $.model.round + 1 }),
    Follow: ($) => $.emit(DefineEvents.Followed()),
  },
  view: (h, model) => {
    const reading = { fontFamily: serif, fontSize: 20, lineHeight: 27 };
    const { context, senses } = model;

    if (context === null)
      return h.view.style({ gap: 18, paddingHorizontal: 8 }).children(
        text(h, "Which word?", {
          fontFamily: serif,
          fontSize: 28,
          fontWeight: "300",
        }),
        text(
          h,
          "Tap a word, or type a phrase from this passage.",
          type.subheadline,
          theme.pencil,
        ),
        h.view
          .prop("testID", "definition-passage")
          .style({ flexDirection: "row", flexWrap: "wrap", columnGap: 5 })
          .children(
            ...passageWords(h.props.paragraph).map(({ word, offset }, at) =>
              Pressable(h, {
                props: { pressedStyle: { opacity: 0.55 } },
                onPress: DefineMessage.Chosen({ word, offset }),
              })
                .key(`word-${at}`)
                .prop("testID", `definition-word-${at}`)
                .prop("accessible", true)
                .prop("role", "button")
                .prop("accessibilityLabel", word)
                .children(text(h, word, reading)),
            ),
          ),
        field(h, {
          id: "definition-typed",
          label: "Or type a word from this passage",
          value: model.typed,
          onInput: (words) => DefineMessage.Typed({ words }),
        }),
        quietButton(h, {
          label: "Define",
          disabled: model.typed.trim() === "",
          onPress: DefineMessage.Submitted(),
        }),
        model.problem !== null &&
          text(h, model.problem, type.subheadline, theme.pencil),
      );

    const shownSenses = () => {
      if (senses === null) return [];
      return model.answer === null || senses.length > 1
        ? senses.slice(0, 1)
        : [];
    };
    const shown = shownSenses();
    const rest = senses?.slice(shown.length) ?? [];
    const meaning = (sense: DictionarySense, at: number) =>
      h.view
        .key(`sense-${at}`)
        .style({ gap: 6 })
        .children(
          text(
            h,
            sense.heading,
            { ...type.subheadline, fontStyle: "italic" },
            theme.pencil,
          ),
          text(h, sense.definition, reading).prop("selectable", true),
        );
    const canKeep = model.answer !== null || shown.length > 0;

    return h.view.style({ gap: 18, paddingHorizontal: 8 }).children(
      h.view.style({ gap: 9 }).children(
        title(h, context.word, {
          fontFamily: serif,
          fontSize: context.word.length > 20 ? 20 : 31,
          fontWeight: "700",
        }),
        text(h, context.sentence, reading, theme.pencil).prop(
          "testID",
          "definition-sentence",
        ),
      ),
      hairline(h),
      model.answer !== null &&
        h.view.style({ gap: 8 }).children(
          text(h, definitionSense(model.answer) || model.answer, reading)
            .prop("testID", "definition-reply")
            .prop("selectable", true),
          text(h, "In this sentence", type.subheadline, theme.pencil),
        ),
      model.working && loading(h, "Reading the sentence…"),
      ...shown.map(meaning),
      senses === null && !model.working && loading(h, "Looking up the word…"),
      senses !== null &&
        senses.length === 0 &&
        model.answer === null &&
        !model.working &&
        text(
          h,
          model.unavailable
            ? "The English dictionary couldn’t open."
            : "No English entry for this selection.",
          type.body,
          theme.pencil,
        ),
      canKeep &&
        h.view.style({ flexDirection: "row", gap: 24 }).children(
          textButton(h, {
            label: "Ask a follow-up",
            onPress: DefineMessage.Follow(),
          }),
          textButton(h, {
            label: model.kept ? "Kept" : "Keep in the margin",
            disabled: model.kept,
            onPress: DefineMessage.Keep(),
          }),
        ),
      model.unsaved &&
        text(
          h,
          "This definition isn’t in your dictionary yet.",
          type.subheadline,
          theme.pencil,
        ),
      model.unsaved &&
        quietButton(h, {
          label: "Save it again",
          onPress: DefineMessage.RecordAgain(),
        }),
      model.problem !== null && problem(h, model.problem),
      model.problem !== null &&
        model.answer === null &&
        quietButton(h, { label: "Try again", onPress: DefineMessage.Retry() }),
      rest.length > 0 &&
        textButton(h, {
          label: `${shown.length === 0 ? "Dictionary meanings" : "Other meanings"} (${rest.length})`,
          onPress: DefineMessage.Others(),
        }),
      ...(model.others ? rest.map(meaning) : []),
      model.source !== "" && text(h, model.source, type.caption, theme.pencil),
      quietButton(h, {
        label: "Another word",
        onPress: DefineMessage.Another(),
      }),
    );
  },
});

export const ArticleDefine = Component.provide(
  View,
  Layer.mergeAll(
    LookUp.layer.pipe(Layer.provide(NativeEnglishDictionaryLive)),
    DefineInContext.layer,
    RecordDefinition.layer,
    KeepDefinition.layer,
  ),
);
