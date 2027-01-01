import { Native } from "@effect/ui-native";
import { Dimensions, Stack } from "@effect/ui-native/kit";
import { Schema } from "effect";
import { type Router, RouterStack, UiSchema } from "effect/ui";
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

const Message = UiSchema.TaggedEnum({
  Navigated: { navigation: RouterStack.Navigation(AppRoute) },
  Resized: { wide: Schema.Boolean },
});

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
  }),
  message: Message,
  restore: false,
}).make({
  init: ($) => ({ stack: $.props.stack, wide: false }),
  update: {
    Navigated: ($, { navigation }) =>
      $.evolve({
        stack: RouterStack.follow(AppRoute, $.model.stack, navigation),
      }),
    Resized: ($, { wide }) => $.evolve({ wide }),
  },
  subscriptions: ({ model }) => [
    RouterStack.subscription(AppRoute, model.stack, (navigation) =>
      Message.Navigated({ navigation }),
    ),
    Dimensions.onChange(({ window }) =>
      Message.Resized({ wide: window.width >= 700 && window.height >= 600 }),
    ),
  ],
  view: (h, { stack: entries, wide }) =>
    Stack(h, {
      entries,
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
          Server: () =>
            ServerScreen(screen, { key: "server", props: { canGoBack } }),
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
          AddLink: () =>
            AddLinkScreen(screen, { key: "addLink", props: { canGoBack } }),
          Article: ({ params: { articleId } }) =>
            ArticleScreen(screen, {
              key: `article-${articleId}`,
              props: { articleId, canGoBack, active },
            }),
          ArticleAsk: ({ params: { articleId } }) =>
            ArticleAskScreen(screen, {
              key: `articleAsk-${articleId}`,
              props: { articleId, canGoBack },
            }),
          ArticleMargin: ({ params: { articleId } }) =>
            ArticleMarginScreen(screen, {
              key: `articleMargin-${articleId}`,
              props: { articleId, canGoBack, active },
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
        const tabbed = tabs.some(({ tag }) => tag === entry.route._tag);
        return screen.view
          .style({
            flex: 1,
            backgroundColor: "#f6f3ec",
            flexDirection: tabbed && wide ? "row-reverse" : "column",
          })
          .children(
            screen.view.style({ flex: 1 }).children(column),
            tabbed &&
              TabBar(screen, {
                key: "tabs",
                props: { current: entry.route._tag, sidebar: wide },
              }),
          );
      },
    }),
});
