import { Native } from "@effect/ui-native";
import { Alert, Button, VirtualList } from "@effect/ui-native/kit";
import {
  Effect,
  Layer,
  Option,
  Result,
  Schema,
  Stream,
  Struct,
  SubscriptionRef,
} from "effect";
import { Command, Component, Renderer, Router, Subscription } from "effect/ui";
import { AccountStatus } from "../../account/AccountApi";
import { glanceFromArticle, PublishGlance } from "../../app/Glance";
import { AppRoute, passageSearch } from "../../app/Routes";
import {
  DEFAULT_READING_APPEARANCE,
  ReadingAppearance,
} from "../../reader/appearance/ReadingAppearance";
import { ReadingAppearancePanel } from "../../reader/appearance/ReadingAppearancePanel";
import { ReadingAppearanceSession } from "../../reader/appearance/ReadingAppearanceSession";
import {
  emptyState,
  loading,
  problem,
  quietButton,
  screenScroll,
  textButton,
  topBar,
  edgeScreen,
} from "../../ui/pieces";
import { currentTheme, theme, themeChanges } from "../../ui/theme";
import { articleBar } from "./ArticleBar";
import {
  ClosingState,
  LoadClosing,
  noClosing,
  SaveAnswer,
  SaveRating,
  SuggestPrompts,
} from "./ArticleClosing";
import { ArticleDeletion } from "./ArticleDeletion";
import { confirmReplaceNotes, MoreNotes, ReplaceNotes } from "./ArticleWriting";
import {
  AskPassage,
  ChangeArticle,
  CopyLink,
  CopyText,
  RestoreAppearance,
  KeepDownload,
  KeepDraft,
  UnlockDownloads,
  LoadArticle,
  OpenLink,
  ReloadMarks,
  SavePlace,
  ShareText,
} from "./ArticleCommands";
import type { TextBlock } from "./ArticleContent";
import { Answer, type Change, LoadedArticle } from "./ArticleData";
import { articleFoot, articleHead } from "./ArticleEnds";
import { chaptersPanel, mapPanel } from "./ArticleMapPanel";
import { ArticlePanelName, Message } from "./ArticleMessage";
import { panel } from "./ArticlePanel";
import {
  highlightsOn,
  markOffset,
  markedPassages,
  marksOverlapping,
  occurrenceAt,
  paragraphPlace,
  findArrival,
  textBlocks,
  underlinesOn,
} from "./ArticlePlace";
import { blockRow } from "./ArticleRows";
import { passageSheet } from "./ArticleSheet";
import { ReadingMeter } from "./reading/ReadingMeter";
import {
  readerKeyCapture,
  readerKeysRef,
  readerShortcut,
  readerShortcutsPanel,
} from "./ReaderShortcuts";
import { uuid } from "./ArticleSource";
import {
  highlightColorLabel,
  HighlightKind,
  highlightPalette,
} from "../../reader/HighlightPalette";
import { isValidUtf16Range } from "../../reader/ParagraphView";

const IDLE_LIMIT_MS = 60_000;

const FadeArrival = Command.make("ArticleScreen.fadeArrival", {}, () =>
  Effect.sleep("2 seconds").pipe(Effect.as(Message.ArrivalFaded())),
);

const FocusKeys = Command.make("ArticleScreen.focusKeys", {}, () =>
  Effect.flatMap(
    Renderer.Refs.use((refs) => refs.lookup(readerKeysRef)),
    (node) =>
      Native.Host.useSync((host) => {
        if (Option.isSome(node)) host.focus(node.value);
        return Component.noop;
      }),
  ),
);

const ActiveSelection = Schema.Struct({
  paragraphIndex: Schema.Finite,
  start: Schema.Finite,
  length: Schema.Finite,
});
type ActiveSelection = typeof ActiveSelection.Type;

const Model = Schema.Struct({
  arrived: Schema.Boolean,
  arrival: Schema.NullOr(Schema.Finite),
  article: Schema.NullOr(LoadedArticle),
  loading: Schema.Boolean,
  turning: Schema.NullOr(Schema.Finite),
  unavailable: Schema.NullOr(AccountStatus),
  missing: Schema.Boolean,
  problem: Schema.NullOr(Schema.String),
  percent: Schema.Finite,
  paragraph: Schema.Finite,
  line: Schema.Finite,
  top: Schema.Finite,
  jump: Schema.NullOr(Schema.Struct({ row: Schema.Finite, id: Schema.String })),
  moved: Schema.Boolean,
  activeMs: Schema.Finite,
  movedAt: Schema.Finite,
  activityAt: Schema.Finite,
  scrolling: Schema.Boolean,
  visibleFirst: Schema.Finite,
  visibleLast: Schema.Finite,
  departures: Schema.Finite,
  unsaved: Schema.Boolean,
  selection: Schema.NullOr(ActiveSelection),
  anchor: Schema.NullOr(ActiveSelection),
  selectionClear: Schema.Finite,
  passageText: Schema.NullOr(Schema.String),
  open: Schema.NullOr(Schema.Finite),
  through: Schema.NullOr(Schema.Finite),
  drafts: Schema.Record(Schema.String, Schema.String),
  noteKeys: Schema.Record(Schema.String, Schema.String),
  question: Schema.String,
  answers: Schema.Record(Schema.String, Schema.Array(Answer)),
  asking: Schema.NullOr(Schema.String),
  busy: Schema.Boolean,
  panel: ArticlePanelName,
  query: Schema.String,
  marked: Schema.Boolean,
  locked: Schema.Boolean,
  downloaded: Schema.Boolean,
  downloading: Schema.Boolean,
  downloadProblem: Schema.NullOr(Schema.String),
  appearance: ReadingAppearance,
  closing: ClosingState,
  trail: Schema.NullOr(Schema.Finite),
  defining: Schema.Boolean,
  writing: Schema.Boolean,
  notice: Schema.NullOr(Schema.String),
});
type Model = typeof Model.Type;

const Props = Schema.Struct({
  articleId: Schema.String,
  canGoBack: Schema.Boolean,
  active: Schema.Boolean,
  ...passageSearch,
});

const fresh = {
  arrival: null,
  article: null,
  loading: true,
  turning: null,
  unavailable: null,
  missing: false,
  problem: null,
  percent: 0,
  paragraph: 0,
  line: 0,
  top: 0,
  jump: null,
  moved: false,
  activeMs: 0,
  movedAt: 0,
  activityAt: 0,
  scrolling: false,
  visibleFirst: 0,
  visibleLast: 0,
  departures: 0,
  unsaved: false,
  selection: null,
  anchor: null,
  selectionClear: 0,
  passageText: null,
  open: null,
  through: null,
  question: "",
  asking: null,
  busy: false,
  panel: "none" as const,
  query: "",
  marked: false,
  locked: false,
  downloaded: false,
  downloading: false,
  downloadProblem: null,
  closing: noClosing,
  trail: null,
  defining: false,
  writing: false,
  notice: null,
};

const SAVE_DELAY_MS = 700;

const saveWords = (articleId: string, closing: ClosingState, delay: number) =>
  SaveRating.make({
    articleId,
    rating: closing.rating,
    tags: closing.tags,
    note: closing.note,
    delay,
  });

const backTitle = (paragraph: number | null) => {
  if (paragraph === null) return null;
  return paragraph === 0
    ? "Back to the beginning"
    : `Back to ¶${paragraph + 1}`;
};

const openBlocks = (model: Model): ReadonlyArray<TextBlock> => {
  const { article, open, through } = model;
  if (article === null || open === null) return [];
  return textBlocks(article).filter(
    (block) => block.index >= open && block.index <= (through ?? open),
  );
};

const selectionExcerpt = (
  article: LoadedArticle,
  selection: ActiveSelection,
): string | undefined => {
  const block = textBlocks(article).find(
    (item) => item.index === selection.paragraphIndex,
  );
  if (
    block === undefined ||
    !isValidUtf16Range(block.text, selection.start, selection.length)
  ) {
    return undefined;
  }
  return block.text.slice(selection.start, selection.start + selection.length);
};

type PassageSlice = {
  readonly block: TextBlock;
  readonly start: number;
  readonly length: number;
  readonly text: string;
  readonly occurrence: number;
};

type PassageSpanSelection = {
  readonly anchor: ActiveSelection | null;
  readonly blocks: ReadonlyArray<TextBlock>;
  readonly passages: ReadonlyArray<PassageSlice>;
  readonly excerpt: string;
};

const selectionSpan = (
  article: LoadedArticle,
  anchor: ActiveSelection | null,
  selection: ActiveSelection,
): PassageSpanSelection | undefined => {
  const blocks = textBlocks(article);
  const single = selectionExcerpt(article, selection);
  if (single === undefined) return undefined;
  if (anchor === null) {
    const block = blocks.find(
      (item) => item.index === selection.paragraphIndex,
    );
    if (block === undefined) return undefined;
    return {
      anchor: null,
      blocks: [block],
      passages: [
        {
          block,
          start: selection.start,
          length: selection.length,
          text: single,
          occurrence: occurrenceAt(block.text, single, selection.start),
        },
      ],
      excerpt: single,
    };
  }
  const anchorExcerpt = selectionExcerpt(article, anchor);
  if (anchorExcerpt === undefined) return undefined;
  const anchorAt = blocks.findIndex(
    (item) => item.index === anchor.paragraphIndex,
  );
  const selectionAt = blocks.findIndex(
    (item) => item.index === selection.paragraphIndex,
  );
  if (anchorAt < 0 || selectionAt < 0) return undefined;
  if (anchorAt === selectionAt) {
    const block = blocks[anchorAt];
    if (block === undefined) return undefined;
    const start = Math.min(anchor.start, selection.start);
    const end = Math.max(
      anchor.start + anchor.length,
      selection.start + selection.length,
    );
    const length = end - start;
    if (!isValidUtf16Range(block.text, start, length)) return undefined;
    const excerpt = block.text.slice(start, end);
    return {
      anchor,
      blocks: [block],
      passages: [
        {
          block,
          start,
          length,
          text: excerpt,
          occurrence: occurrenceAt(block.text, excerpt, start),
        },
      ],
      excerpt,
    };
  }
  const first = anchorAt < selectionAt ? anchor : selection;
  const last = anchorAt < selectionAt ? selection : anchor;
  const firstAt = Math.min(anchorAt, selectionAt);
  const lastAt = Math.max(anchorAt, selectionAt);
  const passages: Array<PassageSlice> = [];
  const excerpts: Array<string> = [];
  for (let at = firstAt; at <= lastAt; at += 1) {
    const block = blocks[at];
    if (block === undefined) return undefined;
    const start = at === firstAt ? first.start : 0;
    const end = at === lastAt ? last.start + last.length : block.text.length;
    const length = end - start;
    if (!isValidUtf16Range(block.text, start, length)) return undefined;
    const excerpt = block.text.slice(start, end);
    excerpts.push(excerpt);
    if (length > 0) {
      passages.push({
        block,
        start,
        length,
        text: excerpt,
        occurrence: occurrenceAt(block.text, excerpt, start),
      });
    }
  }
  if (passages.length === 0) return undefined;
  return {
    anchor,
    blocks: blocks.slice(firstAt, lastAt + 1),
    passages,
    excerpt: excerpts.join("\n"),
  };
};

const blockAtLine = (article: LoadedArticle, line: number) => {
  const blocks = textBlocks(article);
  return (
    blocks.find((block) => block.index === line) ??
    blocks.find((block) => block.index >= line) ??
    blocks[0]
  );
};

const visibleParagraphPositions = (
  article: LoadedArticle,
  first: number,
  last: number,
): ReadonlyArray<number> => {
  const blocks = textBlocks(article);
  if (blocks.length === 0) return [];
  const positions: Array<number> = [];
  for (
    let row = Math.max(1, first);
    row <= Math.min(article.blocks.length, last);
    row += 1
  ) {
    const block = article.blocks[row - 1];
    if (block?.kind === "text") {
      const position = blocks.findIndex((item) => item.index === block.index);
      if (position >= 0 && !positions.includes(position)) {
        positions.push(position);
      }
    }
  }
  return positions.length === 0 ? [0] : positions;
};

const draftKey = (model: Model) =>
  `${model.article?.unitIndex ?? 0}:${model.open}`;

const DRAFT_NOT_KEPT =
  "Your words could not be saved on this device. Copy them before you leave.";

const keepDraft = (
  articleId: string,
  article: LoadedArticle,
  paragraphIndex: number,
  words: string,
  clientKey = "",
) =>
  KeepDraft.make({
    articleId,
    unitIndex: article.unitIndex,
    paragraphIndex,
    words,
    clientKey,
  });

const place = (articleId: string, article: LoadedArticle, model: Model) => ({
  visit: {
    articleId,
    visitId: article.visitId,
    startedAt: article.startedAt,
  },
  unitIndex: article.unitIndex,
  unitKey: article.unitKey,
  percent: model.percent,
  paragraphIndex: model.paragraph,
  activeMs: model.activeMs,
});

const watchAppearance = Subscription.make(
  "article-appearance",
  Stream.unwrap(
    Effect.map(ReadingAppearanceSession, (ref) =>
      SubscriptionRef.changes(ref).pipe(
        Stream.map((appearance) => Message.AppearanceObserved({ appearance })),
      ),
    ),
  ),
);

function changeCommand(articleId: string, model: Model, next: Change) {
  if (model.article === null || model.busy) return undefined;
  return ChangeArticle.make({
    ...place(articleId, model.article, model),
    change: next,
  });
}

const askPassageCommand = (
  articleId: string,
  model: Model,
  block: TextBlock,
  selection: string,
  mode: "explain" | "simplify" | "define" | "ask",
  question: string | null,
) => {
  const article = model.article;
  if (article === null) return undefined;
  return AskPassage.make({
    key: `${article.unitIndex ?? 0}:${block.index}`,
    articleId,
    title: article.title,
    unitIndex: article.unitIndex,
    paragraphs: textBlocks(article).map((part) => part.text),
    paragraphIndex: block.index,
    selection,
    mode,
    question,
    length: model.appearance.length,
    level: model.appearance.level,
    depth: model.appearance.depth,
    web: model.appearance.web,
  });
};

const saving = { busy: true, problem: null };

const confirmBookArchive = () =>
  Alert.Alert.make({
    title: "Archive the whole book?",
    buttons: [
      { id: "cancel", text: "Cancel", style: "cancel" },
      { id: "archive", text: "Archive book" },
    ],
  }).pipe(
    Command.map((pressed) =>
      Message.ArchiveConfirmed({
        confirmed: Result.getOrUndefined(pressed) === "archive",
      }),
    ),
  );

function finishedAfter(action: string, finished: boolean): boolean {
  if (action === "Finish" || action === "Archive") return true;
  return action === "Restore" ? false : finished;
}

function articleSelectionBar(
  h: Native.H<Message>,
  article: LoadedArticle,
  anchor: ActiveSelection | null,
  selection: ActiveSelection | null,
  busy: boolean,
) {
  if (selection === null) {
    if (anchor === null) return false;
    const excerpt = selectionExcerpt(article, anchor);
    if (excerpt === undefined) return false;
    return h.view
      .prop("testID", "article-selection-bar")
      .style({
        paddingHorizontal: 20,
        paddingVertical: 12,
        borderTopWidth: 1,
        borderTopColor: theme.rule,
        backgroundColor: theme.surface,
        gap: 10,
      })
      .children(
        h.text
          .prop("testID", "article-selection-excerpt")
          .prop("numberOfLines", 2)
          .style({
            color: theme.soft,
            fontSize: 14,
            lineHeight: 20,
            minHeight: 40,
          })
          .children(excerpt),
        h.view
          .style({
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
          })
          .children(
            h.text
              .prop("testID", "article-selection-hint")
              .style({ color: theme.muted, fontSize: 13 })
              .children("Select text in another paragraph"),
            Button(h, {
              props: {
                label: "Cancel",
                bezel: "plain",
                tint: theme.ink,
                accessibilityLabel: "Cancel extending selection",
              },
              onActivate: Message.SelectionCleared(),
            }).prop("testID", "article-selection-clear"),
          ),
      );
  }
  const span = selectionSpan(article, anchor, selection);
  if (span === undefined) return false;
  const kindRow = (kind: HighlightKind, title: string) => {
    const marked = span.passages.some(
      (passage) =>
        marksOverlapping(
          passage.block,
          article.marks,
          passage.start,
          passage.length,
          kind,
        ).length > 0,
    );
    return h.view
      .style({
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 8,
      })
      .children(
        h.text
          .style({ color: theme.muted, fontSize: 13, fontWeight: "600" })
          .children(title),
        ...highlightPalette(kind).map((color) =>
          Button(h, {
            props: {
              label: highlightColorLabel(color),
              bezel: "plain",
              tint: theme.ink,
              disabled: busy,
              accessibilityLabel: `${title} ${color}`,
            },
            onActivate: Message.SelectionMarked({ kind, color }),
          }).prop("testID", `article-selection-${kind}-${color}`),
        ),
        marked &&
          Button(h, {
            props: {
              label: `Remove ${kind}`,
              bezel: "plain",
              tint: theme.ink,
              disabled: busy,
              accessibilityLabel: `Remove ${kind}`,
            },
            onActivate: Message.SelectionRemoved({ kind }),
          }).prop("testID", `article-selection-remove-${kind}`),
      );
  };
  const firstBlock = span.blocks[0];
  const lastBlock = span.blocks.at(-1);
  return h.view
    .prop("testID", "article-selection-bar")
    .style({
      paddingHorizontal: 20,
      paddingVertical: 12,
      borderTopWidth: 1,
      borderTopColor: theme.rule,
      backgroundColor: theme.surface,
      gap: 10,
    })
    .children(
      h.text
        .prop("testID", "article-selection-excerpt")
        .prop("numberOfLines", 2)
        .style({
          color: theme.soft,
          fontSize: 14,
          lineHeight: 20,
          minHeight: 40,
        })
        .children(span.excerpt),
      kindRow("highlight", "Highlight"),
      kindRow("underline", "Underline"),
      h.view
        .style({
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 12,
        })
        .children(
          !article.offline &&
            anchor === null &&
            Button(h, {
              props: {
                label: "Define",
                bezel: "plain",
                tint: theme.ink,
                accessibilityLabel: "Define selected word",
              },
              onActivate: Message.SelectionDefine(),
            }).prop("testID", "article-selection-define"),
          !article.offline &&
            Button(h, {
              props: {
                label: "Ask",
                bezel: "plain",
                tint: theme.ink,
                accessibilityLabel: "Ask about the selected passage",
              },
              onActivate: Message.SelectionAsk(),
            }).prop("testID", "article-selection-ask"),
          Button(h, {
            props: {
              label: "Margin note",
              tint: theme.ink,
              accessibilityLabel: "Open margin note for selected passage",
            },
            onActivate: Message.Opened({
              index: firstBlock?.index ?? selection.paragraphIndex,
              text: span.excerpt,
              through:
                span.blocks.length > 1 ? (lastBlock?.index ?? null) : null,
            }),
          }).prop("testID", "article-selection-open-margin"),
          Button(h, {
            props: {
              label: "Copy",
              bezel: "plain",
              tint: theme.ink,
              accessibilityLabel: "Copy selected passage",
            },
            onActivate: Message.Copy({ text: span.excerpt }),
          }).prop("testID", "article-selection-copy"),
          anchor === null &&
            Button(h, {
              props: {
                label: "Extend to another paragraph",
                bezel: "plain",
                tint: theme.ink,
                accessibilityLabel: "Extend to another paragraph",
              },
              onActivate: Message.ExtendSelection(),
            }).prop("testID", "article-selection-extend"),
          Button(h, {
            props: {
              label: "Clear",
              bezel: "plain",
              tint: theme.ink,
              accessibilityLabel: "Clear selection",
            },
            onActivate: Message.SelectionCleared(),
          }).prop("testID", "article-selection-clear"),
        ),
    );
}

const View = Native.component({
  name: "ArticleScreen",
  props: Props,
  model: Model,
  message: Message,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      ...fresh,
      arrived: false,
      drafts: {},
      noteKeys: {},
      answers: {},
      appearance: Struct.assign(DEFAULT_READING_APPEARANCE, {
        theme: currentTheme(),
      }),
    })
      .run(RestoreAppearance.make({}))
      .run(
        LoadArticle.make({
          articleId: $.props.articleId,
          unitIndex: $.props.unit ?? null,
        }),
      ),
  onPropsChange: (props, previous) => {
    if (props.articleId !== previous.articleId) return Message.Replaced();
    return props.active && !previous.active ? Message.Returned() : undefined;
  },
  update: {
    Retry: ($) =>
      $.evolve({ ...fresh, turning: $.model.turning }).run(
        LoadArticle.make({
          articleId: $.props.articleId,
          unitIndex:
            $.model.turning ??
            $.model.article?.unitIndex ??
            $.props.unit ??
            null,
        }),
      ),
    Replaced: ($) =>
      $.evolve({
        ...fresh,
        arrived: false,
        drafts: {},
        noteKeys: {},
        answers: {},
      }).run(
        LoadArticle.make({
          articleId: $.props.articleId,
          unitIndex: $.props.unit ?? null,
        }),
      ),
    Answered: ($, { outcome }) => {
      switch (outcome._tag) {
        case "Loaded": {
          const loaded = $.evolve({
            loading: false,
            turning: null,
            article: outcome.article,
            downloaded: outcome.downloaded,
            drafts: { ...outcome.drafts, ...$.model.drafts },
            noteKeys: { ...outcome.noteKeys, ...$.model.noteKeys },
            percent: outcome.article.percent,
            paragraph: outcome.article.resumeAt,
            line: outcome.article.resumeAt,
            top: outcome.article.resumeAt > 0 ? 1 : 0,
            selection: null,
            passageText: null,
          });
          const opened = outcome.article.offline
            ? loaded
            : loaded.run(LoadClosing.make({ articleId: $.props.articleId }));
          const glance = (line: number) =>
            PublishGlance.make(
              glanceFromArticle($.props.articleId, outcome.article, line),
            ).pipe(Command.asNoop);
          if ($.model.arrived)
            return opened.run(glance(outcome.article.resumeAt));
          const found = findArrival(outcome.article, $.props);
          return found === null
            ? opened
                .evolve({ arrived: true })
                .run(glance(outcome.article.resumeAt))
            : opened
                .evolve({
                  arrived: true,
                  arrival: found.index,
                  jump: { row: found.row, id: uuid() },
                  top: found.row,
                  line: found.index,
                  open: found.note ? found.index : null,
                })
                .run(FadeArrival.make({}))
                .run(glance(found.index));
        }
        case "Locked":
          return $.evolve({
            ...fresh,
            turning: $.model.turning,
            loading: false,
            locked: true,
          });
        case "Missing":
          return $.evolve({
            ...fresh,
            turning: $.model.turning,
            loading: false,
            missing: true,
          });
        case "Unavailable":
          return $.evolve({
            ...fresh,
            turning: $.model.turning,
            loading: false,
            unavailable: outcome.status,
          });
        case "Failed":
          return $.evolve({
            ...fresh,
            turning: $.model.turning,
            loading: false,
            problem: outcome.message,
          });
      }
    },
    ArrivalFaded: ($) => $.evolve({ arrival: null }),
    Scrolled: ($, { first, last, atEnd, scrolling }) => {
      const { article, movedAt, moved } = $.model;
      if (article === null) return $;
      const visible = {
        visibleFirst: first,
        visibleLast: last,
        scrolling,
      };
      const { closing } = $.model;
      const ask =
        !article.offline &&
        closing.loaded &&
        closing.prompts === null &&
        !closing.asked &&
        last > article.blocks.length;
      const suggest = SuggestPrompts.make({
        articleId: $.props.articleId,
        title: article.title,
        unitIndex: article.unitIndex,
        paragraphs: textBlocks(article).map((part) => part.text),
      });
      const asking = { ...closing, asked: true, thinking: true };
      if (!scrolling && !moved)
        return ask
          ? $.evolve({ ...visible, closing: asking }).run(suggest)
          : $.evolve(visible);
      const top = article.blocks
        .slice(Math.max(0, first - 1))
        .find((block) => block.kind === "text");
      const line = top?.kind === "text" ? top.index : $.model.line;
      const now = Date.now();
      if (article.offline)
        return $.evolve({
          ...visible,
          line,
          top: first,
          activityAt: now,
        }).run(
          PublishGlance.make(
            glanceFromArticle($.props.articleId, article, line),
          ).pipe(Command.asNoop),
        );
      const thought = ask ? { closing: asking } : {};
      const spent = movedAt === 0 ? 0 : Math.min(now - movedAt, IDLE_LIMIT_MS);
      const count = article.blocks.length;
      const percent = atEnd
        ? 100
        : Math.min(99, Math.round((Math.min(last, count) / count) * 100));
      const newDay =
        new Date(article.startedAt).toDateString() !==
        new Date(now).toDateString();
      const visited = newDay
        ? { ...article, visitId: uuid(), startedAt: now }
        : article;
      const activeMs = newDay ? 0 : $.model.activeMs + spent;
      const further = percent >= $.model.percent;
      const next = $.evolve({
        ...visible,
        line,
        top: first,
        moved: true,
        movedAt: now,
        activityAt: now,
        article: visited,
        activeMs,
        percent: further ? percent : $.model.percent,
        paragraph:
          further && top?.kind === "text" ? top.index : $.model.paragraph,
        unsaved: scrolling || $.model.unsaved,
        ...thought,
      });
      const thinking = ask ? next.run(suggest) : next;
      if (scrolling) return thinking;
      return thinking
        .run(SavePlace.make(place($.props.articleId, visited, next.model)))
        .run(
          PublishGlance.make(
            glanceFromArticle($.props.articleId, visited, next.model.line),
          ).pipe(Command.asNoop),
        );
    },
    Saved: ($, { ok }) => (ok ? $.evolve({ unsaved: false }) : $),
    Returned: ($) =>
      $.model.article === null
        ? $
        : $.run(
            ReloadMarks.make({
              articleId: $.props.articleId,
              unitIndex: $.model.article.unitIndex,
            }),
          ),
    Reloaded: ($, { unitIndex, marks, notes, threads }) => {
      const { article } = $.model;
      if (article === null || article.unitIndex !== unitIndex) return $;
      return $.evolve({
        article: {
          ...article,
          marks: marks ?? article.marks,
          notes: notes ?? article.notes,
          threads: threads ?? article.threads,
        },
      });
    },
    Back: ($) => {
      const { article, unsaved, closing } = $.model;
      const leave = Router.Back.make().pipe(Command.asNoop);
      const leaving = $.evolve({ departures: $.model.departures + 1 });
      const held =
        article !== null && unsaved
          ? leaving.run(
              SavePlace.make(place($.props.articleId, article, $.model)),
            )
          : leaving;
      const reflectionId = closing.prompts?.reflectionId;
      const answered =
        closing.answerUnsaved && reflectionId
          ? held.run(
              SaveAnswer.make({
                reflectionId,
                userResponse: closing.response,
                delay: 0,
              }),
            )
          : held;
      return closing.ratingUnsaved
        ? answered.run(saveWords($.props.articleId, closing, 0)).run(leave)
        : answered.run(leave);
    },
    Go: ($, { to }) => {
      const params = { articleId: $.props.articleId };
      const route = {
        ask: () => AppRoute.ArticleAsk({ params }),
        margin: () => {
          const unit = $.model.article?.unitIndex ?? null;
          return AppRoute.ArticleMargin({
            params,
            search: unit === null ? {} : { unit },
          });
        },
        share: () => AppRoute.ArticleShare({ params }),
        listen: () => AppRoute.ArticleListen({ params }),
        "sign-in": () => AppRoute.SignIn(),
        downloads: () => AppRoute.Downloads(),
      }[to]();
      return $.evolve({ open: null, panel: "none" }).run(
        Router.push(AppRoute, route).pipe(Command.asNoop),
      );
    },
    Turned: ($, { unitIndex }) =>
      $.model.busy
        ? $
        : $.evolve({
            ...fresh,
            article: $.model.article,
            turning: unitIndex,
          }).run(LoadArticle.make({ articleId: $.props.articleId, unitIndex })),
    Opened: ($, { index, text, through }) =>
      $.evolve({
        open: index,
        through: through ?? null,
        defining: false,
        question: "",
        problem: null,
        passageText: text ?? null,
        selection: null,
        anchor: null,
        activityAt: Date.now(),
        ...($.model.selection === null && $.model.anchor === null
          ? {}
          : { selectionClear: $.model.selectionClear + 1 }),
      }),
    Extend: ($, { through }) =>
      $.evolve({
        through,
        passageText: null,
        selection: null,
        anchor: null,
        activityAt: Date.now(),
        ...($.model.selection === null && $.model.anchor === null
          ? {}
          : { selectionClear: $.model.selectionClear + 1 }),
      }),
    ExtendSelection: ($) => {
      const { selection } = $.model;
      if (selection === null || $.model.anchor !== null) return $;
      return $.evolve({
        anchor: selection,
        selection: null,
        selectionClear: $.model.selectionClear + 1,
      });
    },
    SelectionChanged: ($, { paragraphIndex, start, length }) => {
      const { article, anchor } = $.model;
      if (
        article === null ||
        selectionExcerpt(article, { paragraphIndex, start, length }) ===
          undefined
      ) {
        return $;
      }
      if (length === 0) {
        return $.model.selection === null ? $ : $.evolve({ selection: null });
      }
      const next = { paragraphIndex, start, length };
      if (anchor !== null && paragraphIndex === anchor.paragraphIndex) {
        return $.evolve({ anchor: null, selection: next });
      }
      if (
        anchor !== null &&
        selectionSpan(article, anchor, next) === undefined
      ) {
        return $;
      }
      return $.evolve({ selection: next });
    },
    SelectionCleared: ($) =>
      $.model.selection === null && $.model.anchor === null
        ? $
        : $.evolve({
            selection: null,
            anchor: null,
            selectionClear: $.model.selectionClear + 1,
          }),
    SelectionMarked: ($, { kind, color }) => {
      const { article, anchor, selection } = $.model;
      if (article === null || selection === null) return $;
      const span = selectionSpan(article, anchor, selection);
      if (span === undefined) return $;
      const exacts = span.passages.map((passage) => ({
        passage,
        mark: marksOverlapping(
          passage.block,
          article.marks,
          passage.start,
          passage.length,
          kind,
        ).find((mark) => {
          if (mark.text !== passage.text) return false;
          const at = markOffset(
            passage.block.text,
            mark.text,
            mark.occurrence ?? 0,
          );
          return at === passage.start;
        }),
      }));
      const allExact = exacts.every((item) => item.mark !== undefined);
      let change: Change | undefined;
      if (allExact) {
        if (!exacts.every((item) => item.mark?.color === color)) {
          change = {
            _tag: "Recolor",
            color,
            highlightIds: exacts.flatMap((item) =>
              item.mark === undefined ? [] : [item.mark._id],
            ),
          };
        }
      } else {
        const passages = exacts
          .filter((item) => item.mark === undefined)
          .map(({ passage }) => ({
            text: passage.text,
            paragraphIndex: passage.block.index,
            occurrence: passage.occurrence,
          }));
        change =
          passages.length > 0
            ? { _tag: "Mark", kind, color, passages }
            : undefined;
      }
      const cleared = {
        selection: null,
        anchor: null,
        selectionClear: $.model.selectionClear + 1,
      };
      if (change === undefined) {
        return $.evolve(cleared);
      }
      const command = changeCommand($.props.articleId, $.model, change);
      return command ? $.evolve({ ...saving, ...cleared }).run(command) : $;
    },
    SelectionRemoved: ($, { kind }) => {
      const { article, anchor, selection } = $.model;
      if (article === null || selection === null) return $;
      const span = selectionSpan(article, anchor, selection);
      if (span === undefined) return $;
      const ids = [
        ...new Set(
          span.passages.flatMap((passage) =>
            marksOverlapping(
              passage.block,
              article.marks,
              passage.start,
              passage.length,
              kind,
            ).map((mark) => mark._id),
          ),
        ),
      ];
      const cleared = {
        selection: null,
        anchor: null,
        selectionClear: $.model.selectionClear + 1,
      };
      if (ids.length === 0) return $.evolve(cleared);
      const command = changeCommand($.props.articleId, $.model, {
        _tag: "Clear",
        highlightIds: ids,
      });
      return command ? $.evolve({ ...saving, ...cleared }).run(command) : $;
    },
    SelectionDefine: ($) => {
      const { article, anchor, selection } = $.model;
      if (article === null || selection === null || anchor !== null) return $;
      const span = selectionSpan(article, null, selection);
      if (span === undefined) return $;
      const block = span.blocks[0];
      if (block === undefined) return $;
      return $.evolve({
        open: block.index,
        through: null,
        defining: true,
        question: "",
        problem: null,
        passageText: span.excerpt,
        selection: null,
        anchor: null,
        selectionClear: $.model.selectionClear + 1,
      });
    },
    SelectionAsk: ($) => {
      const { article, anchor, selection } = $.model;
      if (article === null || selection === null) return $;
      const span = selectionSpan(article, anchor, selection);
      if (span === undefined) return $;
      const block = span.blocks[0];
      if (block === undefined) return $;
      const last = span.blocks.at(-1);
      return $.evolve({
        open: block.index,
        through: span.blocks.length > 1 ? (last?.index ?? null) : null,
        defining: false,
        question: "",
        problem: null,
        passageText: span.excerpt,
        selection: null,
        anchor: null,
        selectionClear: $.model.selectionClear + 1,
      });
    },
    Closed: ($) => {
      const { article, open } = $.model;
      const next = $.evolve({
        open: null,
        through: null,
        defining: false,
        problem: null,
        passageText: null,
        selection: null,
        anchor: null,
        activityAt: Date.now(),
      });
      const words = $.model.drafts[draftKey($.model)];
      if (article === null || open === null) return next;
      const reread = article.offline
        ? next
        : next.run(
            ReloadMarks.make({
              articleId: $.props.articleId,
              unitIndex: article.unitIndex,
            }),
          );
      return words === undefined
        ? reread
        : reread.run(
            keepDraft(
              $.props.articleId,
              article,
              open,
              words,
              $.model.noteKeys[draftKey($.model)],
            ),
          );
    },
    DraftKept: ($, { ok }) => (ok ? $ : $.evolve({ problem: DRAFT_NOT_KEPT })),
    Unlock: ($) =>
      $.evolve({ locked: false, loading: true }).run(UnlockDownloads.make({})),
    Download: ($, { keep }) =>
      $.model.downloading
        ? $
        : $.evolve({ downloading: true, downloadProblem: null }).run(
            KeepDownload.make({ articleId: $.props.articleId, keep }),
          ),
    Downloaded: ($, { keep, problem }) =>
      $.evolve({
        downloading: false,
        downloadProblem: problem,
        downloaded: problem === null ? keep : $.model.downloaded,
      }),
    Typed: ($, { words }) =>
      $.evolve({
        drafts: { ...$.model.drafts, [draftKey($.model)]: words },
        noteKeys: { ...$.model.noteKeys, [draftKey($.model)]: "" },
      }),
    Highlight: ($, { on }) => {
      const blocks = openBlocks($.model);
      const { article } = $.model;
      if (!article || blocks.length === 0) return $;
      const command = changeCommand(
        $.props.articleId,
        $.model,
        on
          ? {
              _tag: "Mark",
              kind: "highlight",
              passages: blocks
                .filter(
                  (block) => highlightsOn(block, article.marks).length === 0,
                )
                .map((block) => ({
                  text: block.text,
                  paragraphIndex: block.index,
                })),
            }
          : {
              _tag: "Clear",
              highlightIds: blocks.flatMap((block) =>
                highlightsOn(block, article.marks).map((mark) => mark._id),
              ),
            },
      );
      return command ? $.evolve(saving).run(command) : $;
    },
    Underline: ($) => {
      const blocks = openBlocks($.model);
      const { article } = $.model;
      if (!article || blocks.length === 0) return $;
      if (
        blocks.some((block) => underlinesOn(block, article.marks).length > 0)
      ) {
        return $.run(
          Alert.Alert.make({
            title: "Remove underline from this paragraph?",
            message: "This removes your underlines in this paragraph.",
            buttons: [
              { id: "cancel", text: "Cancel", style: "cancel" },
              { id: "remove", text: "Remove", style: "destructive" },
            ],
          }).pipe(
            Command.map((pressed) =>
              Message.RemoveUnderlineConfirmed({
                confirmed: Result.getOrUndefined(pressed) === "remove",
              }),
            ),
          ),
        );
      }
      const command = changeCommand($.props.articleId, $.model, {
        _tag: "Mark",
        kind: "underline",
        passages: blocks.map((block) => ({
          text: block.text,
          paragraphIndex: block.index,
        })),
      });
      return command ? $.evolve(saving).run(command) : $;
    },
    RemoveUnderlineConfirmed: ($, { confirmed }) => {
      const { article } = $.model;
      if (!confirmed || !article) return $;
      const command = changeCommand($.props.articleId, $.model, {
        _tag: "Clear",
        highlightIds: openBlocks($.model).flatMap((block) =>
          underlinesOn(block, article.marks).map((mark) => mark._id),
        ),
      });
      return command ? $.evolve(saving).run(command) : $;
    },
    SaveNote: ($) => {
      const blocks = openBlocks($.model);
      const block = blocks[0];
      const words = ($.model.drafts[draftKey($.model)] ?? "").trim();
      const { article } = $.model;
      if (!block || !words || !article) return $;
      const key = draftKey($.model);
      const held = $.model.noteKeys[key] ?? "";
      const clientKey = held === "" ? uuid() : held;
      const keep = keepDraft(
        $.props.articleId,
        article,
        block.index,
        words,
        clientKey,
      );
      const command = changeCommand($.props.articleId, $.model, {
        _tag: "Note",
        selectedText:
          $.model.passageText ?? blocks.map((part) => part.text).join("\n"),
        words,
        paragraphIndex: block.index,
        clientKey,
      });
      return command
        ? $.evolve({
            ...saving,
            noteKeys: { ...$.model.noteKeys, [key]: clientKey },
          })
            .run(keep)
            .run(command)
        : $;
    },
    ToggleLove: ($) => {
      const command = changeCommand($.props.articleId, $.model, {
        _tag: "Love",
        loved: !$.model.article?.loved,
      });
      return command ? $.evolve(saving).run(command) : $;
    },
    ToggleSaved: ($) => {
      const command = changeCommand($.props.articleId, $.model, {
        _tag: "Save",
        saved: !$.model.article?.saved,
      });
      return command ? $.evolve(saving).run(command) : $;
    },
    ToggleDone: ($) => {
      const { article } = $.model;
      if (article && article.unitIndex !== null && !article.finished)
        return $.run(confirmBookArchive());
      const command = changeCommand($.props.articleId, $.model, {
        _tag: article?.finished ? "Restore" : "Finish",
      });
      return command ? $.evolve(saving).run(command) : $;
    },
    ToggleArchive: ($) => {
      const { article } = $.model;
      if (article && article.unitIndex !== null && !article.finished)
        return $.run(confirmBookArchive());
      const command = changeCommand($.props.articleId, $.model, {
        _tag: article?.finished ? "Restore" : "Archive",
      });
      return command ? $.evolve(saving).run(command) : $;
    },
    ArchiveConfirmed: ($, { confirmed }) => {
      const command = changeCommand($.props.articleId, $.model, {
        _tag: "Archive",
      });
      return confirmed && command ? $.evolve(saving).run(command) : $;
    },
    Changed: ($, { result }) => {
      const { article, drafts } = $.model;
      if (article === null) return $.evolve({ busy: false });
      if (result.problem !== null)
        return $.evolve({ busy: false, problem: result.problem });
      const done = result.change;
      const queued = result.queued === true;
      const key =
        done._tag === "Note"
          ? `${article.unitIndex ?? 0}:${done.paragraphIndex}`
          : null;
      const sent =
        !queued &&
        done._tag === "Note" &&
        key !== null &&
        drafts[key]?.trim() === done.words;
      let marks = result.marks ?? article.marks;
      if (queued) {
        if (done._tag === "Mark" && result.localMarks !== undefined) {
          const held = new Set(marks.map((mark) => mark._id));
          marks = [
            ...marks,
            ...result.localMarks.filter((mark) => !held.has(mark._id)),
          ];
        } else if (done._tag === "Clear") {
          marks = marks.filter((mark) => !done.highlightIds.includes(mark._id));
        } else if (done._tag === "Recolor") {
          marks = marks.map((mark) =>
            done.highlightIds.includes(mark._id)
              ? { ...mark, color: done.color }
              : mark,
          );
        }
      }
      let notes = result.notes ?? article.notes;
      if (queued && done._tag === "Note" && result.localNotes !== undefined) {
        const local = new Set(result.localNotes.map((note) => note._id));
        notes = [
          ...notes.filter((note) => !local.has(note._id)),
          ...result.localNotes,
        ];
      }
      const next = $.evolve({
        busy: false,
        noteKeys:
          key !== null && !queued
            ? { ...$.model.noteKeys, [key]: "" }
            : $.model.noteKeys,
        drafts: sent ? { ...drafts, [key]: "" } : drafts,
        article: {
          ...article,
          marks,
          notes,
          loved: done._tag === "Love" ? done.loved : article.loved,
          saved: done._tag === "Save" ? done.saved : article.saved,
          finished: finishedAfter(done._tag, article.finished),
        },
      });
      if (queued) return next;
      return done._tag === "Note" && key !== null
        ? next.run(
            keepDraft(
              $.props.articleId,
              article,
              done.paragraphIndex,
              sent ? "" : (drafts[key] ?? ""),
            ),
          )
        : next;
    },
    Asking: ($, { question }) => $.evolve({ question }),
    Ask: ($, { mode }) => {
      const blocks = openBlocks($.model);
      const block = blocks[0];
      const { article, asking } = $.model;
      const question = mode === "ask" ? $.model.question.trim() : null;
      if (!article || !block || asking !== null || question === "") return $;
      const key = draftKey($.model);
      const command = askPassageCommand(
        $.props.articleId,
        $.model,
        block,
        $.model.passageText ?? blocks.map((part) => part.text).join("\n\n"),
        mode,
        question,
      );
      return command === undefined
        ? $
        : $.evolve({ asking: key, problem: null }).run(command);
    },
    Asked: ($, { key, answer, problem }) =>
      $.evolve({
        asking: null,
        problem,
        question: answer?.mode === "ask" ? "" : $.model.question,
        answers:
          answer === null
            ? $.model.answers
            : {
                ...$.model.answers,
                [key]: [...($.model.answers[key] ?? []), answer],
              },
      }),
    Show: ($, { panel }) =>
      $.evolve({ panel, query: "", marked: false, activityAt: Date.now() }),
    Jumped: ($, { row }) => {
      const block = $.model.article?.blocks[Math.max(0, row - 1)];
      const line = block?.kind === "text" ? block.index : $.model.line;
      return $.evolve({
        panel: "none",
        jump: { row, id: uuid() },
        top: row,
        line,
        trail: line === $.model.line ? $.model.trail : $.model.line,
      });
    },
    WentBack: ($) => {
      const { article, trail } = $.model;
      if (article === null || trail === null) return $;
      const at = article.blocks.findIndex(
        (block) => block.kind === "text" && block.index === trail,
      );
      const row = trail === 0 ? 0 : at + 1;
      return $.evolve({
        jump: { row, id: uuid() },
        top: row,
        line: trail,
        trail: null,
      });
    },
    KeyFocusLost: ($) => {
      const { article, open, panel, selection, anchor, writing } = $.model;
      if (
        !$.props.active ||
        article === null ||
        open !== null ||
        panel !== "none" ||
        selection !== null ||
        anchor !== null ||
        writing
      ) {
        return $;
      }
      return $.run(FocusKeys.make());
    },
    KeyPressed: ($, { key }) => {
      const shortcut = readerShortcut(key);
      if (shortcut === undefined) return $;
      const { article } = $.model;
      if (shortcut === "escape") {
        if ($.model.selection !== null || $.model.anchor !== null) {
          return $.evolve({
            selection: null,
            anchor: null,
            selectionClear: $.model.selectionClear + 1,
          });
        }
        if ($.model.panel !== "none") {
          return $.evolve({ panel: "none", query: "", marked: false });
        }
        return $;
      }
      if (article === null) return $;
      if (shortcut === "shortcuts") {
        return $.evolve({ panel: "shortcuts", query: "", marked: false });
      }
      if (shortcut === "nextParagraph" || shortcut === "previousParagraph") {
        const blocks = textBlocks(article);
        if (blocks.length === 0) return $;
        const at = blocks.findIndex((block) => block.index === $.model.line);
        const current = at < 0 ? 0 : at;
        const next = current + (shortcut === "nextParagraph" ? 1 : -1);
        if (next < 0 || next >= blocks.length) return $;
        const block = blocks[next];
        if (block === undefined) return $;
        const row = article.blocks.indexOf(block) + 1;
        return $.evolve({
          jump: { row, id: uuid() },
          top: row,
          line: block.index,
          paragraph: block.index,
          trail: block.index === $.model.line ? $.model.trail : $.model.line,
        });
      }
      const block = blockAtLine(article, $.model.line);
      if (block === undefined) return $;
      const openBlock = () =>
        $.evolve({
          open: block.index,
          through: null,
          defining: false,
          question: "",
          problem: null,
          passageText: null,
          selection: null,
          anchor: null,
          ...($.model.selection === null && $.model.anchor === null
            ? {}
            : { selectionClear: $.model.selectionClear + 1 }),
        });
      if (shortcut === "openParagraph" || shortcut === "ask")
        return openBlock();
      if (shortcut === "define") {
        return $.evolve({
          open: block.index,
          through: null,
          defining: true,
          question: "",
          problem: null,
          passageText: null,
          selection: null,
          anchor: null,
        });
      }
      if (shortcut === "explain" || shortcut === "simplify") {
        if (article.offline || $.model.asking !== null) return $;
        const key = `${article.unitIndex ?? 0}:${block.index}`;
        const command = askPassageCommand(
          $.props.articleId,
          $.model,
          block,
          block.text,
          shortcut,
          null,
        );
        return command === undefined
          ? $
          : openBlock().evolve({ asking: key, problem: null }).run(command);
      }
      if (shortcut === "highlight" || shortcut === "underline") {
        if (article.offline) return $;
        const marked =
          shortcut === "highlight"
            ? highlightsOn(block, article.marks)
            : underlinesOn(block, article.marks);
        const command = changeCommand(
          $.props.articleId,
          $.model,
          marked.length > 0
            ? {
                _tag: "Clear",
                highlightIds: marked.map((mark) => mark._id),
              }
            : {
                _tag: "Mark",
                kind: shortcut,
                passages: [{ text: block.text, paragraphIndex: block.index }],
              },
        );
        return command ? $.evolve(saving).run(command) : $;
      }
      if (shortcut === "love") {
        const command = changeCommand($.props.articleId, $.model, {
          _tag: "Love",
          loved: !article.loved,
        });
        return command ? $.evolve(saving).run(command) : $;
      }
      if (shortcut === "rate") {
        const row = article.blocks.length + 1;
        return $.evolve({
          panel: "none",
          jump: { row, id: uuid() },
          top: row,
        });
      }
      if (shortcut === "style" || shortcut === "map") {
        return $.evolve({ panel: shortcut, query: "", marked: false });
      }
      if (shortcut === "back") {
        const { trail } = $.model;
        if (trail === null) return $;
        const at = article.blocks.findIndex(
          (block) => block.kind === "text" && block.index === trail,
        );
        const row = trail === 0 ? 0 : at + 1;
        return $.evolve({
          jump: { row, id: uuid() },
          top: row,
          line: trail,
          trail: null,
        });
      }
      if (shortcut === "notes" || shortcut === "listen") {
        const params = { articleId: $.props.articleId };
        const route =
          shortcut === "notes"
            ? AppRoute.ArticleMargin({
                params,
                search:
                  article.unitIndex === null ? {} : { unit: article.unitIndex },
              })
            : AppRoute.ArticleListen({ params });
        return $.evolve({ open: null, panel: "none" }).run(
          Router.push(AppRoute, route).pipe(Command.asNoop),
        );
      }
      return $;
    },
    Define: ($) => $.evolve({ defining: true }),
    FollowUp: ($) => $.evolve({ defining: false }),
    Deleted: ($) =>
      $.evolve({ panel: "none" }).run(Router.Back.make().pipe(Command.asNoop)),
    MoreNotes: ($) => {
      const { article, line, writing } = $.model;
      if (!article || writing) return $;
      const parts = textBlocks(article);
      const total = parts.reduce((sum, part) => sum + part.text.length, 0);
      const before = parts
        .filter((part) => part.index < line)
        .reduce((sum, part) => sum + part.text.length, 0);
      return $.evolve({ writing: true, notice: null }).run(
        MoreNotes.make({
          articleId: $.props.articleId,
          unitIndex: article.unitIndex,
          progress: total === 0 ? 0 : before / total,
        }),
      );
    },
    ReplaceNotes: ($) => $.run(confirmReplaceNotes()),
    ReplaceAnswered: ($, { confirmed }) => {
      const { article, writing } = $.model;
      return !confirmed || !article || writing
        ? $
        : $.evolve({ writing: true, notice: null }).run(
            ReplaceNotes.make({
              articleId: $.props.articleId,
              known: article.remarks.map((remark) => remark._id),
            }),
          );
    },
    NotesWritten: ($, { remarks, notice }) => {
      const { article } = $.model;
      return $.evolve({
        writing: false,
        notice,
        article: article && remarks ? { ...article, remarks } : $.model.article,
      });
    },
    NoticeDismissed: ($) => $.evolve({ notice: null }),
    ClosingLoaded: ($, { loaded }) =>
      $.evolve({
        closing:
          loaded === null
            ? { ...$.model.closing, failed: true }
            : { ...$.model.closing, ...loaded, loaded: true, failed: false },
      }),
    ReloadClosing: ($) =>
      $.evolve({ closing: { ...$.model.closing, failed: false } }).run(
        LoadClosing.make({ articleId: $.props.articleId }),
      ),
    PromptsSuggested: ($, { prompts }) =>
      $.evolve({
        closing: {
          ...$.model.closing,
          thinking: false,
          prompts: $.model.closing.prompts ?? prompts,
        },
      }),
    AnswerWritten: ($, { words }) => {
      const reflectionId = $.model.closing.prompts?.reflectionId;
      return reflectionId
        ? $.evolve({
            closing: {
              ...$.model.closing,
              response: words,
              answerUnsaved: true,
            },
          }).run(
            SaveAnswer.make({
              reflectionId,
              userResponse: words,
              delay: SAVE_DELAY_MS,
            }),
          )
        : $;
    },
    NoteWritten: ($, { words }) => {
      const closing = {
        ...$.model.closing,
        note: words,
        ratingUnsaved: true,
      };
      return $.evolve({ closing }).run(
        saveWords($.props.articleId, closing, SAVE_DELAY_MS),
      );
    },
    Rated: ($, { value }) => {
      const closing = {
        ...$.model.closing,
        rating: $.model.closing.rating === value ? null : value,
        ratingUnsaved: true,
      };
      return $.evolve({ closing }).run(
        saveWords($.props.articleId, closing, 0),
      );
    },
    Tagged: ($, { tag }) => {
      const { tags } = $.model.closing;
      const closing = {
        ...$.model.closing,
        ratingUnsaved: true,
        tags: tags.includes(tag)
          ? tags.filter((chosen) => chosen !== tag)
          : [...tags, tag],
      };
      return $.evolve({ closing }).run(
        saveWords($.props.articleId, closing, 0),
      );
    },
    ClosingSaved: ($, { target, problem }) =>
      $.evolve({
        closing: {
          ...$.model.closing,
          [`${target}Problem`]: problem,
          ...(problem === null ? { [`${target}Unsaved`]: false } : {}),
        },
      }),
    MapSearched: ($, { query }) => $.evolve({ query }),
    MapFiltered: ($, { marked }) => $.evolve({ marked }),
    Copy: ($, { text }) => $.run(CopyText.make({ text })),
    CopyLink: ($) => $.run(CopyLink.make({ articleId: $.props.articleId })),
    SharePassage: ($, { text }) => $.run(ShareText(text)),
    ShareArticle: ($) => {
      const { article } = $.model;
      if (!article) return $;
      return $.run(
        ShareText(
          article.url ??
            textBlocks(article)
              .map((block) => block.text)
              .join("\n\n"),
        ),
      );
    },
    Sent: ($, { problem }) => $.evolve({ problem }),
    AppearancePicked: ($, { appearance }) => $.evolve({ appearance }),
    AppearanceObserved: ($, { appearance }) =>
      $.evolve({
        appearance: { ...appearance, theme: currentTheme() },
      }),
    Themed: ($, { theme }) =>
      $.evolve({ appearance: { ...$.model.appearance, theme } }),
    Link: ($, { url }) => $.run(OpenLink(url)),
  },
  subscriptions: () => [
    watchAppearance,
    themeChanges((theme) => Message.Themed({ theme })),
  ],
  view: (h, model) => {
    const { article, appearance } = model;

    if (article === null) {
      return edgeScreen(h).children(
        topBar(h, {
          ...(h.props.canGoBack ? { back: Message.Back() } : {}),
        }),
        screenScroll(h, { gap: 12 }).children(
          model.loading && loading(h, "Opening the article…"),
          model.missing &&
            emptyState(h, {
              symbol: "doc.text",
              title: "This article is gone",
            }),
          model.unavailable === "signed_out" &&
            quietButton(h, {
              label: "Sign in",
              onPress: Message.Go({ to: "sign-in" }),
            }),
          model.unavailable === "no_server" &&
            problem(h, "Connect your account to read this."),
          model.unavailable === "offline" &&
            problem(h, "Could not reach your server."),
          model.problem !== null && problem(h, model.problem),
          model.locked &&
            problem(h, "Your downloads are locked while you are offline."),
          model.locked &&
            quietButton(h, {
              label: "Unlock my downloads",
              onPress: Message.Unlock(),
            }),
          model.unavailable === "offline" &&
            quietButton(h, {
              label: "Downloaded articles",
              onPress: Message.Go({ to: "downloads" }),
            }),
          (model.unavailable !== null || model.problem !== null) &&
            quietButton(h, { label: "Try again", onPress: Message.Retry() }),
        ),
      );
    }

    const unit = article.unitIndex;
    const keys = [
      "head",
      ...article.blocks.map((_, at) => `block-${unit ?? 0}-${at}`),
      "foot",
    ];
    const resume = article.blocks.findIndex(
      (block) => block.kind === "text" && block.index === article.resumeAt,
    );
    const scrollTarget = () => {
      if (model.jump) return { row: model.jump.row, id: model.jump.id };
      return resume > 0 ? { row: resume + 1, id: article.visitId } : null;
    };
    const scrollTo = scrollTarget();
    const position = paragraphPlace(article, model.line);
    const opened = openBlocks(model);
    const lastOpened = opened.at(-1);

    const opening = textBlocks(article).find(
      (block) => block.look.block._tag === "body",
    );
    const readingParagraphs = textBlocks(article).map((block) => block.text);
    const visiblePositions = visibleParagraphPositions(
      article,
      model.visibleFirst,
      model.visibleLast,
    );

    const row = (at: number) => {
      if (at === 0) return articleHead(h, article, model.downloadProblem);
      const block = article.blocks[at - 1];
      if (block) {
        return blockRow(h, {
          articleId: h.props.articleId,
          unitIndex: unit,
          block,
          marks: article.marks,
          notes: article.notes,
          remarks: article.remarks,
          appearance,
          selectionClear: model.selectionClear,
          held: model.anchor,
          line: model.line,
          opening: block === opening,
          arrived: block.kind === "text" && block.index === model.arrival,
        });
      }
      return articleFoot(h, {
        article,
        closing: model.closing,
        busy: model.busy,
        problem: model.open === null ? model.problem : null,
      });
    };

    const covered = opened.length > 0 || model.panel !== "none";
    const keysActive =
      h.props.active &&
      model.open === null &&
      model.panel === "none" &&
      model.selection === null &&
      model.anchor === null &&
      !model.writing;

    return edgeScreen(h).children(
      keysActive &&
        readerKeyCapture(h, {
          onKey: (key) => Message.KeyPressed({ key }),
          onBlur: () => Message.KeyFocusLost(),
        }),
      h.view
        .style({ flex: 1 })
        .prop("accessibilityElementsHidden", covered)
        .prop(
          "importantForAccessibility",
          covered ? "no-hide-descendants" : "auto",
        )
        .children(
          articleBar(h, {
            article,
            downloaded: model.downloaded,
            downloading: model.downloading,
            busy: model.busy,
            canGoBack: h.props.canGoBack,
            showTitle: model.top > 0,
            number: position.number,
            count: position.count,
            share: position.share,
            endRow: article.blocks.length + 1,
            writing: model.writing,
            back: backTitle(model.trail),
            landmarks: markedPassages(article),
          }),
          model.notice !== null &&
            h.view
              .style({ paddingHorizontal: 23, paddingVertical: 4 })
              .children(
                textButton(h, {
                  label: model.notice,
                  onPress: Message.NoticeDismissed(),
                }),
              ),
          VirtualList(h, {
            key: `article-list-${unit ?? 0}`,
            props: {
              keys,
              itemSize: 90,
              initialCount: 16,
              overscan: 4,
              ...(scrollTo
                ? {
                    scrollTo: {
                      target: { _tag: "Index", index: scrollTo.row },
                      align: "start",
                      id: scrollTo.id,
                    },
                  }
                : {}),
            },
            onEmit: ({ first, last, atEnd, scrolling }) =>
              Message.Scrolled({ first, last, atEnd, scrolling }),
            view: (list) =>
              list
                .list(
                  h.scroll
                    .prop("contentContainerStyle", { paddingBottom: 34 })
                    .style({ flex: 1 }),
                )
                .children(
                  ...list.items.map((at) =>
                    list
                      .item({
                        element: h.view.key(keys[at] ?? "foot").style({
                          paddingHorizontal: 23,
                          width: "100%",
                          maxWidth: appearance.width,
                          alignSelf: "center",
                        }),
                        index: at,
                      })
                      .children(row(at)),
                  ),
                ),
          }),
          articleSelectionBar(
            h,
            article,
            model.anchor,
            model.selection,
            model.busy,
          ),
          article.unitIndex === null &&
            ReadingMeter(h, {
              key: "article-reading-meter",
              props: {
                articleId: h.props.articleId,
                active: h.props.active,
                eligible: true,
                reading:
                  h.props.active &&
                  model.open === null &&
                  model.panel === "none" &&
                  !model.scrolling &&
                  !model.writing,
                scrolling: model.scrolling,
                paragraphs: readingParagraphs,
                visibleParagraphs: [...visiblePositions],
                percent: model.percent,
                paragraphIndex: model.paragraph,
                visitId: article.visitId,
                startedAt: article.startedAt,
                activityAt: model.activityAt,
                departures: model.departures,
              },
            }),
        ),
      opened.length > 0 &&
        passageSheet(h, {
          articleId: h.props.articleId,
          defining: model.defining,
          article,
          blocks: opened,
          canExtend:
            lastOpened !== undefined &&
            textBlocks(article).some(
              (block) => block.index === lastOpened.index + 1,
            ),
          selection:
            model.passageText ?? opened.map((block) => block.text).join("\n\n"),
          draft: model.drafts[draftKey(model)] ?? "",
          question: model.question,
          answers: model.answers[draftKey(model)] ?? [],
          asking: model.asking !== null,
          busy: model.busy,
          problem: model.problem,
        }),
      model.panel === "map" &&
        mapPanel(h, {
          article,
          line: model.line,
          query: model.query,
          marked: model.marked,
        }),
      model.panel === "chapters" && chaptersPanel(h, article),
      model.panel === "shortcuts" && readerShortcutsPanel(h),
      model.panel === "style" &&
        panel(h, {
          title: "Reading style",
          size: "half",
          close: "Done",
          onClose: Message.Show({ panel: "none" }),
          children: [
            ReadingAppearancePanel(h, {
              key: "article-appearance",
              props: { appearance },
              onEmit: ({ appearance }) =>
                Message.AppearancePicked({ appearance }),
            }),
          ],
        }),
      model.panel === "delete" &&
        ArticleDeletion(h, {
          key: "article-deletion",
          props: {
            articleId: h.props.articleId,
            title: article.title,
            kind: article.unitIndex === null ? "article" : "book",
            unsent: Object.values(model.drafts).filter(
              (words) => words.trim() !== "",
            ).length,
          },
          onEmit: (event) =>
            event._tag === "Deleted"
              ? Message.Deleted()
              : Message.Show({ panel: "none" }),
        }),
    );
  },
});

export const ArticleScreen = Component.provide(
  View,
  Layer.mergeAll(
    LoadArticle.layer,
    ChangeArticle.layer,
    ReloadMarks.layer,
    SavePlace.layer,
    UnlockDownloads.layer,
    KeepDownload.layer,
    KeepDraft.layer,
    AskPassage.layer,
    LoadClosing.layer,
    SuggestPrompts.layer,
    SaveAnswer.layer,
    SaveRating.layer,
    MoreNotes.layer,
    ReplaceNotes.layer,
    CopyLink.layer,
  ),
);
