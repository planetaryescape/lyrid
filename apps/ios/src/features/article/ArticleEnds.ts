import type { Native } from "@effect/ui-native";
import { Pressable } from "@effect/ui-native/kit";
import {
  filledButton,
  hairline,
  problem,
  quietButton,
  text,
  textButton,
  title,
} from "../../ui/pieces";
import { theme } from "../../ui/theme";
import { serif, type } from "../../ui/type";
import type { LoadedArticle } from "./ArticleData";
import { Message } from "./ArticleMessage";
import { action } from "./ArticlePanel";
import { readMinutes } from "./ArticlePlace";

export function articleHead(
  h: Native.H<Message>,
  article: LoadedArticle,
  downloadProblem: string | null,
) {
  return h.view.style({ gap: 16, paddingTop: 16, paddingBottom: 5 }).children(
    article.source !== null &&
      text(
        h,
        article.source,
        { ...type.subheadline, fontWeight: "600" },
        theme.muted,
      ),
    title(h, article.title, {
      fontFamily: serif,
      fontSize: 34,
      lineHeight: 41,
      fontWeight: "700",
    }),
    article.unitTitle !== null &&
      action(h, {
        id: "article-part",
        label: article.unitTitle,
        symbol: "list.bullet",
        small: true,
        onPress: Message.Show({ panel: "chapters" }),
      }),
    h.view
      .style({ flexDirection: "row", alignItems: "center", gap: 14 })
      .children(
        text(
          h,
          `${readMinutes(article)} min read`,
          type.subheadline,
          theme.muted,
        ),
        !article.offline &&
          action(h, {
            id: "article-listen",
            label: "Listen",
            symbol: "headphones",
            small: true,
            onPress: Message.Go({ to: "listen" }),
          }),
      ),
    article.offline &&
      text(
        h,
        "Offline copy. Highlights and notes need a connection, and pictures are not included.",
        type.footnote,
        theme.muted,
      ),
    article.offline &&
      textButton(h, { label: "Try again", onPress: Message.Retry() }),
    downloadProblem !== null && problem(h, downloadProblem),
    article.blocks.length === 0 &&
      text(
        h,
        "There is no readable text in this article.",
        type.subheadline,
        theme.muted,
      ),
    hairline(h),
  );
}

function bookFoot(h: Native.H<Message>, article: LoadedArticle) {
  const unit = article.unitIndex;
  if (unit === null) return false;
  const count = article.chapters.length || article.unitCount;
  const next = unit + 1 < count ? article.chapters[unit + 1] : undefined;
  return h.view.style({ gap: 14 }).children(
    hairline(h),
    count > 1 &&
      text(h, `Part ${unit + 1} of ${count}`, type.caption, theme.muted),
    unit + 1 < count &&
      Pressable(h, {
        props: { pressedStyle: { opacity: 0.7 } },
        onPress: Message.Turned({ unitIndex: unit + 1 }),
      })
        .prop("testID", "article-next-part")
        .prop("accessible", true)
        .prop("role", "button")
        .prop("accessibilityLabel", "Next part")
        .style({
          gap: 4,
          padding: 16,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: theme.rule,
          backgroundColor: theme.surface,
        })
        .children(
          text(
            h,
            next ? `Next · ${Math.ceil(next.minutes)} min` : "Next",
            type.footnote,
            theme.muted,
          ),
          text(h, next?.title || `Part ${unit + 2}`, type.title2),
        ),
    h.view.style({ flexDirection: "row", gap: 24 }).children(
      unit > 0 &&
        textButton(h, {
          label: "Previous part",
          onPress: Message.Turned({ unitIndex: unit - 1 }),
        }),
      article.chapters.length > 0 &&
        textButton(h, {
          label: "All parts",
          onPress: Message.Show({ panel: "chapters" }),
        }),
    ),
  );
}

export function articleFoot(
  h: Native.H<Message>,
  options: {
    readonly article: LoadedArticle;
    readonly busy: boolean;
    readonly problem: string | null;
  },
) {
  const { article, busy } = options;
  return h.view.style({ gap: 18, paddingVertical: 24 }).children(
    hairline(h),
    !article.offline &&
      title(h, "Before you go", { ...type.title2, fontWeight: "600" }),
    !article.offline &&
      quietButton(h, {
        label: "Reflect",
        onPress: Message.Go({ to: "reflect" }),
      }),
    !article.offline &&
      filledButton(h, {
        label: article.finished ? "Mark unread" : "Done",
        disabled: busy,
        onPress: Message.ToggleDone(),
      }),
    options.problem !== null && problem(h, options.problem),
    bookFoot(h, article),
  );
}
