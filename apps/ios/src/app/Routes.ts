import { Schema } from "effect";
import { Route } from "effect/ui";

const articleId = { articleId: Schema.String };

export const DeskMinutes = Schema.Literals([5, 10, 20, 30]);

export const passageSearch = {
  quote: Schema.optionalKey(Schema.String),
  unit: Schema.optionalKey(Schema.Finite),
  paragraph: Schema.optionalKey(Schema.Finite),
  note: Schema.optionalKey(Schema.String),
  answer: Schema.optionalKey(Schema.String),
};

export const AppRoute = Route.union({
  Runtime: Route.make("/", {
    search: { minutes: Schema.optionalKey(DeskMinutes) },
  }),
  Build: Route.make("/build"),
  Server: Route.make("/server", {
    search: { signIn: Schema.optionalKey(Schema.Boolean) },
  }),
  SignIn: Route.make("/sign-in"),
  GuestLibrary: Route.make("/library"),
  GuestReader: Route.make("/reader"),
  Shelves: Route.make("/shelves"),
  Downloads: Route.make("/downloads"),
  AddLink: Route.make("/add", {
    search: { articleId: Schema.optionalKey(Schema.String) },
  }),
  Article: Route.make("/article/:articleId", {
    params: articleId,
    search: passageSearch,
  }),
  ArticleAsk: Route.make("/article/:articleId/ask", {
    params: articleId,
    search: { thread: Schema.optionalKey(Schema.String) },
  }),
  ArticleMargin: Route.make("/article/:articleId/margin", {
    params: articleId,
    search: { unit: Schema.optionalKey(Schema.Finite) },
  }),
  ArticleReflect: Route.make("/article/:articleId/reflect", {
    params: articleId,
  }),
  ArticleShare: Route.make("/article/:articleId/share", { params: articleId }),
  ArticleListen: Route.make("/article/:articleId/listen", {
    params: articleId,
  }),
  Ask: Route.make("/ask"),
  Notes: Route.make("/notes"),
  Note: Route.make("/notes/:noteId", { params: { noteId: Schema.String } }),
  Ideas: Route.make("/ideas"),
  Bible: Route.make("/bible"),
  StudyHelp: Route.make("/help/deep-study"),
  ReadingRoom: Route.make("/reading-room"),
  Dictionary: Route.make("/dictionary"),
  Display: Route.make("/display"),
  Sources: Route.make("/sources"),
  Settings: Route.make("/settings"),
});
