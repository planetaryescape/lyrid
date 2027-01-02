import { Native } from "@effect/ui-native";
import { Effect, Layer, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { AccountApi } from "../account/AccountApi";
import {
  field,
  filledButton,
  hairline,
  loading,
  problem,
  sheet,
  text,
  textButton,
  title,
} from "../ui/pieces";
import { theme } from "../ui/theme";
import { serif, type } from "../ui/type";
import { extractEnglishHeadword } from "../features/room/roomHelpers";
import {
  DictionarySense,
  EnglishDictionary,
  lookupEnglishWord,
  NativeEnglishDictionaryLive,
} from "./EnglishDictionary";

const Model = Schema.Struct({
  draft: Schema.String,
  word: Schema.String,
  loading: Schema.Boolean,
  senses: Schema.NullOr(Schema.Array(DictionarySense)),
  source: Schema.String,
  local: Schema.Boolean,
  unavailable: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
});

const Message = UiSchema.TaggedEnum({
  DraftChanged: { text: Schema.String },
  Submit: {},
  Found: {
    senses: Schema.Array(DictionarySense),
    source: Schema.String,
    local: Schema.Boolean,
  },
  Missing: {},
  Unavailable: {},
  Close: {},
  Save: { word: Schema.String, sense: Schema.String },
});

export const DictionaryLookupEvents = UiSchema.TaggedEnum({
  Closed: {},
  AddWord: { word: Schema.String, sense: Schema.String },
});

class LookupWord extends Command.Service<LookupWord>()(
  "Dictionary.lookupWord",
  {
    args: { word: Schema.String },
    success: Schema.Union([
      Message.cases.Found,
      Message.cases.Missing,
      Message.cases.Unavailable,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AccountApi;
      const dictionary = yield* EnglishDictionary;
      return ({ word }) =>
        lookupEnglishWord(api, dictionary, {
          word,
          sentence: word,
          offset: 0,
        }).pipe(
          Effect.map((result) => {
            switch (result._tag) {
              case "Found":
                return Message.Found({
                  senses: [...result.senses],
                  source: result.source,
                  local: result.local,
                });
              case "Missing":
                return Message.Missing();
              case "Unavailable":
                return Message.Unavailable();
            }
          }),
        );
    }),
  );
}

const View = Native.component({
  name: "DictionaryLookupSheet",
  model: Model,
  message: Message,
  props: Schema.Struct({
    canSave: Schema.Boolean,
    initialWord: Schema.optionalKey(Schema.String),
  }),
  events: DictionaryLookupEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      draft: $.props.initialWord ?? "",
      word: "",
      loading: false,
      senses: null,
      source: "",
      local: false,
      unavailable: false,
      error: null,
    }),
  update: {
    DraftChanged: ($, { text }) => $.evolve({ draft: text, error: null }),
    Submit: ($) => {
      if ($.model.loading) return $;
      const headword = extractEnglishHeadword($.model.draft);
      if (headword === null) {
        return $.evolve({
          senses: null,
          unavailable: false,
          error:
            "Choose one English word. The dictionary cannot look up a phrase.",
        });
      }
      return $.evolve({
        loading: true,
        word: headword,
        senses: null,
        source: "",
        local: false,
        unavailable: false,
        error: null,
      }).run(LookupWord.make({ word: headword }));
    },
    Found: ($, { senses, source, local }) =>
      $.evolve({
        loading: false,
        senses,
        source,
        local,
        unavailable: false,
        error: null,
      }),
    Missing: ($) =>
      $.evolve({
        loading: false,
        senses: [],
        source: "",
        local: false,
        unavailable: false,
        error: null,
      }),
    Unavailable: ($) =>
      $.evolve({
        loading: false,
        senses: [],
        source: "",
        local: false,
        unavailable: true,
        error: null,
      }),
    Close: ($) => $.emit(DictionaryLookupEvents.Closed()),
    Save: ($, { word, sense }) =>
      $.emit(DictionaryLookupEvents.AddWord({ word, sense })),
  },
  view: (h, model) => {
    const sourceLabel = (() => {
      if (model.source === "") return "";
      if (model.local) return model.source;
      return `From Free Dictionary API · ${model.source}`;
    })();
    return sheet(h, {
      title: "Look up a word",
      onClose: Message.Close(),
      children: [
        field(h, {
          id: "dictionary-lookup-input",
          label: "English word",
          value: model.draft,
          placeholder: "Enter one English word",
          onInput: (text) => Message.DraftChanged({ text }),
        }),
        filledButton(h, {
          label: model.loading ? "Looking up…" : "Look up",
          onPress: Message.Submit(),
          disabled: model.loading || model.draft.trim().length === 0,
        }),
        model.loading && loading(h, "Checking English dictionary…"),
        model.error !== null &&
          problem(h, model.error, { onPress: Message.Submit() }),
        model.senses !== null &&
          h.view.style({ gap: 14 }).children(
            hairline(h),
            title(h, model.word, type.title2),
            model.senses.length === 0 &&
              text(
                h,
                model.unavailable
                  ? "The English dictionary couldn’t open."
                  : `No English dictionary entry found for “${model.word}”.`,
                type.body,
                theme.muted,
              ),
            ...model.senses.map((sense, at) =>
              h.view
                .key(`definition-${at}`)
                .style({
                  gap: 6,
                  paddingBottom: 10,
                  borderBottomWidth: 1,
                  borderBottomColor: theme.separator,
                })
                .children(
                  text(
                    h,
                    sense.heading,
                    { ...type.subheadline, fontStyle: "italic" },
                    theme.pencil,
                  ),
                  text(
                    h,
                    sense.definition,
                    {
                      fontFamily: serif,
                      fontSize: 17,
                      lineHeight: 24,
                    },
                    theme.ink,
                  ),
                  h.props.canSave &&
                    textButton(h, {
                      label: "Save to dictionary",
                      onPress: Message.Save({
                        word: model.word,
                        sense: sense.definition,
                      }),
                    }),
                ),
            ),
            sourceLabel !== "" &&
              text(h, sourceLabel, type.footnote, theme.muted),
          ),
      ],
    });
  },
});

export const DictionaryLookupSheet = Component.provide(
  View,
  LookupWord.layer.pipe(Layer.provide(NativeEnglishDictionaryLive)),
);
