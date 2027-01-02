import { Schema } from "effect";
import { Route } from "effect/ui";

const articleId = { articleId: Schema.String };

export const passageSearch = {
  quote: Schema.optionalKey(Schema.String),
  unit: Schema.optionalKey(Schema.Finite),
  paragraph: Schema.optionalKey(Schema.Finite),
  note: Schema.optionalKey(Schema.String),
  answer: Schema.optionalKey(Schema.String),
};

export const AppRoute = Route.union({
  Runtime: Route.make("/"),
  Build: Route.make("/build"),
  Server: Route.make("/server"),
  SignIn: Route.make("/sign-in"),
  GuestLibrary: Route.make("/library"),
  GuestReader: Route.make("/reader"),
  Shelves: Route.make("/shelves"),
  Downloads: Route.make("/downloads"),
  AddLink: Route.make("/add"),
  Article: Route.make("/article/:articleId", {
    params: articleId,
    search: passageSearch,
  }),
  ArticleAsk: Route.make("/article/:articleId/ask", { params: articleId }),
  ArticleMargin: Route.make("/article/:articleId/margin", {
    params: articleId,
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
  ReadingRoom: Route.make("/reading-room"),
  Dictionary: Route.make("/dictionary"),
  Sources: Route.make("/sources"),
  Settings: Route.make("/settings"),
});
