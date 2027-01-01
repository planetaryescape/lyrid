import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { ReadingAppearance } from "../../reader/appearance/ReadingAppearance";
import { AccountStatus } from "../../account/AccountApi";
import { ArticleNote, Change, LoadedArticle, Mark } from "./ArticleData";

export const ArticleDestination = Schema.Literals([
  "ask",
  "margin",
  "reflect",
  "share",
  "listen",
  "sign-in",
  "downloads",
]);

const Outcome = Schema.Union([
  Schema.TaggedStruct("Loaded", {
    article: LoadedArticle,
    downloaded: Schema.Boolean,
    drafts: Schema.Record(Schema.String, Schema.String),
  }),
  Schema.TaggedStruct("Locked", {}),
  Schema.TaggedStruct("Missing", {}),
  Schema.TaggedStruct("Unavailable", { status: AccountStatus }),
  Schema.TaggedStruct("Failed", { message: Schema.String }),
]);

const ChangeResult = Schema.Struct({
  change: Change,
  problem: Schema.NullOr(Schema.String),
  marks: Schema.NullOr(Schema.Array(Mark)),
  notes: Schema.NullOr(Schema.Array(ArticleNote)),
});

export const Message = UiSchema.TaggedEnum({
  Back: {},
  Retry: {},
  Answered: { outcome: Outcome },
  Scrolled: {
    first: Schema.Finite,
    last: Schema.Finite,
    atEnd: Schema.Boolean,
    scrolling: Schema.Boolean,
  },
  Saved: { ok: Schema.Boolean },
  Returned: {},
  Reloaded: {
    unitIndex: Schema.NullOr(Schema.Finite),
    marks: Schema.NullOr(Schema.Array(Mark)),
    notes: Schema.NullOr(Schema.Array(ArticleNote)),
  },
  Go: { to: ArticleDestination },
  Turned: { unitIndex: Schema.Finite },
  Opened: { index: Schema.Finite },
  Closed: {},
  Unlock: {},
  Download: { keep: Schema.Boolean },
  Downloaded: { keep: Schema.Boolean, problem: Schema.NullOr(Schema.String) },
  DraftKept: { ok: Schema.Boolean },
  Typed: { words: Schema.String },
  Highlight: {},
  Clear: {},
  SaveNote: {},
  ToggleLove: {},
  Finish: {},
  ToggleArchive: {},
  Changed: { result: ChangeResult },
  ShowAppearance: { open: Schema.Boolean },
  AppearancePicked: { appearance: ReadingAppearance },
  AppearanceObserved: { appearance: ReadingAppearance },
  SchemeChanged: { scheme: Schema.Literals(["light", "dark"]) },
  Link: { url: Schema.String },
});
export type Message = typeof Message.Type;
