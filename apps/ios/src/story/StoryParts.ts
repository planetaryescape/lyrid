import { Match, Schema, SchemaGetter } from "effect";
import {
  NonNegativeInt,
  ParagraphIndexKey,
  SwiftDate,
  SwiftInt,
  SwiftUrl,
  SwiftUuid,
  swiftOptionalKey,
  swiftSet,
  swiftUuidMap,
  UnixMillis,
} from "./SwiftPrimitives";

const LineLookBlockValue = Schema.TaggedUnion({
  body: {},
  heading: { level: SwiftInt },
  quote: {},
  item: { marker: Schema.String, depth: NonNegativeInt },
  code: {},
  caption: {},
  cell: {
    row: NonNegativeInt,
    column: NonNegativeInt,
    header: Schema.Boolean,
  },
});

export type LineLookBlock = typeof LineLookBlockValue.Type;

const SwiftLineLookBlockWire = Schema.Union([
  Schema.Struct({ body: Schema.Struct({}) }),
  Schema.Struct({ heading: Schema.Struct({ _0: SwiftInt }) }),
  Schema.Struct({ quote: Schema.Struct({}) }),
  Schema.Struct({
    item: Schema.Struct({ marker: Schema.String, depth: NonNegativeInt }),
  }),
  Schema.Struct({ code: Schema.Struct({}) }),
  Schema.Struct({ caption: Schema.Struct({}) }),
  Schema.Struct({
    cell: Schema.Struct({
      row: NonNegativeInt,
      column: NonNegativeInt,
      header: Schema.Boolean,
    }),
  }),
]);

type SwiftLineLookBlockWire = typeof SwiftLineLookBlockWire.Type;

/** Bidirectional codec for Swift SE-0295 `LineLook.Block` enum encoding. */
export const LineLookBlock = SwiftLineLookBlockWire.pipe(
  Schema.decodeTo(LineLookBlockValue, {
    decode: SchemaGetter.transform((wire: SwiftLineLookBlockWire) =>
      Match.value(wire).pipe(
        Match.when({ body: Match.defined }, () =>
          LineLookBlockValue.cases.body.make({}),
        ),
        Match.when({ heading: Match.defined }, ({ heading }) =>
          LineLookBlockValue.cases.heading.make({ level: heading._0 }),
        ),
        Match.when({ quote: Match.defined }, () =>
          LineLookBlockValue.cases.quote.make({}),
        ),
        Match.when({ item: Match.defined }, ({ item }) =>
          LineLookBlockValue.cases.item.make(item),
        ),
        Match.when({ code: Match.defined }, () =>
          LineLookBlockValue.cases.code.make({}),
        ),
        Match.when({ caption: Match.defined }, () =>
          LineLookBlockValue.cases.caption.make({}),
        ),
        Match.when({ cell: Match.defined }, ({ cell }) =>
          LineLookBlockValue.cases.cell.make(cell),
        ),
        Match.exhaustive,
      ),
    ),
    encode: SchemaGetter.transform(
      (block: LineLookBlock): SwiftLineLookBlockWire =>
        Match.value(block).pipe(
          Match.tagsExhaustive({
            body: () => ({ body: {} }),
            heading: ({ level }) => ({ heading: { _0: level } }),
            quote: () => ({ quote: {} }),
            item: ({ marker, depth }) => ({ item: { marker, depth } }),
            code: () => ({ code: {} }),
            caption: () => ({ caption: {} }),
            cell: ({ row, column, header }) => ({
              cell: { row, column, header },
            }),
          }),
        ),
    ),
  }),
);

export const LineLookStyle = Schema.Struct({
  bold: Schema.Boolean,
  italic: Schema.Boolean,
  code: Schema.Boolean,
  struck: Schema.Boolean,
  raised: Schema.Boolean,
  lowered: Schema.Boolean,
  link: swiftOptionalKey(Schema.String),
});
export interface LineLookStyle
  extends Schema.Schema.Type<typeof LineLookStyle> {}

export const LineLookSpan = Schema.Struct({
  start: NonNegativeInt,
  length: NonNegativeInt,
  style: LineLookStyle,
});
export interface LineLookSpan extends Schema.Schema.Type<typeof LineLookSpan> {}

export const LineLookPicture = Schema.Struct({
  url: SwiftUrl,
  words: Schema.String,
});
export interface LineLookPicture
  extends Schema.Schema.Type<typeof LineLookPicture> {}

export const LineLook = Schema.Struct({
  block: LineLookBlock,
  spans: Schema.Array(LineLookSpan),
  before: Schema.Array(LineLookPicture),
  after: Schema.Array(LineLookPicture),
});
export interface LineLook extends Schema.Schema.Type<typeof LineLook> {}

export const PassageInkPiece = Schema.Struct({
  paragraph: NonNegativeInt,
  offset: NonNegativeInt,
  length: NonNegativeInt,
});
export interface PassageInkPiece
  extends Schema.Schema.Type<typeof PassageInkPiece> {}

export const PassageInk = Schema.Struct({
  id: SwiftUuid,
  remote: swiftOptionalKey(Schema.String),
  paragraph: NonNegativeInt,
  text: Schema.String,
  offset: NonNegativeInt,
  kind: Schema.String,
  color: Schema.String,
  imported: Schema.Boolean,
  sentParagraph: swiftOptionalKey(SwiftInt),
  sentOccurrence: swiftOptionalKey(NonNegativeInt),
  pieces: swiftOptionalKey(Schema.Array(PassageInkPiece)),
});
export interface PassageInk extends Schema.Schema.Type<typeof PassageInk> {}

export const Scripture = Schema.Struct({
  reference: Schema.String,
  translation: swiftOptionalKey(Schema.String),
  copyright: swiftOptionalKey(Schema.String),
  displayVersionId: swiftOptionalKey(SwiftInt),
});
export interface Scripture extends Schema.Schema.Type<typeof Scripture> {}

export const PageSource = Schema.Struct({
  sourceId: Schema.String,
  paragraphWords: Schema.Array(NonNegativeInt),
  nativeIndices: swiftOptionalKey(Schema.Array(SwiftInt)),
  nativeWords: swiftOptionalKey(Schema.Array(NonNegativeInt)),
  coverage: Schema.String,
  timeZone: Schema.String,
  goalWords: swiftOptionalKey(SwiftInt),
  pendingGoalDay: swiftOptionalKey(Schema.String),
  pendingGoalWords: swiftOptionalKey(SwiftInt),
});
export interface PageSource extends Schema.Schema.Type<typeof PageSource> {}

export const PageCredit = Schema.Struct({
  sourceId: Schema.String,
  coverage: Schema.String,
  visualTimeMs: NonNegativeInt,
  timeZone: Schema.String,
  goalWords: swiftOptionalKey(SwiftInt),
});
export interface PageCredit extends Schema.Schema.Type<typeof PageCredit> {}

export const ReadingTime = Schema.Struct({
  id: SwiftUuid,
  start: SwiftDate,
  end: SwiftDate,
  timeZone: swiftOptionalKey(Schema.String),
  pageCredit: swiftOptionalKey(PageCredit),
  active: NonNegativeInt,
  visible: NonNegativeInt,
});
export interface ReadingTime extends Schema.Schema.Type<typeof ReadingTime> {}

export const DefinitionRecord = Schema.Struct({
  id: SwiftUuid,
  word: Schema.String,
  sentence: Schema.String,
  occurrence: NonNegativeInt,
  paragraph: NonNegativeInt,
  nativeParagraph: swiftOptionalKey(NonNegativeInt),
  sense: Schema.String,
  date: SwiftDate,
  localOnly: swiftOptionalKey(Schema.Boolean),
});
export interface DefinitionRecord
  extends Schema.Schema.Type<typeof DefinitionRecord> {}

export const MarginKind = Schema.Struct({
  id: Schema.String,
  type: Schema.String,
  fallacyName: swiftOptionalKey(Schema.String),
});
export interface MarginKind extends Schema.Schema.Type<typeof MarginKind> {}

export const Annotation = Schema.Struct({
  id: Schema.String,
  type: Schema.String,
  fallacyName: swiftOptionalKey(Schema.String),
  articleRefId: swiftOptionalKey(Schema.String),
  anchorText: Schema.String,
  content: Schema.String,
  notePath: swiftOptionalKey(Schema.String),
  noteExcerpt: swiftOptionalKey(Schema.String),
  paragraph: NonNegativeInt,
});
export interface Annotation extends Schema.Schema.Type<typeof Annotation> {}

export const AnswerThreadMode = Schema.Literals([
  "explain",
  "simplify",
  "define",
  "ask",
  "article",
]);
export type AnswerThreadMode = typeof AnswerThreadMode.Type;

export const AnswerThreadTurn = Schema.Struct({
  role: Schema.String,
  content: Schema.String,
});
export interface AnswerThreadTurn
  extends Schema.Schema.Type<typeof AnswerThreadTurn> {}

export const AnswerThread = Schema.Struct({
  id: Schema.NonEmptyString,
  remoteID: swiftOptionalKey(Schema.String),
  mode: AnswerThreadMode,
  annotation: swiftOptionalKey(MarginKind),
  selection: Schema.String,
  question: swiftOptionalKey(Schema.String),
  asked: swiftOptionalKey(Schema.String),
  paragraph: swiftOptionalKey(NonNegativeInt),
  paragraphEnd: swiftOptionalKey(NonNegativeInt),
  inSummary: swiftOptionalKey(Schema.Boolean),
  turns: Schema.Array(AnswerThreadTurn),
  model: swiftOptionalKey(Schema.String),
  modelName: swiftOptionalKey(Schema.String),
  onDevice: Schema.Boolean,
  localOnly: swiftOptionalKey(Schema.Boolean),
  planRegistration: swiftOptionalKey(Schema.String),
  definitionOffset: swiftOptionalKey(NonNegativeInt),
  kept: Schema.Boolean,
  dirty: Schema.Boolean,
  refused: swiftOptionalKey(Schema.Boolean),
});
export interface AnswerThread extends Schema.Schema.Type<typeof AnswerThread> {}

export const StoryFeed = Schema.Struct({
  _id: Schema.String,
  title: Schema.String,
  isActive: Schema.Boolean,
});
export interface StoryFeed extends Schema.Schema.Type<typeof StoryFeed> {}

export const MarginState = Schema.Struct({
  status: Schema.String,
  reason: swiftOptionalKey(Schema.String),
});
export interface MarginState extends Schema.Schema.Type<typeof MarginState> {}

export const ReflectionPrompts = Schema.Struct({
  _id: Schema.String,
  strongestPoint: Schema.String,
  weakestAssumption: Schema.String,
  credibleCounterview: Schema.String,
  questionForYou: Schema.String,
  userResponse: swiftOptionalKey(Schema.String),
});
export interface ReflectionPrompts
  extends Schema.Schema.Type<typeof ReflectionPrompts> {}

export const ArgumentIdea = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  detail: Schema.String,
  role: Schema.String,
  paragraphs: Schema.Array(NonNegativeInt),
});
export interface ArgumentIdea extends Schema.Schema.Type<typeof ArgumentIdea> {}

export const ArgumentLink = Schema.Struct({
  from: Schema.String,
  to: Schema.String,
  relation: Schema.String,
});
export interface ArgumentLink extends Schema.Schema.Type<typeof ArgumentLink> {}

export const ArgumentClaim = Schema.Struct({
  text: Schema.String,
  paragraphs: Schema.Array(NonNegativeInt),
});
export interface ArgumentClaim
  extends Schema.Schema.Type<typeof ArgumentClaim> {}

export const StoryArgument = Schema.Struct({
  _id: Schema.String,
  gist: Schema.String,
  thesis: swiftOptionalKey(Schema.String),
  ideas: swiftOptionalKey(Schema.Array(ArgumentIdea)),
  links: swiftOptionalKey(Schema.Array(ArgumentLink)),
  flow: swiftOptionalKey(Schema.String),
  claims: swiftOptionalKey(Schema.Array(ArgumentClaim)),
  modelName: swiftOptionalKey(Schema.String),
});
export interface StoryArgument
  extends Schema.Schema.Type<typeof StoryArgument> {}

export const AccountNote = Schema.Struct({
  _id: Schema.String,
  selectedText: Schema.String,
  contentPlain: Schema.String,
  content: swiftOptionalKey(Schema.String),
  annotationId: swiftOptionalKey(Schema.String),
  createdAt: swiftOptionalKey(UnixMillis),
  clientKey: swiftOptionalKey(Schema.String),
  paragraphIndex: swiftOptionalKey(SwiftInt),
  occurrence: swiftOptionalKey(NonNegativeInt),
  highlightId: swiftOptionalKey(Schema.String),
});
export interface AccountNote extends Schema.Schema.Type<typeof AccountNote> {}

export const NoteAttemptSent = Schema.Struct({
  words: Schema.String,
  content: Schema.String,
});
export interface NoteAttemptSent
  extends Schema.Schema.Type<typeof NoteAttemptSent> {}

export const NoteAttemptRecord = Schema.Struct({
  id: SwiftUuid,
  seen: swiftSet(Schema.String),
  sent: Schema.Array(NoteAttemptSent),
});
export interface NoteAttemptRecord
  extends Schema.Schema.Type<typeof NoteAttemptRecord> {}

export const KeptDraft = Schema.Struct({
  words: Schema.String,
  quote: Schema.String,
  note: swiftOptionalKey(AccountNote),
  annotationId: swiftOptionalKey(Schema.String),
  attempt: NoteAttemptRecord,
  date: SwiftDate,
});
export interface KeptDraft extends Schema.Schema.Type<typeof KeptDraft> {}

export const OfflineStamp = Schema.Struct({
  version: swiftOptionalKey(Schema.String),
  synced: swiftOptionalKey(SwiftDate),
  automatic: Schema.Boolean,
});
export interface OfflineStamp extends Schema.Schema.Type<typeof OfflineStamp> {}

export const QueuedReply = Schema.Struct({
  id: SwiftUuid,
  annotationId: Schema.String,
  anchorText: Schema.String,
  words: Schema.String,
  createdAt: UnixMillis,
});
export interface QueuedReply extends Schema.Schema.Type<typeof QueuedReply> {}

export const ReaderSync = Schema.Struct({
  article: Schema.String,
  unit: swiftOptionalKey(SwiftInt),
  unitKey: swiftOptionalKey(Schema.String),
  notes: Schema.Record(ParagraphIndexKey, Schema.String),
  sendingNotes: swiftOptionalKey(
    Schema.Record(ParagraphIndexKey, Schema.String),
  ),
  noteKeys: swiftOptionalKey(Schema.Record(ParagraphIndexKey, SwiftUuid)),
  noteTries: swiftOptionalKey(
    Schema.Record(ParagraphIndexKey, Schema.Array(Schema.String)),
  ),
  markKeys: swiftOptionalKey(Schema.Record(ParagraphIndexKey, SwiftUuid)),
  ignoreOldPlace: swiftOptionalKey(Schema.Boolean),
  resetFromFinishedAt: swiftOptionalKey(UnixMillis),
  writer: swiftOptionalKey(SwiftUuid),
  noteIDs: Schema.Record(ParagraphIndexKey, Schema.String),
  marks: Schema.Record(ParagraphIndexKey, Schema.String),
  ink: swiftOptionalKey(swiftUuidMap(PassageInk)),
  sendingStroke: swiftOptionalKey(PassageInk),
  answers: Schema.Record(ParagraphIndexKey, Schema.String),
  answerIDs: Schema.Record(ParagraphIndexKey, Schema.String),
  noteRows: swiftOptionalKey(Schema.Array(AccountNote)),
  hiddenRemarks: swiftOptionalKey(Schema.Array(Schema.String)),
  queuedReplies: swiftOptionalKey(Schema.Array(QueuedReply)),
  otherMarks: swiftSet(NonNegativeInt),
  droppedThreads: swiftOptionalKey(Schema.Array(Schema.String)),
  impressions: swiftOptionalKey(Schema.Array(Schema.String)),
  response: swiftOptionalKey(Schema.String),
  favorite: Schema.Boolean,
  saved: Schema.Boolean,
  finished: Schema.Boolean,
  reflection: swiftOptionalKey(Schema.String),
  rating: swiftOptionalKey(SwiftInt),
  position: NonNegativeInt,
  visit: SwiftUuid,
  started: SwiftDate,
});
export interface ReaderSync extends Schema.Schema.Type<typeof ReaderSync> {}
