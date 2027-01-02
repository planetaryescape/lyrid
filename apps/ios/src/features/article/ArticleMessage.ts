import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { ReadingAppearance } from "../../reader/appearance/ReadingAppearance";
import { AccountStatus } from "../../account/AccountApi";
import { ThemeName } from "../../ui/theme";
import {
  Answer,
  ArticleNote,
  Change,
  LoadedArticle,
  Mark,
  MarkKind,
  Remark,
  Thread,
} from "./ArticleData";
import { Prompts } from "./ArticlePrompts";

export const ArticleDestination = Schema.Literals([
  "ask",
  "margin",
  "share",
  "listen",
  "sign-in",
  "downloads",
]);

export const ArticlePanelName = Schema.Literals([
  "none",
  "map",
  "style",
  "chapters",
  "delete",
  "shortcuts",
]);

const Closing = Schema.Struct({
  prompts: Schema.NullOr(Prompts),
  response: Schema.String,
  rating: Schema.NullOr(Schema.Finite),
  tags: Schema.Array(Schema.String),
  note: Schema.String,
});

const Outcome = Schema.Union([
  Schema.TaggedStruct("Loaded", {
    article: LoadedArticle,
    downloaded: Schema.Boolean,
    drafts: Schema.Record(Schema.String, Schema.String),
    noteKeys: Schema.Record(Schema.String, Schema.String),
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
  queued: Schema.optionalKey(Schema.Boolean),
  localMarks: Schema.optionalKey(Schema.Array(Mark)),
  localNotes: Schema.optionalKey(Schema.Array(ArticleNote)),
});

export const Message = UiSchema.TaggedEnum({
  ArrivalFaded: {},
  Back: {},
  Retry: {},
  Replaced: {},
  ReloadClosing: {},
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
    threads: Schema.NullOr(Schema.Array(Thread)),
  },
  Go: { to: ArticleDestination },
  Turned: { unitIndex: Schema.Finite },
  Opened: {
    index: Schema.Finite,
    text: Schema.optionalKey(Schema.String),
    through: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  },
  SelectionChanged: {
    paragraphIndex: Schema.Finite,
    start: Schema.Finite,
    length: Schema.Finite,
  },
  SelectionCleared: {},
  ExtendSelection: {},
  KeyPressed: { key: Schema.String },
  KeyFocusLost: {},
  SelectionMarked: { kind: MarkKind, color: Schema.String },
  SelectionRemoved: { kind: MarkKind },
  SelectionDefine: {},
  SelectionAsk: {},
  Closed: {},
  Extend: { through: Schema.NullOr(Schema.Finite) },
  Unlock: {},
  Download: { keep: Schema.Boolean },
  Downloaded: { keep: Schema.Boolean, problem: Schema.NullOr(Schema.String) },
  DraftKept: { ok: Schema.Boolean },
  Typed: { words: Schema.String },
  Highlight: { on: Schema.Boolean },
  Underline: {},
  RemoveUnderlineConfirmed: { confirmed: Schema.Boolean },
  SaveNote: {},
  ToggleLove: {},
  ToggleSaved: {},
  ToggleDone: {},
  ToggleArchive: {},
  Changed: { result: ChangeResult },
  Asking: { question: Schema.String },
  Ask: { mode: Answer.fields.mode },
  Asked: {
    key: Schema.String,
    answer: Schema.NullOr(Answer),
    problem: Schema.NullOr(Schema.String),
  },
  Show: { panel: ArticlePanelName },
  WentBack: {},
  Define: {},
  FollowUp: {},
  Deleted: {},
  MoreNotes: {},
  ReplaceNotes: {},
  ReplaceAnswered: { confirmed: Schema.Boolean },
  ArchiveConfirmed: { confirmed: Schema.Boolean },
  NotesWritten: {
    remarks: Schema.NullOr(Schema.Array(Remark)),
    notice: Schema.NullOr(Schema.String),
  },
  NoticeDismissed: {},
  ClosingLoaded: { loaded: Schema.NullOr(Closing) },
  PromptsSuggested: { prompts: Schema.NullOr(Prompts) },
  AnswerWritten: { words: Schema.String },
  NoteWritten: { words: Schema.String },
  Rated: { value: Schema.Finite },
  Tagged: { tag: Schema.String },
  ClosingSaved: {
    target: Schema.Literals(["answer", "rating"]),
    problem: Schema.NullOr(Schema.String),
  },
  Jumped: { row: Schema.Finite },
  MapSearched: { query: Schema.String },
  MapFiltered: { marked: Schema.Boolean },
  Copy: { text: Schema.String },
  CopyLink: {},
  SharePassage: { text: Schema.String },
  ShareArticle: {},
  Sent: { problem: Schema.NullOr(Schema.String) },
  AppearancePicked: { appearance: ReadingAppearance },
  AppearanceObserved: { appearance: ReadingAppearance },
  Link: { url: Schema.String },
  Themed: { theme: ThemeName },
});
export type Message = typeof Message.Type;
