import { Native } from "@effect/ui-native";
import { AppState, Dimensions, Modal, Stack } from "@effect/ui-native/kit";
import { Effect, Layer, Schema } from "effect";
import { Command, Component, Router, RouterStack, UiSchema } from "effect/ui";
import type { SaveGuestText } from "../intake/AddTextCommand";
import type { ReadingLibrary } from "../library/ReadingLibrary";
import type {
  LoadGuestLibrary,
  OpenGuestStory,
} from "../reader/GuestLibraryCommand";
import type { LoadGuestDocument } from "../reader/GuestReaderCommand";
import type {
  LoadMarginNote,
  SaveMarginNote,
  SetParagraphHighlight,
} from "../reader/MarginNoteCommand";
import { GuestLibraryRoute } from "./GuestLibraryRoute";
import { GuestReaderRoute } from "./GuestReaderRoute";
import type { GuestReadingHost, SelectGuestStory } from "./GuestReadingHost";
import type { AccountSessionHost } from "./AccountSessionHost";
import { BuildScreen } from "./BuildScreen";
import type { AccountApi } from "../account/AccountApi";
import type { DocumentUpload } from "../library/DocumentUpload";
import { DeskScreen } from "../features/desk/DeskScreen";
import { TabBar, tabs } from "../features/TabBar";
import { ShelvesScreen } from "../features/library/ShelvesScreen";
import { AddLinkScreen } from "../features/library/AddLinkScreen";
import { ArticleScreen } from "../features/article/ArticleScreen";
import { ArticleAskScreen } from "../features/article/ArticleAskScreen";
import { ArticleMarginScreen } from "../features/article/ArticleMarginScreen";
import { ArticleReflectScreen } from "../features/article/ArticleReflectScreen";
import { ArticleShareScreen } from "../features/article/ArticleShareScreen";
import { ArticleListenScreen } from "../features/article/ArticleListenScreen";
import { AskScreen } from "../features/ask/AskScreen";
import { NotesScreen } from "../features/notes/NotesScreen";
import { NoteScreen } from "../features/notes/NoteScreen";
import { IdeasScreen } from "../features/notes/IdeasScreen";
import { BibleScreen } from "../features/bible/BibleScreen";
import { DeepStudyHelpScreen } from "../features/help/DeepStudyHelpScreen";
import { ReadingRoomScreen } from "../features/room/ReadingRoomScreen";
import { DictionaryScreen } from "../features/room/DictionaryScreen";
import { ReadingDisplayScreen } from "../features/display/ReadingDisplayScreen";
import {
  StartDiagnostics,
  recordMemoryWarning,
  recordScenePhase,
} from "../features/diagnostics/ReaderDiagnostics";
import { SourcesScreen } from "../features/settings/SourcesScreen";
import { SettingsScreen } from "../features/settings/SettingsScreen";
import { AppRoute } from "./Routes";
import type { Downloads } from "../downloads/Downloads";
import { DownloadsScreen } from "../features/downloads/DownloadsScreen";
import { ServerScreen } from "./ServerScreen";
import type { CheckServer, SelectServer } from "./ServerSelection";
import type { RetrySavedServer, SavedServerHost } from "./SavedServerHost";
import { SignInRoute } from "./SignInRoute";
import {
  LoadTheme,
  currentTheme,
  theme,
  ThemeName,
  themeChanges,
} from "../ui/theme";
import { Insets, insets, refreshInsets } from "../ui/insets";
import { watchAccountKey } from "./AccountWatch";
import { ApplyEntry, Entry, entrySubscription } from "./Entrypoints";

const TabRoute = Schema.Literals(["Runtime", "Shelves", "Notes"]);
type TabRoute = typeof TabRoute.Type;
const isTabRoute = Schema.is(TabRoute);
const fill = {
  position: "absolute",
  top: 0,
  left: 0,
  right: 0,
  bottom: 0,
} as const;

export const Message = UiSchema.TaggedEnum({
  Navigated: { navigation: RouterStack.Navigation(AppRoute) },
  Resized: { wide: Schema.Boolean, fontScale: Schema.Finite },
  Themed: { theme: ThemeName },
  AccountChanged: {
    account: Schema.NullOr(Schema.String),
    bound: Schema.Boolean,
  },
  ResetDone: {},
  SheetClosed: {},
  Entry: { entry: Entry },
  ScenePhaseChanged: {
    phase: Schema.Literals(["active", "background", "inactive", "unknown"]),
  },
  MemoryWarning: {},
});

const barless: ReadonlyArray<string> = [
  "Build",
  "Server",
  "SignIn",
  "GuestReader",
  "AddLink",
  "Article",
  "ArticleAsk",
  "ArticleMargin",
  "ArticleReflect",
  "ArticleShare",
  "ArticleListen",
  "Ask",
  "StudyHelp",
  "Display",
];

const readableWidth = 720;

const fullWidthRoutes: ReadonlyArray<string> = [
  "Build",
  "Server",
  "SignIn",
  "GuestLibrary",
  "GuestReader",
];

const rootTabOf = (
  stack: ReadonlyArray<{ readonly route: { readonly _tag: string } }>,
): TabRoute | null => {
  const tag = stack[0]?.route._tag;
  return tag !== undefined && isTabRoute(tag) ? tag : null;
};

class ResetStack extends Command.Service<ResetStack>()("App.resetStack", {
  args: { depth: Schema.Finite },
  success: Message.cases.ResetDone,
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Router.Router,
      (router) =>
        ({ depth }) =>
          Effect.gen(function* () {
            for (let left = depth; left > 0; left -= 1) yield* router.back;
            return Message.ResetDone();
          }),
    ),
  );
}

const RootView = Native.component({
  name: "AppRoot",
  props: Schema.Struct({ stack: RouterStack.Stack(AppRoute) }),
  model: Schema.Struct({
    stack: RouterStack.Stack(AppRoute),
    wide: Schema.Boolean,
    fontScale: Schema.Finite,
    theme: ThemeName,
    looks: Schema.Record(Schema.String, ThemeName),
    insets: Insets,
    visited: Schema.Array(TabRoute),
    incarnation: Schema.Int,
    account: Schema.NullOr(Schema.String),
    accountKnown: Schema.Boolean,
    resetting: Schema.Boolean,
  }),
  message: Message,
  restore: false,
}).make({
  init: ($) => {
    const initial = rootTabOf($.props.stack);
    return $.set({
      stack: $.props.stack,
      wide: false,
      fontScale: 1,
      theme: currentTheme(),
      looks: {},
      insets: insets(),
      visited: initial === null ? [] : [initial],
      incarnation: 0,
      account: null,
      accountKnown: false,
      resetting: false,
    })
      .run(LoadTheme.make().pipe(Command.asNoop))
      .run(StartDiagnostics.make().pipe(Command.asNoop));
  },
  update: {
    Navigated: ($, { navigation }) => {
      const stack = RouterStack.follow(AppRoute, $.model.stack, navigation);
      const tag = rootTabOf(stack);
      const visited =
        tag === null || $.model.visited.includes(tag)
          ? $.model.visited
          : [...$.model.visited, tag];
      return $.evolve({ stack, visited });
    },
    Resized: ($, { wide, fontScale }) =>
      $.evolve({ wide, fontScale, insets: refreshInsets() }),
    SheetClosed: ($) => $.run(Router.Back.make().pipe(Command.asNoop)),
    AccountChanged: ($, { account, bound }) => {
      const reset = () => {
        const tag = rootTabOf($.model.stack);
        const topTag = $.model.stack[$.model.stack.length - 1]?.route._tag;
        const keepStack =
          topTag === "SignIn" || topTag === "Server" || topTag === "Settings";
        const depth = keepStack ? 0 : Math.max(0, $.model.stack.length - 1);
        const next = $.evolve({
          account,
          accountKnown: true,
          visited: tag === null ? [] : [tag],
          incarnation: $.model.incarnation + 1,
          ...(depth > 0 ? { resetting: true } : {}),
        });
        return depth > 0 ? next.run(ResetStack.make({ depth })) : next;
      };
      if (!bound) {
        if (!$.model.accountKnown) return $;
        return $.model.account === null ? $ : reset();
      }
      if (!$.model.accountKnown) {
        return $.evolve({ account, accountKnown: true });
      }
      return $.model.account === account ? $ : reset();
    },
    ResetDone: ($) => $.evolve({ resetting: false }),
    Entry: ($, { entry }) =>
      $.run(ApplyEntry.make({ entry }).pipe(Command.asNoop)),
    ScenePhaseChanged: ($, { phase }) => {
      recordScenePhase(phase);
      return $;
    },
    MemoryWarning: ($) => {
      recordMemoryWarning();
      return $;
    },
    Themed: ($, { theme: next }) =>
      next === $.model.theme
        ? $
        : $.evolve({
            theme: next,
            looks: Object.fromEntries(
              $.model.stack.map((entry, at) => [
                entry.id,
                at === $.model.stack.length - 1
                  ? ($.model.looks[entry.id] ?? $.model.theme)
                  : next,
              ]),
            ),
          }),
  },
  subscriptions: ({ model }) => [
    RouterStack.subscription(AppRoute, model.stack, (navigation) =>
      Message.Navigated({ navigation }),
    ),
    Dimensions.onChange(({ window }) =>
      Message.Resized({
        wide: window.width >= 700 && window.height >= 600,
        fontScale: window.fontScale,
      }),
    ),
    themeChanges((name) => Message.Themed({ theme: name })),
    watchAccountKey("app-account", (change) =>
      Message.AccountChanged({ account: change.account, bound: change.bound }),
    ),
    entrySubscription((entry) => Message.Entry({ entry })),
    AppState.onChange((phase) => Message.ScenePhaseChanged({ phase })),
    AppState.onMemoryWarning(() => Message.MemoryWarning()),
  ],
  view: (
    h,
    {
      stack: entries,
      wide,
      theme: chosen,
      looks,
      visited,
      incarnation,
      resetting,
    },
  ) => {
    if (resetting) {
      return h.view.style({ flex: 1, backgroundColor: theme.page });
    }
    const top = entries[entries.length - 1];
    const presented =
      entries.length > 1 &&
      (top?.route._tag === "AddLink" || top?.route._tag === "Ask")
        ? top.route._tag
        : null;
    const [first, ...rest] = entries;
    const shown: typeof entries =
      presented === null ? entries : [first, ...rest.slice(0, -1)];
    const rootTag = rootTabOf(entries);
    const rootRoute = entries[0]?.route;
    const rootMinutes =
      rootRoute?._tag === "Runtime" ? rootRoute.search.minutes : undefined;
    const pageEntry = shown[shown.length - 1] ?? first;
    const stackEntries =
      rootTag === null || first === undefined
        ? shown
        : shown.filter((entry) => entry.id !== first.id);
    const tabVisible = rootTag !== null && stackEntries.length === 0;
    const tabActive = tabVisible && presented === null;
    const pageTag = pageEntry?.route._tag ?? "Runtime";
    const tabbed = pageEntry !== undefined && !barless.includes(pageTag);
    const sidebar = wide && tabbed;
    const below =
      pageEntry === undefined
        ? entries
        : entries.slice(0, entries.indexOf(pageEntry) + 1);
    const current =
      below
        .filter((item) => tabs.some(({ tag }) => tag === item.route._tag))
        .at(-1)?.route._tag ?? "Runtime";
    const depth = Math.max(0, below.length - 1);
    const drawEntry = (
      screen: Native.H<never>,
      entry: (typeof entries)[number],
    ): Native.NoTextInput<
      never,
      | Router.Push
      | Router.Replace
      | Router.Back
      | AccountApi
      | Downloads
      | DocumentUpload
      | CheckServer
      | SelectServer
      | SavedServerHost
      | RetrySavedServer
      | AccountSessionHost
      | GuestReadingHost
      | SelectGuestStory
      | Router.Router
      | ReadingLibrary
      | LoadGuestLibrary
      | OpenGuestStory
      | SaveGuestText
      | LoadGuestDocument
      | LoadMarginNote
      | SaveMarginNote
      | SetParagraphHighlight
      | Router.Retry
    > => {
      const canGoBack = entries[0].id !== entry.id;
      const active = entries[entries.length - 1]?.id === entry.id;
      const view = AppRoute.match(entry.route, {
        Runtime: ({ search }) =>
          DeskScreen(screen, {
            key: "desk",
            props: {
              active,
              ...(search.minutes === undefined
                ? {}
                : { minutes: search.minutes }),
            },
          }),
        Build: () => BuildScreen(screen, { key: "build" }),
        Server: ({ search }) =>
          ServerScreen(screen, {
            key: "server",
            props: { canGoBack, toSignIn: search.signIn === true },
          }),
        SignIn: () =>
          SignInRoute(screen, { key: "sign-in", props: { canGoBack } }),
        GuestLibrary: () =>
          GuestLibraryRoute(screen, {
            key: "guest-library-route",
            props: { canGoBack, active },
          }),
        GuestReader: () =>
          GuestReaderRoute(screen, {
            key: "guest-reader-route",
            props: { canGoBack, active },
          }),
        Shelves: () =>
          ShelvesScreen(screen, {
            key: "shelves",
            props: { canGoBack, active },
          }),
        Downloads: () =>
          DownloadsScreen(screen, {
            key: "downloads",
            props: { canGoBack, active },
          }),
        AddLink: ({ search }) =>
          AddLinkScreen(screen, {
            key: "addLink",
            props: { ...search, canGoBack },
          }),
        Article: ({ params: { articleId }, search }) =>
          ArticleScreen(screen, {
            key: `article-${articleId}`,
            props: { ...search, articleId, canGoBack, active },
          }),
        ArticleAsk: ({ params: { articleId }, search }) =>
          ArticleAskScreen(screen, {
            key: `articleAsk-${articleId}`,
            props: { ...search, articleId, canGoBack },
          }),
        ArticleMargin: ({ params: { articleId }, search }) =>
          ArticleMarginScreen(screen, {
            key: `articleMargin-${articleId}`,
            props: { ...search, articleId, canGoBack, active },
          }),
        ArticleReflect: ({ params: { articleId } }) =>
          ArticleReflectScreen(screen, {
            key: `articleReflect-${articleId}`,
            props: { articleId, canGoBack },
          }),
        ArticleShare: ({ params: { articleId } }) =>
          ArticleShareScreen(screen, {
            key: `articleShare-${articleId}`,
            props: { articleId, canGoBack },
          }),
        ArticleListen: ({ params: { articleId } }) =>
          ArticleListenScreen(screen, {
            key: `articleListen-${articleId}`,
            props: { articleId, canGoBack },
          }),
        Ask: () => AskScreen(screen, { key: "ask", props: { canGoBack } }),
        Notes: () =>
          NotesScreen(screen, { key: "notes", props: { canGoBack, active } }),
        Note: ({ params: { noteId } }) =>
          NoteScreen(screen, {
            key: `note-${noteId}`,
            props: { noteId, canGoBack },
          }),
        Ideas: () =>
          IdeasScreen(screen, { key: "ideas", props: { canGoBack } }),
        Bible: () =>
          BibleScreen(screen, { key: "bible", props: { canGoBack } }),
        StudyHelp: () =>
          DeepStudyHelpScreen(screen, {
            key: "study-help",
            props: { canGoBack },
          }),
        ReadingRoom: () =>
          ReadingRoomScreen(screen, {
            key: "readingRoom",
            props: { canGoBack },
          }),
        Dictionary: () =>
          DictionaryScreen(screen, {
            key: "dictionary",
            props: { canGoBack },
          }),
        Display: () =>
          ReadingDisplayScreen(screen, {
            key: "display",
            props: { canGoBack, active },
          }),
        Sources: () =>
          SourcesScreen(screen, {
            key: "sources",
            props: { canGoBack, active },
          }),
        Settings: () =>
          SettingsScreen(screen, {
            key: "settings",
            props: { canGoBack, active },
          }),
      });
      const column = screen.view
        .key(looks[entry.id] ?? "auto")
        .style(
          wide && !fullWidthRoutes.includes(entry.route._tag)
            ? {
                flex: 1,
                width: "100%",
                maxWidth: readableWidth,
                alignSelf: "center",
              }
            : { flex: 1 },
        )
        .children(view);
      return screen.view
        .style({ flex: 1, backgroundColor: theme.page })
        .children(screen.view.style({ flex: 1 }).children(column));
    };
    const tabLayer = (tag: TabRoute) => {
      const active = tabActive && rootTag === tag;
      const tabScreen = () => {
        if (tag === "Runtime") {
          return DeskScreen(h, {
            key: "desk",
            props: {
              active,
              ...(rootMinutes === undefined ? {} : { minutes: rootMinutes }),
            },
          });
        }
        if (tag === "Shelves") {
          return ShelvesScreen(h, {
            key: "shelves",
            props: { canGoBack: false, active },
          });
        }
        return NotesScreen(h, {
          key: "notes",
          props: { canGoBack: false, active },
        });
      };
      return h.view
        .key(`tab-${tag}-${incarnation}`)
        .prop("pointerEvents", active ? "auto" : "none")
        .prop(
          "importantForAccessibility",
          active ? "auto" : "no-hide-descendants",
        )
        .prop("accessibilityElementsHidden", !active)
        .style({
          ...fill,
          alignItems: wide ? "center" : "stretch",
          opacity: active ? 1 : 0,
        })
        .children(
          h.view
            .style({
              height: "100%",
              width: "100%",
              ...(wide ? { maxWidth: readableWidth } : {}),
            })
            .children(tabScreen()),
        );
    };
    const content = h.view.style({ flex: 1 }).children(
      h.view
        .key("stack")
        .style({ flex: 1 })
        .children(Stack(h, { entries: stackEntries, screen: drawEntry })),
      h.view
        .key("tab-host")
        .prop("pointerEvents", tabVisible ? "auto" : "none")
        .prop(
          "importantForAccessibility",
          tabVisible ? "auto" : "no-hide-descendants",
        )
        .prop("accessibilityElementsHidden", !tabVisible)
        .style({ ...fill, opacity: tabVisible ? 1 : 0 })
        .children(...visited.map((tag) => tabLayer(tag))),
    );
    return h.view
      .style({
        flex: 1,
        backgroundColor: theme.page,
        flexDirection: sidebar ? "row-reverse" : "column",
      })
      .children(
        content,
        tabbed &&
          TabBar(h, {
            key: "tabs",
            props: {
              current,
              route: pageTag,
              depth,
              sidebar,
              theme: chosen,
            },
          }),
        presented !== null &&
          Modal(h, {
            presentationStyle: "pageSheet",
            animationType: "slide",
            allowSwipeDismissal: presented === "Ask",
            onRequestClose: Message.SheetClosed(),
          }).children(
            h.view.style({ flex: 1, backgroundColor: theme.page }).children(
              presented === "Ask"
                ? AskScreen(h, { key: "askSheet", props: { canGoBack: true } })
                : AddLinkScreen(h, {
                    key: "addLinkSheet",
                    props: {
                      ...(top?.route._tag === "AddLink"
                        ? top.route.search
                        : {}),
                      canGoBack: true,
                    },
                  }),
            ),
          ),
      );
  },
});

export const AppRoot = Component.provide(
  RootView,
  Layer.merge(ResetStack.layer, ApplyEntry.layer),
);
