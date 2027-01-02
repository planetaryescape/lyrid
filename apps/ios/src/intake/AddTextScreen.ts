import { Native } from "@effect/ui-native";
import { Redacted, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { sheetBar } from "../features/library/libraryPieces";
import { StoryId } from "../story/SwiftPrimitives";
import {
  AddTextEvents,
  AddTextProblem,
  addTextProblemText,
  SaveGuestText,
  saveGuestTextResultFields,
} from "./AddTextCommand";
import {
  field,
  loading,
  problem,
  quietButton,
  screen,
  screenScroll,
  text,
  textButton,
} from "../ui/pieces";

const Message = UiSchema.TaggedEnum({
  TitleChanged: { title: Schema.Redacted(Schema.String) },
  TextChanged: { text: Schema.Redacted(Schema.String) },
  Add: {},
  Cancel: {},
  Discard: {},
  KeepWriting: {},
  ...saveGuestTextResultFields,
});

const Model = Schema.Struct({
  title: Schema.Redacted(Schema.String),
  text: Schema.Redacted(Schema.String),
  storyId: Schema.NullOr(Schema.Redacted(StoryId)),
  saving: Schema.Boolean,
  problem: Schema.NullOr(AddTextProblem),
  confirmingDiscard: Schema.Boolean,
});

const edited = { storyId: null, problem: null, confirmingDiscard: false };

export const AddTextScreen = Native.component({
  name: "AddTextScreen",
  model: Model,
  message: Message,
  events: AddTextEvents,
  restore: false,
}).make({
  init: () => ({
    title: Redacted.make(""),
    text: Redacted.make(""),
    storyId: null,
    saving: false,
    problem: null,
    confirmingDiscard: false,
  }),
  update: {
    TitleChanged: ($, { title }) =>
      $.model.saving ? $ : $.evolve({ title, ...edited }),
    TextChanged: ($, { text }) =>
      $.model.saving ? $ : $.evolve({ text, ...edited }),
    Add: ($) => {
      if ($.model.saving) return $;
      return $.evolve({
        saving: true,
        problem: null,
        confirmingDiscard: false,
      }).run(
        SaveGuestText.make({
          storyId: $.model.storyId,
          draft: Redacted.make({
            title: Redacted.value($.model.title),
            text: Redacted.value($.model.text),
          }),
        }),
      );
    },
    Cancel: ($) => {
      if ($.model.saving) return $;
      const started = [$.model.title, $.model.text].some(
        (value) => Redacted.value(value).trim().length > 0,
      );
      return started
        ? $.evolve({ confirmingDiscard: true })
        : $.emit(AddTextEvents.Closed());
    },
    Discard: ($) => $.emit(AddTextEvents.Closed()),
    KeepWriting: ($) => $.evolve({ confirmingDiscard: false }),
    Saved: ($) => $.emit(AddTextEvents.Closed()),
    NotSaved: ($, { storyId, problem }) =>
      $.evolve({ saving: false, storyId, problem }),
  },
  view: (h, model) =>
    screen(h).children(
      sheetBar(h, {
        title: "Add an article",
        cancel: {
          id: "add-text-cancel",
          label: "Cancel",
          disabled: model.saving,
          onPress: Message.Cancel(),
        },
        confirm: {
          id: "add-text-save",
          label: "Save",
          disabled: model.saving || Redacted.value(model.text).trim() === "",
          onPress: Message.Add(),
        },
      }),
      screenScroll(h, { gap: 16 }).children(
        model.saving && loading(h, "Saving…"),
        model.problem !== null &&
          h.view
            .prop("testID", "add-text-problem")
            .children(problem(h, addTextProblemText[model.problem])),
        model.confirmingDiscard &&
          h.view.style({ gap: 8 }).children(
            text(h, "Discard this article?").prop("role", "alert"),
            quietButton(h, {
              label: "Discard",
              onPress: Message.Discard(),
              danger: true,
            }),
            textButton(h, {
              label: "Keep writing",
              onPress: Message.KeepWriting(),
            }),
          ),
        field(h, {
          id: "add-text-title",
          label: "Title",
          value: Redacted.value(model.title),
          placeholder: "Title (optional)",
          onInput: (value) =>
            Message.TitleChanged({ title: Redacted.make(value) }),
        }),
        field(h, {
          id: "add-text-body",
          label: "Article text",
          value: Redacted.value(model.text),
          placeholder: "Paste or type the article",
          multiline: true,
          onInput: (value) =>
            Message.TextChanged({ text: Redacted.make(value) }),
        }),
      ),
    ),
});
