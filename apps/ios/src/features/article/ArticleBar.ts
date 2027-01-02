import type { Native } from "@effect/ui-native";
import { Pressable } from "@effect/ui-native/kit";
import { symbol, text } from "../../ui/pieces";
import { type MenuSection, nativeButtons } from "../../ui/native";
import { theme } from "../../ui/theme";
import { serif, type } from "../../ui/type";
import type { LoadedArticle } from "./ArticleData";
import { Message } from "./ArticleMessage";
import { SafeArea } from "../../ui/safeArea";

interface BarState {
  readonly article: LoadedArticle;
  readonly downloaded: boolean;
  readonly downloading: boolean;
  readonly busy: boolean;
  readonly writing: boolean;
  readonly back: string | null;
  readonly landmarks: ReadonlyArray<{
    readonly row: number;
    readonly title: string;
  }>;
}

function menu({
  article,
  downloaded,
  downloading,
  busy,
  writing,
  back,
  landmarks,
}: BarState): ReadonlyArray<MenuSection> {
  const online = !article.offline;
  const book = article.unitIndex !== null;
  const standing = [
    {
      id: "done",
      title: article.finished ? "Unread" : "Done",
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
  const places = [
    ...(back === null
      ? []
      : [{ id: "back-to", title: back, symbol: "arrow.uturn.backward" }]),
    { id: "beginning", title: "Beginning", symbol: "arrow.up.to.line" },
    ...(online
      ? [{ id: "end", title: "Reflection", symbol: "square.and.pencil" }]
      : []),
    ...landmarks.map(({ row, title }) => ({ id: `row-${row}`, title })),
  ];
  const more = !online || article.remarks.length === 0 || article.scripture;
  const noteItems = () => {
    if (writing) {
      return [
        {
          id: "writing",
          title: "Writing margin notes…",
          symbol: "hourglass",
          disabled: true,
        },
      ];
    }
    return more
      ? []
      : [
          {
            id: "more-notes",
            title: "More margin notes",
            symbol: "text.badge.plus",
          },
          ...(book
            ? []
            : [
                {
                  id: "replace-notes",
                  title: "Replace margin notes…",
                  symbol: "arrow.counterclockwise",
                },
              ]),
        ];
  };
  const items = [
    { id: "map", title: "Map and search", symbol: "list.number" },
    {
      id: "go-to",
      title: "Go to",
      symbol: "arrow.up.and.down.text.horizontal",
      menu: [{ items: places }],
    },
    ...(book && article.chapters.length > 0
      ? [{ id: "chapters", title: "Chapters", symbol: "list.bullet" }]
      : []),
    ...(online
      ? [
          { id: "ask", title: "Ask the article", symbol: "text.bubble" },
          { id: "margin", title: "Notes", symbol: "note.text" },
          { id: "end", title: "Rate this article", symbol: "star" },
        ]
      : []),
    ...noteItems(),
    ...(online
      ? [
          { id: "listen", title: "Listen from here", symbol: "headphones" },
          { id: "share", title: "Share article…", symbol: "link.badge.plus" },
        ]
      : []),
  ];
  const sending = [
    ...(online
      ? [{ id: "copy-link", title: "Copy link", symbol: "link" }]
      : []),
    { id: "send", title: "Share", symbol: "square.and.arrow.up" },
    ...(article.url
      ? [{ id: "original", title: "Original", symbol: "safari" }]
      : []),
  ];
  const downloadItems = () => {
    if (downloaded) {
      return [
        {
          id: "remove-download",
          title: "Remove download",
          symbol: "minus.circle",
          disabled: downloading,
        },
      ];
    }
    return online
      ? [
          {
            id: "download",
            title: downloading ? "Downloading…" : "Download",
            symbol: "arrow.down.circle",
            disabled: downloading,
          },
        ]
      : [];
  };
  const keeping = [
    ...downloadItems(),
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
    ...(online && !article.scripture
      ? [
          {
            id: "delete",
            title: `Delete ${book ? "book" : "article"}…`,
            symbol: "trash",
            destructive: true,
          },
        ]
      : []),
  ];
  return [
    ...(online ? [{ size: "medium" as const, items: standing }] : []),
    { items },
    { size: "medium" as const, items: sending },
    { items: keeping },
  ].filter((section) => section.items.length > 0);
}

function menuMessage(
  id: string,
  article: LoadedArticle,
  endRow: number,
): Message | undefined {
  if (id.startsWith("row-"))
    return Message.Jumped({ row: Number(id.slice(4)) });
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
    case "delete":
      return Message.Show({ panel: "delete" });
    case "ask":
    case "margin":
    case "listen":
    case "share":
      return Message.Go({ to: id });
    case "more-notes":
      return Message.MoreNotes();
    case "replace-notes":
      return Message.ReplaceNotes();
    case "back-to":
      return Message.WentBack();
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
  return SafeArea(h).children(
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
