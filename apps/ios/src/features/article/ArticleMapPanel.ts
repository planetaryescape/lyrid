import type { Native } from "@effect/ui-native";
import { Pressable, Segmented, VirtualList } from "@effect/ui-native/kit";
import { emptyState, searchField, symbol, text } from "../../ui/pieces";
import { theme } from "../../ui/theme";
import { serif, type } from "../../ui/type";
import type { LoadedArticle } from "./ArticleData";
import { Message } from "./ArticleMessage";
import { panel } from "./ArticlePanel";
import { mapMatches, marksOn, notesOn } from "./ArticlePlace";

export function mapPanel(
  h: Native.H<Message>,
  options: {
    readonly article: LoadedArticle;
    readonly line: number;
    readonly query: string;
    readonly marked: boolean;
  },
) {
  const { article, line, query, marked } = options;
  const found = mapMatches(article, query, marked);
  const keys = found.map((block) => `map-${block.index}`);
  const place = found.findIndex((block) => block.index === line);

  const row = (at: number) => {
    const block = found[at];
    if (block === undefined) return false;
    const notes = notesOn(block, article.notes);
    return Pressable(h, {
      props: { pressedStyle: { backgroundColor: theme.lit } },
      onPress: Message.Jumped({ row: article.blocks.indexOf(block) + 1 }),
    })
      .prop("testID", `map-row-${block.index}`)
      .prop("accessible", true)
      .prop("role", "button")
      .prop(
        "accessibilityLabel",
        [
          `Paragraph ${block.index + 1}`,
          block.text,
          ...notes.map((note) => note.contentPlain),
        ].join(". "),
      )
      .style({
        gap: 5,
        paddingVertical: 14,
        paddingHorizontal: 16,
        borderBottomWidth: 1,
        borderColor: theme.separator,
        backgroundColor: theme.surface,
      })
      .children(
        h.view
          .style({ flexDirection: "row", alignItems: "center", gap: 8 })
          .children(
            text(h, `¶ ${block.index + 1}`, type.caption, theme.muted),
            block.index === line &&
              text(h, "Your place", type.caption, theme.muted),
            marksOn(block, article.marks).length > 0 &&
              symbol(h, "highlighter", { size: 12, color: theme.muted }),
          ),
        text(h, block.text, {
          fontFamily: serif,
          fontSize: 17,
          lineHeight: 22,
        }).prop("numberOfLines", 3),
        ...notes.map((note) =>
          text(h, note.contentPlain, { fontSize: 16 }).prop("numberOfLines", 2),
        ),
      );
  };

  return panel(h, {
    title: "Article map",
    close: "Close",
    onClose: Message.Show({ panel: "none" }),
    children: [
      h.view
        .style({ paddingHorizontal: 16, paddingBottom: 12, gap: 12 })
        .children(
          searchField(h, {
            id: "map-search",
            value: query,
            placeholder: "Find text or notes",
            onInput: (query) => Message.MapSearched({ query }),
            onClear: Message.MapSearched({ query: "" }),
          }),
          Segmented(h, {
            props: {
              segments: ["All passages", "Marked"],
              selected: marked ? 1 : 0,
            },
            onChange: ({ index }) =>
              Message.MapFiltered({ marked: index === 1 }),
          }),
        ),
      found.length === 0
        ? emptyState(h, {
            symbol: "magnifyingglass",
            title: "No matching passages",
          })
        : VirtualList(h, {
            key: "article-map",
            props: {
              keys,
              itemSize: 120,
              initialCount: 16,
              overscan: 4,
              ...(place > 0 && query === "" && !marked
                ? {
                    scrollTo: {
                      target: { _tag: "Index", index: place },
                      align: "center",
                      id: "place",
                    },
                  }
                : {}),
            },
            view: (list) =>
              list.list(h.scroll.style({ flex: 1 })).children(
                ...list.items.map((at) =>
                  list
                    .item({
                      element: h.view
                        .key(keys[at] ?? "map")
                        .style({ paddingHorizontal: 16 }),
                      index: at,
                    })
                    .children(row(at)),
                ),
              ),
          }),
    ],
  });
}

export function chaptersPanel(h: Native.H<Message>, article: LoadedArticle) {
  return panel(h, {
    title: "Chapters",
    close: "Close",
    onClose: Message.Show({ panel: "none" }),
    children: [
      h.scroll
        .style({ flex: 1 })
        .prop("contentContainerStyle", { paddingHorizontal: 24 })
        .children(
          ...article.chapters.map((chapter, at) =>
            Pressable(h, {
              props: { pressedStyle: { opacity: 0.55 } },
              onPress: Message.Turned({ unitIndex: at }),
            })
              .key(`chapter-${at}`)
              .prop("testID", `chapter-${at}`)
              .prop("accessible", true)
              .prop("role", "button")
              .prop("accessibilityLabel", chapter.title || `Part ${at + 1}`)
              .style({
                gap: 4,
                paddingVertical: 14,
                borderBottomWidth: 1,
                borderColor: theme.separator,
              })
              .children(
                text(h, chapter.title || `Part ${at + 1}`, {
                  fontFamily: serif,
                  fontSize: 17,
                  fontWeight: "600",
                }),
                text(
                  h,
                  `${Math.ceil(chapter.minutes)} min${at === article.unitIndex ? " · Your place" : ""}`,
                  type.footnote,
                  theme.muted,
                ),
              ),
          ),
        ),
    ],
  });
}
