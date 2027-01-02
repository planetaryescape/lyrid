import { Native } from "@effect/ui-native";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { IdeasScreen } from "./IdeasScreen";
import { NotesList } from "./NotesList";

const Message = UiSchema.TaggedEnum({
  ShowList: {},
  ShowMap: {},
});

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
  init: () => ({ list: false }),
  update: {
    ShowList: ($) => $.evolve({ list: true }),
    ShowMap: ($) => $.evolve({ list: false }),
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
      list &&
        h.view
          .key("list")
          .style({ flex: 1 })
          .children(
            NotesList(h, {
              key: "notes-list",
              props: {
                canGoBack: h.props.canGoBack,
                active: h.props.active,
              },
              onEmit: () => Message.ShowMap(),
            }),
          ),
    ),
});
