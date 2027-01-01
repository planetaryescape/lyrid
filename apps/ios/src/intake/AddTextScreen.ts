import { Native } from "@effect/ui-native";
import { Button, SafeArea } from "@effect/ui-native/kit";
import { Redacted, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { StoryId } from "../story/SwiftPrimitives";
import {
  AddTextEvents,
  AddTextProblem,
  addTextProblemText,
  SaveGuestText,
  saveGuestTextResultFields,
} from "./AddTextCommand";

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

const INPUT_STYLE = {
  padding: 14,
  borderWidth: 1,
  borderColor: "#5e6659",
  borderRadius: 8,
  color: "#252b22",
  fontSize: 18,
};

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
    SafeArea(h)
      .style({ flex: 1, backgroundColor: "#f6f3ec" })
      .children(
        h.view
          .style({
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            paddingHorizontal: 20,
            paddingVertical: 12,
          })
          .children(
            Button(h, {
              props: {
                label: "Cancel",
                bezel: "plain",
                tint: "#252b22",
                disabled: model.saving,
              },
              onActivate: Message.Cancel(),
            }).prop("testID", "add-text-cancel"),
            Button(h, {
              props: {
                label: model.saving ? "Adding…" : "Add",
                bezel: "plain",
                tint: "#252b22",
                disabled:
                  model.saving || Redacted.value(model.text).trim() === "",
              },
              onActivate: Message.Add(),
            }).prop("testID", "add-text-save"),
          ),
        h.scroll
          .prop("automaticallyAdjustKeyboardInsets", true)
          .keyboardShouldPersistTaps("handled")
          .children(
            h.view.style({ padding: 24, gap: 18 }).children(
              h.text
                .prop("role", "heading")
                .style({ color: "#252b22", fontSize: 26, fontWeight: "600" })
                .children("Add an article"),
              model.problem !== null &&
                h.text
                  .prop("testID", "add-text-problem")
                  .prop("role", "alert")
                  .prop("accessibilityLiveRegion", "polite")
                  .style({ color: "#8c2d19", fontSize: 16, lineHeight: 22 })
                  .children(addTextProblemText[model.problem]),
              model.confirmingDiscard &&
                h.view.style({ gap: 8 }).children(
                  h.text
                    .prop("role", "alert")
                    .style({ color: "#252b22", fontSize: 18 })
                    .children("Discard this article?"),
                  Button(h, {
                    props: {
                      label: "Discard",
                      bezel: "plain",
                      tint: "#8c2d19",
                    },
                    onActivate: Message.Discard(),
                  }).prop("testID", "add-text-discard"),
                  Button(h, {
                    props: {
                      label: "Keep writing",
                      bezel: "plain",
                      tint: "#252b22",
                    },
                    onActivate: Message.KeepWriting(),
                  }).prop("testID", "add-text-keep-writing"),
                ),
              h.input
                .prop("testID", "add-text-title")
                .prop("accessibilityLabel", "Title")
                .prop("placeholder", "Title (optional)")
                .prop("placeholderTextColor", "#5e6659")
                .prop("value", Redacted.value(model.title))
                .prop("editable", !model.saving)
                .style(INPUT_STYLE)
                .on("input", ({ value }) =>
                  Message.TitleChanged({ title: Redacted.make(value) }),
                ),
              h.input
                .prop("testID", "add-text-body")
                .prop("accessibilityLabel", "Article text")
                .prop("placeholder", "Paste or type the article")
                .prop("placeholderTextColor", "#5e6659")
                .prop("value", Redacted.value(model.text))
                .prop("multiline", true)
                .prop("submitBehavior", "newline")
                .prop("editable", !model.saving)
                .style({
                  ...INPUT_STYLE,
                  minHeight: 240,
                  textAlignVertical: "top",
                })
                .on("input", ({ value }) =>
                  Message.TextChanged({ text: Redacted.make(value) }),
                ),
            ),
          ),
      ),
});
