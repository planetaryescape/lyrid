import { Native } from "@effect/ui-native";
import { Pressable } from "@effect/ui-native/kit";
import { Effect, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { AppRoute } from "../app/Routes";
import { nativeTabBar, type TabItem } from "../ui/native";
import { symbol, text } from "../ui/pieces";
import { theme, ThemeName } from "../ui/theme";
import { type } from "../ui/type";
import { SafeArea } from "../ui/safeArea";

export const tabs = [
  { tag: "Runtime", title: "Desk", symbol: "book" },
  { tag: "Shelves", title: "Library", symbol: "books.vertical" },
  { tag: "Notes", title: "Notes", symbol: "pencil.line" },
] as const;

const sidebarWidth = 200;

const Tab = Schema.Literals(tabs.map(({ tag }) => tag));
const isTab = Schema.is(Tab);
const Message = UiSchema.TaggedEnum({ Select: { tab: Tab } });

const items: ReadonlyArray<TabItem> = tabs.map((tab) => ({
  id: tab.tag,
  title: tab.title,
  symbol: tab.symbol,
}));

/** The router has no reset, so this goes back to the first screen and replaces it. */
class SwitchTab extends Command.Service<SwitchTab>()("Tabs.switch", {
  args: { tab: Tab, depth: Schema.Finite },
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Router.Router,
      (router) =>
        ({ tab, depth }) =>
          Effect.gen(function* () {
            for (let left = depth; left > 0; left -= 1) yield* router.back;
            yield* router.replace(AppRoute[tab]());
          }),
    ),
  );
}

const TabView = Native.component({
  name: "TabBar",
  props: Schema.Struct({
    current: Schema.String,
    route: Schema.String,
    depth: Schema.Finite,
    sidebar: Schema.Boolean,
    theme: ThemeName,
  }),
  model: Schema.Null,
  message: Message,
  restore: false,
}).make({
  init: () => null,
  update: {
    Select: ($, { tab }) =>
      tab === $.props.route && $.props.depth === 0
        ? $
        : $.run(
            SwitchTab.make({ tab, depth: $.props.depth }).pipe(Command.asNoop),
          ),
  },
  view: (h) => {
    const { current, sidebar } = h.props;
    if (!sidebar) {
      return h.view
        .style({ position: "absolute", left: 0, right: 0, bottom: 0 })
        .children(
          nativeTabBar(h, {
            items,
            selected: current,
            onSelect: (id) =>
              isTab(id) ? Message.Select({ tab: id }) : undefined,
          }).style({ height: 83 }),
        );
    }
    return SafeArea(h)
      .style({
        width: sidebarWidth,
        borderRightWidth: 1,
        borderColor: theme.rule,
        backgroundColor: theme.page,
      })
      .children(
        h.view
          .prop("role", "tablist")
          .style({ paddingHorizontal: 12, paddingTop: 16, gap: 4 })
          .children(
            ...tabs.map((tab) =>
              Pressable(h, { onPress: Message.Select({ tab: tab.tag }) })
                .key(tab.tag)
                .prop("testID", `tab-${tab.title}`)
                .prop("accessible", true)
                .prop("role", "tab")
                .prop("accessibilityLabel", tab.title)
                .prop("accessibilityState", { selected: current === tab.tag })
                .style({
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 10,
                  padding: 12,
                  borderRadius: 10,
                  backgroundColor: current === tab.tag ? theme.lit : theme.page,
                })
                .children(symbol(h, tab.symbol), text(h, tab.title, type.body)),
            ),
          ),
      );
  },
});

export const TabBar = Component.provide(TabView, SwitchTab.layer);
