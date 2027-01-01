import { Native } from "@effect/ui-native";
import { Pressable, SafeArea } from "@effect/ui-native/kit";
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

const sidebarWidth = 200;

const Tab = Schema.Literals(tabs.map(({ tag }) => tag));
const Message = UiSchema.TaggedEnum({ Select: { tab: Tab } });

export const TabBar = Native.component({
  name: "TabBar",
  props: Schema.Struct({ current: Schema.String, sidebar: Schema.Boolean }),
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
  view: (h) => {
    const sidebar = h.props.sidebar;
    const list = h.view
      .prop("role", "tablist")
      .style(
        sidebar
          ? { paddingHorizontal: 12, paddingTop: 16, gap: 4 }
          : {
              flexDirection: "row",
              borderTopWidth: 1,
              borderColor: colors.line,
              backgroundColor: colors.paper,
              paddingTop: 10,
              paddingBottom: 28,
            },
      )
      .children(
        ...tabs.map(({ tag, label }) =>
          Pressable(h, { onPress: Message.Select({ tab: tag }) })
            .key(tag)
            .prop("testID", `tab-${label}`)
            .prop("accessible", true)
            .prop("role", "tab")
            .prop("accessibilityLabel", label)
            .prop("accessibilityState", { selected: h.props.current === tag })
            .style(
              sidebar
                ? {
                    paddingVertical: 12,
                    paddingHorizontal: 12,
                    borderRadius: 8,
                    backgroundColor:
                      h.props.current === tag ? colors.line : colors.paper,
                  }
                : { flex: 1, alignItems: "center", paddingVertical: 8 },
            )
            .children(
              h.text
                .style({
                  color: h.props.current === tag ? colors.ink : colors.soft,
                  fontSize: sidebar ? 17 : 15,
                  fontWeight: h.props.current === tag ? "700" : "400",
                })
                .children(label),
            ),
        ),
      );
    return sidebar
      ? SafeArea(h)
          .style({
            width: sidebarWidth,
            borderRightWidth: 1,
            borderColor: colors.line,
            backgroundColor: colors.paper,
          })
          .children(list)
      : list;
  },
});
