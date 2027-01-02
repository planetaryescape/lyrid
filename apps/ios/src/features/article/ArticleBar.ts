import type { Native } from "@effect/ui-native";
import { Pressable } from "@effect/ui-native/kit";
import { symbol, text } from "../../ui/pieces";
import { type MenuSection, nativeButtons } from "../../ui/native";
import { theme } from "../../ui/theme";
import { serif, type } from "../../ui/type";
import type { LoadedArticle } from "./ArticleData";
import { Message } from "./ArticleMessage";

interface BarState {
  readonly article: LoadedArticle;
  readonly downloaded: boolean;
  readonly downloading: boolean;
  readonly busy: boolean;
}

function menu({
  article,
  downloaded,
  downloading,
  busy,
}: BarState): ReadonlyArray<MenuSection> {
  const online = !article.offline;
  const standing = [
    {
      id: "done",
      title: article.finished ? "Mark unread" : "Done",
      symbol: article.finished ? "arrow.uturn.backward" : "checkmark",
      disabled: busy,
    },
    {
      id: "love",
      title: article.loved ? "Unlove" : "Love",
      symbol: article.loved ? "heart.fill" : "heart",
      disabled: busy,
    },
    {
      id: "save",
      title: article.saved ? "Unsave" : "Save",
      symbol: article.saved ? "bookmark.fill" : "bookmark",
      disabled: busy,
    },
  ];
  const items = [
    { id: "map", title: "Map and search", symbol: "list.number" },
    ...(article.unitIndex !== null && article.chapters.length > 0
      ? [{ id: "chapters", title: "Chapters", symbol: "list.bullet" }]
      : []),
    ...(online
      ? [
          { id: "ask", title: "Ask the article", symbol: "text.bubble" },
          { id: "margin", title: "Notes", symbol: "note.text" },
          { id: "reflect", title: "Rate this article", symbol: "star" },
          { id: "listen", title: "Listen from here", symbol: "headphones" },
          { id: "share", title: "Share article…", symbol: "link.badge.plus" },
        ]
      : []),
  ];
  const sending = [
    ...(online
      ? [{ id: "copy-link", title: "Copy link", symbol: "link" }]
      : []),
    { id: "send", title: "Share…", symbol: "square.and.arrow.up" },
    ...(article.url
      ? [{ id: "original", title: "Open original", symbol: "safari" }]
      : []),
  ];
  const keeping = [
    ...(downloaded
      ? [
          {
            id: "remove-download",
            title: "Remove download",
            symbol: "trash",
            disabled: downloading,
          },
        ]
      : online
        ? [
            {
              id: "download",
              title: downloading ? "Downloading…" : "Download",
              symbol: "arrow.down.circle",
              disabled: downloading,
            },
          ]
        : []),
    ...(online && !article.finished
      ? [
          {
            id: "archive",
            title: "Archive",
            symbol: "archivebox",
            disabled: busy,
          },
        ]
      : []),
  ];
  return [
    ...(online ? [{ items: standing }] : []),
    { items },
    {
      title: "Go to",
      items: [
        { id: "beginning", title: "Beginning", symbol: "arrow.up.to.line" },
        { id: "end", title: "Reflection", symbol: "square.and.pencil" },
      ],
    },
    { items: sending },
    { items: keeping },
  ].filter((section) => section.items.length > 0);
}

function menuMessage(
  id: string,
  article: LoadedArticle,
  endRow: number,
): Message | undefined {
  switch (id) {
    case "done":
      return Message.ToggleDone();
    case "love":
      return Message.ToggleLove();
    case "save":
      return Message.ToggleSaved();
    case "archive":
      return Message.ToggleArchive();
    case "map":
      return Message.Show({ panel: "map" });
    case "chapters":
      return Message.Show({ panel: "chapters" });
    case "ask":
    case "margin":
    case "reflect":
    case "listen":
    case "share":
      return Message.Go({ to: id });
    case "beginning":
      return Message.Jumped({ row: 0 });
    case "end":
      return Message.Jumped({ row: endRow });
    case "copy-link":
      return Message.CopyLink();
    case "send":
      return Message.ShareArticle();
    case "original":
      return article.url ? Message.Link({ url: article.url }) : undefined;
    case "download":
      return Message.Download({ keep: true });
    case "remove-download":
      return Message.Download({ keep: false });
    default:
      return undefined;
  }
}

export function articleBar(
  h: Native.H<Message>,
  options: BarState & {
    readonly canGoBack: boolean;
    readonly showTitle: boolean;
    readonly number: number;
    readonly count: number;
    readonly share: number;
    readonly endRow: number;
  },
) {
  const { article, number, count } = options;
  return h.view.children(
    h.view
      .style({
        minHeight: 53,
        paddingBottom: 8,
        paddingHorizontal: 16,
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
      })
      .children(
        h.view.style({ minWidth: 44 }).children(
          options.canGoBack &&
            nativeButtons(h, {
              id: "bar-leading",
              items: [
                { id: "back", symbol: "chevron.backward", label: "Back" },
              ],
              onPress: () => Message.Back(),
            }),
        ),
        Pressable(h, {
          props: { pressedStyle: { opacity: 0.55 } },
          onPress: Message.Show({ panel: "map" }),
        })
          .prop("testID", "article-place")
          .prop("accessible", true)
          .prop("role", "button")
          .prop("accessibilityLabel", `Article map for ${article.title}`)
          .prop("accessibilityValue", {
            text: `Paragraph ${number} of ${count}`,
          })
          .style({
            flex: 1,
            minHeight: 44,
            alignItems: "center",
            justifyContent: "center",
            gap: 1,
          })
          .children(
            options.showTitle
              ? text(h, article.title, {
                  ...type.subheadline,
                  fontFamily: serif,
                  fontWeight: "500",
                }).prop("numberOfLines", 1)
              : h.view
                  .style({
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                  })
                  .children(
                    symbol(h, "list.bullet", { size: 14 }),
                    text(h, "Article map", {
                      ...type.subheadline,
                      fontWeight: "500",
                    }),
                  ),
            count > 1 &&
              text(
                h,
                `¶ ${number} of ${count}`,
                { fontSize: 11, fontVariant: ["tabular-nums"] },
                theme.muted,
              ),
          ),
        nativeButtons(h, {
          id: "bar-trailing",
          items: [
            { id: "style", symbol: "textformat.size", label: "Reading style" },
            {
              id: "options",
              symbol: "ellipsis",
              label: "Article options",
              menu: menu(options),
            },
          ],
          onPress: (id) =>
            id === "style" ? Message.Show({ panel: "style" }) : undefined,
          onSelect: (id) => menuMessage(id, article, options.endRow),
        }),
      ),
    h.view.style({ height: 2 }).children(
      h.view.style({
        height: 2,
        width: `${Math.round(options.share * 1000) / 10}%`,
        backgroundColor: theme.muted,
        opacity: 0.7,
      }),
    ),
  );
}
