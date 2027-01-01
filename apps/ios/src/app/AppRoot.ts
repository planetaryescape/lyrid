import { Native } from "@effect/ui-native";
import { Stack } from "@effect/ui-native/kit";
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
});

export const AppRoot = Native.component({
  name: "AppRoot",
  props: Schema.Struct({ stack: RouterStack.Stack(AppRoute) }),
  model: RouterStack.Stack(AppRoute),
  message: Message,
  restore: false,
}).make({
  init: ($) => $.props.stack,
  update: {
    Navigated: ($, { navigation }) =>
      $.set(RouterStack.follow(AppRoute, $.model, navigation)),
  },
  subscriptions: ({ model }) => [
    RouterStack.subscription(AppRoute, model, (navigation) =>
      Message.Navigated({ navigation }),
    ),
  ],
  view: (h, entries) =>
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
              props: { articleId, canGoBack },
            }),
          ArticleAsk: ({ params: { articleId } }) =>
            ArticleAskScreen(screen, {
              key: `articleAsk-${articleId}`,
              props: { articleId, canGoBack },
            }),
          ArticleMargin: ({ params: { articleId } }) =>
            ArticleMarginScreen(screen, {
              key: `articleMargin-${articleId}`,
              props: { articleId, canGoBack },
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
            NotesScreen(screen, { key: "notes", props: { canGoBack } }),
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
            SourcesScreen(screen, { key: "sources", props: { canGoBack } }),
          Settings: () =>
            SettingsScreen(screen, { key: "settings", props: { canGoBack } }),
        });
        return tabs.some(({ tag }) => tag === entry.route._tag)
          ? screen.view.style({ flex: 1, backgroundColor: "#f6f3ec" }).children(
              screen.view.style({ flex: 1 }).children(view),
              TabBar(screen, {
                key: "tabs",
                props: { current: entry.route._tag },
              }),
            )
          : view;
      },
    }),
});
