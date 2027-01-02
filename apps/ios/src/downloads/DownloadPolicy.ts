import { Option, Schema } from "effect";

export const DownloadStamp = Schema.Struct({
  version: Schema.String,
  syncedAt: Schema.Finite,
  automatic: Schema.Boolean,
});
export interface DownloadStamp extends Schema.Schema.Type<
  typeof DownloadStamp
> {}

export const DownloadRecord = Schema.Struct({
  syncedAt: Schema.NullOr(Schema.Finite),
  unfinished: Schema.Boolean,
  kept: Schema.Finite,
  total: Schema.Finite,
  books: Schema.Finite,
  failed: Schema.Finite,
  held: Schema.Record(
    Schema.String,
    Schema.Struct({ version: Schema.String, syncedAt: Schema.Finite }),
  ),
  stamps: Schema.Record(Schema.String, DownloadStamp),
  unreadable: Schema.Record(Schema.String, Schema.String),
  declined: Schema.Array(Schema.String),
});
export interface DownloadRecord extends Schema.Schema.Type<
  typeof DownloadRecord
> {}

export const emptyRecord = (): DownloadRecord => ({
  syncedAt: null,
  unfinished: false,
  kept: 0,
  total: 0,
  books: 0,
  failed: 0,
  held: {},
  stamps: {},
  unreadable: {},
  declined: [],
});

const decodeRecordJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(DownloadRecord),
);
const decodeRecordValue = Schema.decodeUnknownOption(DownloadRecord);

export function decodeRecord(raw: unknown): DownloadRecord {
  if (typeof raw === "string") {
    const decoded = decodeRecordJson(raw);
    return Option.isSome(decoded) ? decoded.value : emptyRecord();
  }
  if (typeof raw === "object" && raw !== null) {
    const decoded = decodeRecordValue(raw);
    return Option.isSome(decoded) ? decoded.value : emptyRecord();
  }
  return emptyRecord();
}

const OptionalNumber = Schema.optionalKey(Schema.NullOr(Schema.Finite));

export const DownloadPlace = Schema.Struct({
  percent: OptionalNumber,
  paragraphIndex: OptionalNumber,
  unit: OptionalNumber,
  scroll: OptionalNumber,
  paragraph: OptionalNumber,
  finishedThrough: OptionalNumber,
});

export const DownloadEntry = Schema.Struct({
  _id: Schema.String,
  isBook: Schema.Boolean,
  bookUnitCount: OptionalNumber,
  resume: Schema.optionalKey(Schema.NullOr(DownloadPlace)),
  bookProgress: Schema.optionalKey(Schema.NullOr(DownloadPlace)),
  contentVersion: Schema.String,
});
export interface DownloadEntry extends Schema.Schema.Type<
  typeof DownloadEntry
> {}

export const DownloadPage = Schema.Struct({
  page: Schema.Array(DownloadEntry),
  isDone: Schema.Boolean,
  continueCursor: Schema.String,
});

export const DownloadBook = Schema.Struct({
  article: Schema.Struct({
    bookUnitCount: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  }),
  unitRevisions: Schema.Array(
    Schema.Struct({
      unitIndex: Schema.Finite,
      revision: Schema.Finite,
    }),
  ),
});
export const DownloadBookReply = Schema.NullOr(DownloadBook);

const OptionalText = Schema.optionalKey(Schema.NullOr(Schema.String));

export const DownloadBootstrap = Schema.NullOr(
  Schema.Struct({
    article: Schema.NullOr(
      Schema.Struct({
        _id: Schema.optionalKey(Schema.String),
        title: Schema.String,
        url: OptionalText,
        author: OptionalText,
        content: OptionalText,
        contentHtml: OptionalText,
        bible: Schema.optionalKey(Schema.Unknown),
        finishedAt: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
        bookUnitCount: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
      }),
    ),
    isBook: Schema.Boolean,
    unitIndex: Schema.NullOr(Schema.Finite),
    unitTitle: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
);

export const DownloadStatus = Schema.Struct({
  enabled: Schema.Boolean,
  syncing: Schema.Boolean,
  online: Schema.Boolean,
  kept: Schema.Finite,
  total: Schema.Finite,
  books: Schema.Finite,
  failed: Schema.Finite,
  syncedAt: Schema.NullOr(Schema.Finite),
  problem: Schema.NullOr(Schema.String),
  activity: Schema.NullOr(Schema.String),
  summary: Schema.String,
  waiting: Schema.Finite,
});
export interface DownloadStatus extends Schema.Schema.Type<
  typeof DownloadStatus
> {}

export const AUTO_EVERY_MS = 15 * 60 * 1000;
export const STALE_MS = 7 * 24 * 60 * 60 * 1000;
export const MANIFEST_PAGE = 25;
export const CONCURRENCY = 3;

export const remoteId = (articleId: string, unitIndex: number | null) =>
  unitIndex === null ? articleId : `${articleId}?unit=${unitIndex}`;

export function splitRemoteId(value: string) {
  const [articleId = value, unit] = value.split("?unit=");
  return { articleId, unitIndex: unit === undefined ? null : Number(unit) };
}

export const belongsTo = (articleId: string, remoteID: string) =>
  splitRemoteId(remoteID).articleId === articleId;

export const waitAfterStrikes = (strikes: number) =>
  Math.min(AUTO_EVERY_MS, 30_000 * Math.pow(2, Math.max(0, strikes - 1)));

export function entryRank(entry: DownloadEntry) {
  const started = entry.isBook
    ? (entry.bookProgress?.unit ?? -1) >= 0
    : (entry.resume?.percent ?? 0) > 0;
  if (started) return 0;
  return entry.isBook ? 2 : 1;
}

export const sortEntries = (entries: ReadonlyArray<DownloadEntry>) =>
  entries
    .map((entry, index) => ({ entry, index }))
    .sort(
      (left, right) =>
        entryRank(left.entry) - entryRank(right.entry) ||
        left.index - right.index,
    )
    .map(({ entry }) => entry);

export function fresh(
  stamp:
    | { readonly version?: string; readonly syncedAt?: number | null }
    | undefined,
  version: string,
  now: number,
) {
  return (
    stamp !== undefined &&
    stamp.version === version &&
    stamp.syncedAt !== null &&
    stamp.syncedAt !== undefined &&
    now - stamp.syncedAt < STALE_MS
  );
}

export function settled(
  record: DownloadRecord,
  key: string,
  version: string,
  now: number,
) {
  return (
    record.declined.includes(key) ||
    record.unreadable[key] === version ||
    fresh(record.stamps[key], version, now)
  );
}

export function complete(
  entry: DownloadEntry,
  record: DownloadRecord,
  existing: ReadonlySet<string>,
  now: number,
) {
  if (!entry.isBook)
    return settled(record, entry._id, entry.contentVersion, now);
  if (!fresh(record.held[entry._id], entry.contentVersion, now)) return false;
  for (let unit = 0; unit < (entry.bookUnitCount ?? 0); unit += 1) {
    const key = remoteId(entry._id, unit);
    if (
      !existing.has(key) &&
      record.unreadable[key] === undefined &&
      !record.declined.includes(key)
    )
      return false;
  }
  return true;
}

export function isLicensedBible(value: unknown) {
  return (
    typeof value === "object" &&
    value !== null &&
    "displayVersionId" in value &&
    value.displayVersionId !== undefined &&
    value.displayVersionId !== null
  );
}

export function summary(enabled: boolean, record: DownloadRecord) {
  if (!enabled)
    return "Downloads are off. New articles and books aren’t kept here.";
  if (record.kept === 0)
    return record.syncedAt === null
      ? "Nothing is downloaded yet."
      : "You have nothing unread.";
  const items = record.total === 1 ? "item" : "items";
  const count =
    record.kept < record.total
      ? `${record.kept} of ${record.total}`
      : `${record.kept}`;
  const verb = record.kept === 1 && record.total <= 1 ? "is" : "are";
  const books =
    record.books === 0
      ? ""
      : `, including ${record.books} ${record.books === 1 ? "book" : "books"}`;
  return `${count} unread ${items} ${verb} on this device${books}.`;
}

export function activity(
  enabled: boolean,
  syncing: boolean,
  online: boolean,
  record: DownloadRecord,
) {
  if (!enabled) return null;
  if (!online) return "Waiting for a connection.";
  if (syncing)
    return record.total === 0
      ? "Checking your library…"
      : "Downloading your library…";
  return null;
}
