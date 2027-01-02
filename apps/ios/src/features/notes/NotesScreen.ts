import { Native } from "@effect/ui-native";
import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { IdeasScreen } from "./IdeasScreen";
import { loadListChoice, saveListChoice } from "./listChoice";
import { NotesList } from "./NotesList";

const Message = UiSchema.TaggedEnum({
  ShowList: {},
  ShowMap: {},
  ChoiceLoaded: { list: Schema.Boolean },
});

const LoadChoice = Command.make("Notes.loadChoice", {}, () =>
  Effect.map(loadListChoice, (list) => Message.ChoiceLoaded({ list })),
);

const SaveChoice = Command.make(
  "Notes.saveChoice",
  { args: { list: Schema.Boolean } },
  ({ list }) => Effect.as(saveListChoice(list), Component.noop),
);

export const NotesScreen = Native.component({
  name: "NotesScreen",
  props: Schema.Struct({
    canGoBack: Schema.Boolean,
    active: Schema.Boolean,
  }),
  model: Schema.Struct({ list: Schema.Boolean }),
  message: Message,
  restore: false,
}).make({
  init: ($) => $.set({ list: false }).run(LoadChoice.make()),
  update: {
    ChoiceLoaded: ($, { list }) => $.evolve({ list }),
    ShowList: ($) =>
      $.evolve({ list: true }).run(SaveChoice.make({ list: true })),
    ShowMap: ($) =>
      $.evolve({ list: false }).run(SaveChoice.make({ list: false })),
  },
  view: (h, { list }) =>
    h.view.style({ flex: 1 }).children(
      h.view
        .key("map")
        .style({ flex: 1, display: list ? "none" : "flex" })
        .children(
          IdeasScreen(h, {
            key: "notes-map",
            props: {
              canGoBack: h.props.canGoBack,
              active: h.props.active && !list,
              inTab: true,
            },
            onEmit: () => Message.ShowList(),
          }),
        ),
      h.view
        .key("list")
        .style({ flex: 1, display: list ? "flex" : "none" })
        .children(
          NotesList(h, {
            key: "notes-list",
            props: {
              canGoBack: h.props.canGoBack,
              active: h.props.active && list,
            },
            onEmit: () => Message.ShowMap(),
          }),
        ),
    ),
});
