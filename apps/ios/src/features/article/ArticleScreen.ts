import { Native } from "@effect/ui-native";
import { Alert, VirtualList } from "@effect/ui-native/kit";
import { Effect, Layer, Result, Schema, Stream, SubscriptionRef } from "effect";
import { Command, Component, Router, Subscription } from "effect/ui";
import { AccountStatus } from "../../account/AccountApi";
import { AppRoute } from "../../app/Routes";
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
  screen,
  screenScroll,
  topBar,
} from "../../ui/pieces";
import { currentTheme, themeChanges } from "../../ui/theme";
import { articleBar } from "./ArticleBar";
import {
  AskPassage,
  ChangeArticle,
  CopyLink,
  CopyText,
  KeepAppearance,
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
  paragraphPlace,
  textBlocks,
  underlinesOn,
} from "./ArticlePlace";
import { blockRow } from "./ArticleRows";
import { passageSheet } from "./ArticleSheet";
import { uuid } from "./ArticleSource";

const IDLE_LIMIT_MS = 60_000;

const Model = Schema.Struct({
  article: Schema.NullOr(LoadedArticle),
  loading: Schema.Boolean,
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
  unsaved: Schema.Boolean,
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
});
type Model = typeof Model.Type;

const Props = Schema.Struct({
  articleId: Schema.String,
  canGoBack: Schema.Boolean,
  active: Schema.Boolean,
});

const fresh = {
  article: null,
  loading: true,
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
  unsaved: false,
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
};

const openBlocks = (model: Model): ReadonlyArray<TextBlock> => {
  const { article, open, through } = model;
  if (article === null || open === null) return [];
  return textBlocks(article).filter(
    (block) => block.index >= open && block.index <= (through ?? open),
  );
};

const draftKey = (model: Model) =>
  `${model.article?.unitIndex ?? 0}:${model.open}`;

const OFFLINE_HIGHLIGHT = "You are offline. Highlights need a connection.";
const OFFLINE_NOTE =
  "You are offline. Notes need a connection. Your words stay here.";
const DRAFT_NOT_KEPT =
  "Your words could not be saved on this device. Copy them before you leave.";

const keepDraft = (
  articleId: string,
  article: LoadedArticle,
  paragraphIndex: number,
  words: string,
) =>
  KeepDraft.make({
    articleId,
    unitIndex: article.unitIndex,
    paragraphIndex,
    words,
  });

const place = (articleId: string, article: LoadedArticle, model: Model) => ({
  visit: {
    articleId,
    visitId: article.visitId,
    startedAt: article.startedAt,
  },
  unitIndex: article.unitIndex,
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

const saving = { busy: true, problem: null };

function finishedAfter(action: string, finished: boolean): boolean {
  if (action === "Finish" || action === "Archive") return true;
  return action === "Restore" ? false : finished;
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
      drafts: {},
      noteKeys: {},
      answers: {},
      appearance: { ...DEFAULT_READING_APPEARANCE, theme: currentTheme() },
    }).run(LoadArticle.make({ articleId: $.props.articleId, unitIndex: null })),
  onPropsChange: (props, previous) => {
    if (props.articleId !== previous.articleId) return Message.Retry();
    return props.active && !previous.active ? Message.Returned() : undefined;
  },
  update: {
    Retry: ($) =>
      $.evolve({ ...fresh }).run(
        LoadArticle.make({
          articleId: $.props.articleId,
          unitIndex: $.model.article?.unitIndex ?? null,
        }),
      ),
    Answered: ($, { outcome }) => {
      switch (outcome._tag) {
        case "Loaded":
          return $.evolve({
            loading: false,
            article: outcome.article,
            downloaded: outcome.downloaded,
            drafts: { ...outcome.drafts, ...$.model.drafts },
            percent: outcome.article.percent,
            paragraph: outcome.article.resumeAt,
            line: outcome.article.resumeAt,
            top: outcome.article.resumeAt > 0 ? 1 : 0,
          });
        case "Locked":
          return $.evolve({ loading: false, locked: true });
        case "Missing":
          return $.evolve({ loading: false, missing: true });
        case "Unavailable":
          return $.evolve({ loading: false, unavailable: outcome.status });
        case "Failed":
          return $.evolve({ loading: false, problem: outcome.message });
      }
    },
    Scrolled: ($, { first, last, atEnd, scrolling }) => {
      const { article, movedAt, activeMs, moved } = $.model;
      if (article === null) return $;
      if (!scrolling && !moved) return $;
      const top = article.blocks
        .slice(Math.max(0, first - 1))
        .find((block) => block.kind === "text");
      const line = top?.kind === "text" ? top.index : $.model.line;
      if (article.offline) return $.evolve({ line, top: first });
      const now = Date.now();
      const spent = movedAt === 0 ? 0 : Math.min(now - movedAt, IDLE_LIMIT_MS);
      const count = article.blocks.length;
      const percent = atEnd
        ? 100
        : Math.min(100, Math.round((Math.min(last, count) / count) * 100));
      const further = percent >= $.model.percent;
      const next = $.evolve({
        line,
        top: first,
        moved: true,
        movedAt: now,
        activeMs: activeMs + spent,
        percent: further ? percent : $.model.percent,
        paragraph:
          further && top?.kind === "text" ? top.index : $.model.paragraph,
        unsaved: scrolling || $.model.unsaved,
      });
      if (scrolling) return next;
      return next.run(
        SavePlace.make(place($.props.articleId, article, next.model)),
      );
    },
    Saved: ($, { ok }) => (ok ? $.evolve({ unsaved: false }) : $),
    Returned: ($) =>
      $.model.article === null || $.model.article.offline
        ? $
        : $.run(
            ReloadMarks.make({
              articleId: $.props.articleId,
              unitIndex: $.model.article.unitIndex,
            }),
          ),
    Reloaded: ($, { unitIndex, marks, notes }) => {
      const { article } = $.model;
      if (article === null || article.unitIndex !== unitIndex) return $;
      return $.evolve({
        article: {
          ...article,
          marks: marks ?? article.marks,
          notes: notes ?? article.notes,
        },
      });
    },
    Back: ($) => {
      const { article, unsaved } = $.model;
      const leave = Router.Back.make().pipe(Command.asNoop);
      return article !== null && unsaved
        ? $.run(SavePlace.make(place($.props.articleId, article, $.model))).run(
            leave,
          )
        : $.run(leave);
    },
    Go: ($, { to }) => {
      const params = { articleId: $.props.articleId };
      const route = {
        ask: () => AppRoute.ArticleAsk({ params }),
        margin: () => AppRoute.ArticleMargin({ params }),
        reflect: () => AppRoute.ArticleReflect({ params }),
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
        : $.evolve({ ...fresh }).run(
            LoadArticle.make({ articleId: $.props.articleId, unitIndex }),
          ),
    Opened: ($, { index }) =>
      $.evolve({ open: index, through: null, question: "", problem: null }),
    Extend: ($, { through }) => $.evolve({ through }),
    Closed: ($) => {
      const { article, open } = $.model;
      const next = $.evolve({ open: null, through: null, problem: null });
      const words = $.model.drafts[draftKey($.model)];
      return article === null || open === null || words === undefined
        ? next
        : next.run(keepDraft($.props.articleId, article, open, words));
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
      if (article.offline) return $.evolve({ problem: OFFLINE_HIGHLIGHT });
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
      if (article.offline) return $.evolve({ problem: OFFLINE_HIGHLIGHT });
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
      const keep = keepDraft($.props.articleId, article, block.index, words);
      if (article.offline) return $.evolve({ problem: OFFLINE_NOTE }).run(keep);
      const key = draftKey($.model);
      const held = $.model.noteKeys[key] ?? "";
      const clientKey = held === "" ? uuid() : held;
      const command = changeCommand($.props.articleId, $.model, {
        _tag: "Note",
        selectedText: blocks.map((part) => part.text).join("\n"),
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
      const command = changeCommand($.props.articleId, $.model, {
        _tag: article?.finished
          ? "Restore"
          : article?.unitIndex === null
            ? "Finish"
            : "Archive",
      });
      return command ? $.evolve(saving).run(command) : $;
    },
    ToggleArchive: ($) => {
      const command = changeCommand($.props.articleId, $.model, {
        _tag: $.model.article?.finished ? "Restore" : "Archive",
      });
      return command ? $.evolve(saving).run(command) : $;
    },
    Changed: ($, { result }) => {
      const { article, drafts } = $.model;
      if (article === null) return $.evolve({ busy: false });
      if (result.problem !== null)
        return $.evolve({ busy: false, problem: result.problem });
      const done = result.change;
      const key =
        done._tag === "Note"
          ? `${article.unitIndex ?? 0}:${done.paragraphIndex}`
          : null;
      const sent =
        done._tag === "Note" &&
        key !== null &&
        drafts[key]?.trim() === done.words;
      const next = $.evolve({
        busy: false,
        noteKeys:
          key !== null ? { ...$.model.noteKeys, [key]: "" } : $.model.noteKeys,
        drafts: sent ? { ...drafts, [key]: "" } : drafts,
        article: {
          ...article,
          marks: result.marks ?? article.marks,
          notes: result.notes ?? article.notes,
          loved: done._tag === "Love" ? done.loved : article.loved,
          saved: done._tag === "Save" ? done.saved : article.saved,
          finished: finishedAfter(done._tag, article.finished),
        },
      });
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
      return $.evolve({ asking: key, problem: null }).run(
        AskPassage.make({
          key,
          articleId: $.props.articleId,
          title: article.title,
          unitIndex: article.unitIndex,
          paragraphs: textBlocks(article).map((part) => part.text),
          paragraphIndex: block.index,
          selection: blocks.map((part) => part.text).join("\n\n"),
          mode,
          question,
        }),
      );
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
    Show: ($, { panel }) => $.evolve({ panel, query: "", marked: false }),
    Jumped: ($, { row }) => {
      const block = $.model.article?.blocks[Math.max(0, row - 1)];
      return $.evolve({
        panel: "none",
        jump: { row, id: uuid() },
        top: row,
        line: block?.kind === "text" ? block.index : $.model.line,
      });
    },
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
    AppearancePicked: ($, { appearance }) =>
      $.evolve({ appearance }).run(
        KeepAppearance.make({ appearance }).pipe(Command.asNoop),
      ),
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
      return screen(h).children(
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
    const scrollTo = model.jump
      ? { row: model.jump.row, id: model.jump.id }
      : resume > 0
        ? { row: resume + 1, id: article.visitId }
        : null;
    const position = paragraphPlace(article, model.line);
    const opened = openBlocks(model);
    const lastOpened = opened.at(-1);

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
        });
      }
      return articleFoot(h, {
        article,
        busy: model.busy,
        problem: model.open === null ? model.problem : null,
      });
    };

    return screen(h).children(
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
      }),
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
          list.list(h.scroll.style({ flex: 1 })).children(
            ...list.items.map((at) =>
              list
                .item({
                  element: h.view
                    .key(keys[at] ?? "foot")
                    .style({ paddingHorizontal: 23 }),
                  index: at,
                })
                .children(row(at)),
            ),
          ),
      }),
      opened.length > 0 &&
        passageSheet(h, {
          article,
          blocks: opened,
          canExtend:
            lastOpened !== undefined &&
            textBlocks(article).some(
              (block) => block.index === lastOpened.index + 1,
            ),
          selection: opened.map((block) => block.text).join("\n\n"),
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
      model.panel === "style" &&
        panel(h, {
          title: "Reading style",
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
    CopyLink.layer,
  ),
);
