import { Native } from "@effect/ui-native";
import { Segmented } from "@effect/ui-native/kit";
import { Effect, Layer, Redacted, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { AccountApi, AccountStatus } from "../../account/AccountApi";
import { AppRoute } from "../../app/Routes";
import {
  addTextProblemText,
  SaveGuestText,
  saveGuestTextResultFields,
} from "../../intake/AddTextCommand";
import { StoryId } from "../../story/SwiftPrimitives";
import { nativeButtons } from "../../ui/native";
import {
  filledButton,
  loading,
  problem,
  quietButton,
  sheetScreen,
  screenScroll,
  text,
  textButton,
} from "../../ui/pieces";
import { theme } from "../../ui/theme";
import { type } from "../../ui/type";
import { addFields, SaveLink, SaveText } from "./AddCommands";
import { sheetBar } from "./libraryPieces";

const Message = UiSchema.TaggedEnum({
  Cancel: {},
  Stop: {},
  Discard: {},
  KeepWriting: {},
  Source: { pasting: Schema.Boolean },
  UrlChanged: { url: Schema.String },
  TitleChanged: { title: Schema.String },
  TextChanged: { text: Schema.String },
  SubmitLink: {},
  SubmitText: {},
  Open: { articleId: Schema.String },
  Started: { status: AccountStatus },
  KeepIn: { item: Schema.String },
  ...addFields,
  ...saveGuestTextResultFields,
});

class Start extends Command.Service<Start>()("Add.start", {
  success: Message.cases.Started,
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) => () =>
        Effect.map(api.start, (status) => Message.Started({ status })),
    ),
  );
}

const leave = (canGoBack: boolean) =>
  (canGoBack
    ? Router.Back.make()
    : Router.replace(AppRoute, AppRoute.Runtime())
  ).pipe(Command.asNoop);

const AddView = Native.component({
  name: "AddLinkScreen",
  props: Schema.Struct({
    canGoBack: Schema.Boolean,
    articleId: Schema.optionalKey(Schema.String),
  }),
  model: Schema.Struct({
    pasting: Schema.Boolean,
    leaving: Schema.Boolean,
    url: Schema.String,
    title: Schema.String,
    text: Schema.String,
    linkedId: Schema.NullOr(Schema.String),
    savedId: Schema.NullOr(Schema.String),
    addedId: Schema.NullOr(Schema.String),
    saving: Schema.Boolean,
    problem: Schema.NullOr(Schema.String),
    signedIn: Schema.NullOr(Schema.Boolean),
    deviceOnly: Schema.Boolean,
    storyId: Schema.NullOr(Schema.Redacted(StoryId)),
  }),
  message: Message,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      pasting: $.props.articleId !== undefined,
      leaving: false,
      url: "",
      title: "",
      text: "",
      linkedId: $.props.articleId ?? null,
      savedId: null,
      addedId: null,
      saving: false,
      problem: null,
      signedIn: null,
      deviceOnly: false,
      storyId: null,
    }).run(Start.make({})),
  update: {
    Started: ($, { status }) => $.evolve({ signedIn: status === "signed_in" }),
    KeepIn: ($, { item }) =>
      $.model.saving
        ? $
        : $.evolve({ deviceOnly: item === "device", problem: null }),
    Saved: ($) => $.run(leave($.props.canGoBack)),
    NotSaved: ($, { storyId, problem }) =>
      $.evolve({
        saving: false,
        storyId,
        problem: addTextProblemText[problem],
      }),
    Cancel: ($) => {
      const { url, title, text } = $.model;
      return [url, title, text].some((value) => value.trim() !== "")
        ? $.evolve({ leaving: true })
        : $.run(leave($.props.canGoBack));
    },
    Stop: ($) =>
      $.evolve({ saving: false })
        .run(Command.interrupt(SaveLink))
        .run(Command.interrupt(SaveText))
        .run(Command.interrupt(SaveGuestText)),
    Discard: ($) => $.run(leave($.props.canGoBack)),
    KeepWriting: ($) => $.evolve({ leaving: false }),
    Source: ($, { pasting }) =>
      $.model.saving ? $ : $.evolve({ pasting, problem: null }),
    UrlChanged: ($, { url }) =>
      $.model.saving ? $ : $.evolve({ url, linkedId: null, savedId: null }),
    TitleChanged: ($, { title }) =>
      $.model.saving ? $ : $.evolve({ title, savedId: null, storyId: null }),
    TextChanged: ($, { text }) =>
      $.model.saving ? $ : $.evolve({ text, savedId: null, storyId: null }),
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
      if (saving || $.model.signedIn === null || text.trim() === "") return $;
      const next = $.evolve({ saving: true, problem: null, addedId: null });
      const { signedIn, deviceOnly, linkedId: linked, storyId } = $.model;
      if (linked === null && (deviceOnly || !signedIn)) {
        return next.run(
          SaveGuestText.make({
            storyId,
            draft: Redacted.make({ title: title.trim(), text }),
          }),
        );
      }
      return next.run(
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
        leaving: false,
      }),
    NeedsText: ($, { articleId }) =>
      $.evolve({ linkedId: articleId, saving: false, pasting: true }),
    NotAdded: ($, { message, articleId }) =>
      $.evolve({ saving: false, problem: message, savedId: articleId }),
    Open: ($, { articleId }) =>
      $.run(
        Router.push(AppRoute, AppRoute.Article({ params: { articleId } })).pipe(
          Command.asNoop,
        ),
      ),
  },
  view: (h, model) => {
    const draft = model.pasting ? model.text : model.url;
    const divided = {
      borderTopWidth: 1,
      borderColor: theme.separator,
    } as const;
    const input = (label: string, value: string, placeholder: string) =>
      h.input
        .key(label)
        .prop("accessibilityLabel", label)
        .prop("placeholder", placeholder)
        .prop("placeholderTextColor", theme.muted)
        .prop("value", value)
        .prop("editable", !model.saving)
        .style({
          ...divided,
          minHeight: 56,
          color: theme.ink,
          fontSize: 17,
        });
    return sheetScreen(h).children(
      sheetBar(h, {
        title: "Add an article",
        cancel: {
          id: "add-cancel",
          label: model.saving ? "Stop" : "Cancel",
          onPress: model.saving ? Message.Stop() : Message.Cancel(),
        },
        confirm: {
          id: "add-save",
          label: "Save",
          disabled:
            model.saving ||
            draft.trim() === "" ||
            (model.pasting && model.signedIn === null),
          onPress: model.pasting ? Message.SubmitText() : Message.SubmitLink(),
        },
      }),
      screenScroll(h, { gap: 16 })
        .prop("contentContainerStyle", { padding: 16, gap: 16 })
        .children(
          model.leaving &&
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
          h.view
            .style({
              backgroundColor: theme.surface,
              borderRadius: 26,
              paddingHorizontal: 18,
            })
            .children(
              h.view.style({ paddingVertical: 16 }).children(
                Segmented(h, {
                  props: {
                    segments: ["Web link", "Text"],
                    selected: model.pasting ? 1 : 0,
                    disabled: model.saving,
                  },
                  onChange: ({ index }) =>
                    Message.Source({ pasting: index === 1 }),
                })
                  .prop("testID", "add-source")
                  .prop("accessibilityLabel", "Source"),
              ),
              model.pasting &&
                model.signedIn === true &&
                model.linkedId === null &&
                h.view
                  .style({
                    ...divided,
                    minHeight: 56,
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                  })
                  .children(
                    text(h, "Keep in"),
                    nativeButtons(h, {
                      id: "add-keep-in",
                      look: "text",
                      items: [
                        {
                          id: "keep-in",
                          title: model.deviceOnly
                            ? "This device only"
                            : "Your account",
                          label: "Keep in",
                          disabled: model.saving,
                          menu: [
                            {
                              items: [
                                {
                                  id: "account",
                                  title: "Your account",
                                  checked: !model.deviceOnly,
                                },
                                {
                                  id: "device",
                                  title: "This device only",
                                  checked: model.deviceOnly,
                                },
                              ],
                            },
                          ],
                        },
                      ],
                      onSelect: (item) => Message.KeepIn({ item }),
                    }),
                  ),
              model.pasting &&
                input("Title", model.title, "Title").on("input", ({ value }) =>
                  Message.TitleChanged({ title: value }),
                ),
              model.pasting &&
                input("Article text", model.text, "")
                  .prop("multiline", true)
                  .prop("submitBehavior", "newline")
                  .style({
                    ...divided,
                    minHeight: 180,
                    paddingVertical: 12,
                    textAlignVertical: "top",
                    color: theme.ink,
                    fontSize: 17,
                  })
                  .on("input", ({ value }) =>
                    Message.TextChanged({ text: value }),
                  ),
              !model.pasting &&
                input("Web address", model.url, "https://")
                  .prop("keyboardType", "url")
                  .prop("autoCapitalize", "none")
                  .prop("autoCorrect", false)
                  .on("input", ({ value }) =>
                    Message.UrlChanged({ url: value }),
                  )
                  .on("submit", () => Message.SubmitLink()),
            ),
          model.linkedId !== null &&
            text(
              h,
              "The link is in your library, but its text could not be read. Paste the article text below.",
              type.subheadline,
              theme.muted,
            ),
          model.saving &&
            loading(
              h,
              model.pasting && (model.deviceOnly || !model.signedIn)
                ? "Saving…"
                : "Saving to your account",
            ),
          model.problem !== null && problem(h, model.problem),
          model.addedId !== null &&
            text(h, "Saved to your account.", type.subheadline, theme.muted),
          model.addedId !== null &&
            filledButton(h, {
              label: "Open it",
              onPress: Message.Open({ articleId: model.addedId }),
            }),
        ),
    );
  },
});

export const AddLinkScreen = Component.provide(
  AddView,
  Layer.mergeAll(Start.layer, SaveLink.layer, SaveText.layer),
);
