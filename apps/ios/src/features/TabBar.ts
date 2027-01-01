import { Native } from "@effect/ui-native";
import { Pressable } from "@effect/ui-native/kit";
import { Schema } from "effect";
import { Command, Router, UiSchema } from "effect/ui";
import { AppRoute } from "../app/Routes";
import { colors } from "./kit";

export const tabs = [
  { tag: "Runtime", label: "Desk" },
  { tag: "Shelves", label: "Library" },
  { tag: "Notes", label: "Notes" },
  { tag: "Bible", label: "Bible" },
  { tag: "Settings", label: "More" },
] as const;

const Tab = Schema.Literals(tabs.map(({ tag }) => tag));
const Message = UiSchema.TaggedEnum({ Select: { tab: Tab } });

export const TabBar = Native.component({
  name: "TabBar",
  props: Schema.Struct({ current: Schema.String }),
  model: Schema.Null,
  message: Message,
  restore: false,
}).make({
  init: () => null,
  update: {
    Select: ($, { tab }) =>
      tab === $.props.current
        ? $
        : $.run(Router.replace(AppRoute, AppRoute[tab]()).pipe(Command.asNoop)),
  },
  view: (h) =>
    h.view
      .prop("role", "tablist")
      .style({
        flexDirection: "row",
        borderTopWidth: 1,
        borderColor: colors.line,
        backgroundColor: colors.paper,
        paddingTop: 10,
        paddingBottom: 28,
      })
      .children(
        ...tabs.map(({ tag, label }) =>
          Pressable(h, { onPress: Message.Select({ tab: tag }) })
            .key(tag)
            .prop("testID", `tab-${label}`)
            .prop("accessible", true)
            .prop("role", "tab")
            .prop("accessibilityLabel", label)
            .prop("accessibilityState", { selected: h.props.current === tag })
            .style({ flex: 1, alignItems: "center", paddingVertical: 8 })
            .children(
              h.text
                .style({
                  color: h.props.current === tag ? colors.ink : colors.soft,
                  fontSize: 15,
                  fontWeight: h.props.current === tag ? "700" : "400",
                })
                .children(label),
            ),
        ),
      ),
});
