import { Native } from "@effect/ui-native";
import { Dimensions, Modal, Stack } from "@effect/ui-native/kit";
import { Schema } from "effect";
import { Command, Router, RouterStack, UiSchema } from "effect/ui";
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
import { ReadingRoomScreen } from "../features/room/ReadingRoomScreen";
import { DictionaryScreen } from "../features/room/DictionaryScreen";
import { SourcesScreen } from "../features/settings/SourcesScreen";
import { SettingsScreen } from "../features/settings/SettingsScreen";
import { AppRoute } from "./Routes";
import type { Downloads } from "../downloads/Downloads";
import { DownloadsScreen } from "../features/downloads/DownloadsScreen";
import { ServerScreen } from "./ServerScreen";
import type { CheckServer, SelectServer } from "./ServerSelection";
import type { RetrySavedServer, SavedServerHost } from "./SavedServerHost";
import { SignInRoute } from "./SignInRoute";
import { LoadTheme, theme, ThemeName, themeChanges } from "../ui/theme";

const Message = UiSchema.TaggedEnum({
  Navigated: { navigation: RouterStack.Navigation(AppRoute) },
  Resized: { wide: Schema.Boolean },
  Themed: { theme: ThemeName },
  SheetClosed: {},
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
];

const readableWidth = 720;

const fullWidthRoutes: ReadonlyArray<string> = [
  "Build",
  "Server",
  "SignIn",
  "GuestLibrary",
  "GuestReader",
];

export const AppRoot = Native.component({
  name: "AppRoot",
  props: Schema.Struct({ stack: RouterStack.Stack(AppRoute) }),
  model: Schema.Struct({
    stack: RouterStack.Stack(AppRoute),
    wide: Schema.Boolean,
    theme: ThemeName,
    looks: Schema.Record(Schema.String, ThemeName),
  }),
  message: Message,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      stack: $.props.stack,
      wide: false,
      theme: "auto",
      looks: {},
    }).run(LoadTheme.make().pipe(Command.asNoop)),
  update: {
    Navigated: ($, { navigation }) =>
      $.evolve({
        stack: RouterStack.follow(AppRoute, $.model.stack, navigation),
      }),
    Resized: ($, { wide }) => $.evolve({ wide }),
    SheetClosed: ($) => $.run(Router.Back.make().pipe(Command.asNoop)),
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
      Message.Resized({ wide: window.width >= 700 && window.height >= 600 }),
    ),
    themeChanges((name) => Message.Themed({ theme: name })),
  ],
  view: (h, { stack: entries, wide, theme: chosen, looks }) => {
    const top = entries[entries.length - 1];
    const presented =
      entries.length > 1 &&
      (top?.route._tag === "AddLink" || top?.route._tag === "Ask")
        ? top.route._tag
        : null;
    const [first, ...rest] = entries;
    const shown: typeof entries =
      presented === null ? entries : [first, ...rest.slice(0, -1)];
    const stack = Stack(h, {
      entries: shown,
      screen: (
        screen,
        entry,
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
          Runtime: () => DeskScreen(screen, { key: "desk", props: { active } }),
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
            ShelvesScreen(screen, { key: "shelves", props: { canGoBack } }),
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
        const below = entries.slice(0, entries.indexOf(entry) + 1);
        const current =
          below
            .filter((item) => tabs.some(({ tag }) => tag === item.route._tag))
            .at(-1)?.route._tag ?? "Runtime";
        const tabbed = !barless.includes(entry.route._tag);
        return screen.view
          .style({
            flex: 1,
            backgroundColor: theme.page,
            flexDirection: tabbed && wide ? "row-reverse" : "column",
          })
          .children(
            screen.view.style({ flex: 1 }).children(column),
            tabbed &&
              TabBar(screen, {
                key: "tabs",
                props: {
                  current,
                  route: entry.route._tag,
                  depth: below.length - 1,
                  sidebar: wide,
                  theme: chosen,
                },
              }),
          );
      },
    });
    return h.view.style({ flex: 1 }).children(
      stack,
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
                    ...(top?.route._tag === "AddLink" ? top.route.search : {}),
                    canGoBack: true,
                  },
                }),
          ),
        ),
    );
  },
});
