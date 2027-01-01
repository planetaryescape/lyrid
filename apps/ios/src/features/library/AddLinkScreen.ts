import { Native } from "@effect/ui-native";
import { Layer, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { AppRoute } from "../../app/Routes";
import {
  alert,
  button,
  caption,
  heading,
  inputStyle,
  page,
  scrollBody,
  section,
} from "../kit";
import { addFields, SaveLink, SaveText } from "./AddCommands";

const Message = UiSchema.TaggedEnum({
  Back: {},
  UrlChanged: { url: Schema.String },
  TitleChanged: { title: Schema.String },
  TextChanged: { text: Schema.String },
  SubmitLink: {},
  SubmitText: {},
  Open: { articleId: Schema.String },
  ...addFields,
});

const AddView = Native.component({
  name: "AddLinkScreen",
  props: Schema.Struct({ canGoBack: Schema.Boolean }),
  model: Schema.Struct({
    url: Schema.String,
    title: Schema.String,
    text: Schema.String,
    linkedId: Schema.NullOr(Schema.String),
    savedId: Schema.NullOr(Schema.String),
    addedId: Schema.NullOr(Schema.String),
    saving: Schema.Boolean,
    problem: Schema.NullOr(Schema.String),
  }),
  message: Message,
  restore: false,
}).make({
  init: () => ({
    url: "",
    title: "",
    text: "",
    linkedId: null,
    savedId: null,
    addedId: null,
    saving: false,
    problem: null,
  }),
  update: {
    Back: ($) => $.run(Router.Back.make().pipe(Command.asNoop)),
    UrlChanged: ($, { url }) => ($.model.saving ? $ : $.evolve({ url })),
    TitleChanged: ($, { title }) =>
      $.model.saving ? $ : $.evolve({ title, savedId: null }),
    TextChanged: ($, { text }) =>
      $.model.saving ? $ : $.evolve({ text, savedId: null }),
    SubmitLink: ($) => {
      const url = $.model.url.trim();
      if ($.model.saving || url === "") return $;
      if (!/^https?:\/\/\S+$/iu.test(url)) {
        return $.evolve({
          problem: "Enter a full web address, starting with https://",
        });
      }
      return $.evolve({
        saving: true,
        problem: null,
        addedId: null,
        linkedId: null,
        savedId: null,
      }).run(SaveLink.make({ url }));
    },
    SubmitText: ($) => {
      const { saving, title, text, linkedId, savedId } = $.model;
      if (saving || text.trim() === "") return $;
      return $.evolve({ saving: true, problem: null, addedId: null }).run(
        SaveText.make({ title: title.trim(), text, linkedId, savedId }),
      );
    },
    Added: ($, { articleId }) =>
      $.evolve({
        url: "",
        title: "",
        text: "",
        linkedId: null,
        savedId: null,
        addedId: articleId,
        saving: false,
      }),
    NeedsText: ($, { articleId }) =>
      $.evolve({ linkedId: articleId, saving: false }),
    NotAdded: ($, { message, articleId }) =>
      $.evolve({ saving: false, problem: message, savedId: articleId }),
    Open: ($, { articleId }) =>
      $.run(
        Router.push(AppRoute, AppRoute.Article({ params: { articleId } })).pipe(
          Command.asNoop,
        ),
      ),
  },
  view: (h, model) =>
    page(h).children(
      scrollBody(h).children(
        h.props.canGoBack && button(h, "Back", Message.Back()),
        heading(h, "Add to your library"),
        model.problem !== null && alert(h, model.problem),
        model.saving && caption(h, "Saving…"),
        model.addedId !== null && caption(h, "Saved to your library."),
        model.addedId !== null &&
          button(h, "Open it", Message.Open({ articleId: model.addedId }), {
            primary: true,
          }),
        section(h, "A link"),
        h.input
          .prop("accessibilityLabel", "Link")
          .prop("placeholder", "https://")
          .prop("placeholderTextColor", "#5e6659")
          .prop("value", model.url)
          .prop("keyboardType", "url")
          .prop("autoCapitalize", "none")
          .prop("autoCorrect", false)
          .prop("editable", !model.saving)
          .style(inputStyle)
          .on("input", ({ value }) => Message.UrlChanged({ url: value }))
          .on("submit", () => Message.SubmitLink()),
        button(h, "Save link", Message.SubmitLink(), {
          primary: true,
          disabled: model.saving || model.url.trim() === "",
        }),
        section(
          h,
          model.linkedId === null ? "Or paste text" : "Paste its text",
        ),
        model.linkedId !== null &&
          caption(
            h,
            "The link is in your library, but its text could not be read. Paste the article text below.",
          ),
        h.input
          .prop("accessibilityLabel", "Title")
          .prop("placeholder", "Title (optional)")
          .prop("placeholderTextColor", "#5e6659")
          .prop("value", model.title)
          .prop("editable", !model.saving)
          .style(inputStyle)
          .on("input", ({ value }) => Message.TitleChanged({ title: value })),
        h.input
          .prop("accessibilityLabel", "Article text")
          .prop("placeholder", "Paste or type the article")
          .prop("placeholderTextColor", "#5e6659")
          .prop("value", model.text)
          .prop("multiline", true)
          .prop("submitBehavior", "newline")
          .prop("editable", !model.saving)
          .style({ ...inputStyle, minHeight: 200, textAlignVertical: "top" })
          .on("input", ({ value }) => Message.TextChanged({ text: value })),
        button(h, "Save text", Message.SubmitText(), {
          primary: true,
          disabled: model.saving || model.text.trim() === "",
        }),
        caption(
          h,
          "To add a PDF or EPUB, use the import button in your library.",
        ),
      ),
    ),
});

export const AddLinkScreen = Component.provide(
  AddView,
  Layer.mergeAll(SaveLink.layer, SaveText.layer),
);
