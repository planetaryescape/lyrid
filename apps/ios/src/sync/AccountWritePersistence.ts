import { Native } from "@effect/ui-native";
import {
  CommitTsPlaceholder,
  convexToJson,
  jsonToConvex,
  type JSONValue,
  type Value,
} from "convex/values";
import { Effect, Option, Schema } from "effect";
import { isFunction } from "../isFunction";
import type { QueuedOperation } from "./AccountWriteQueue";
import { CreateNote } from "./NoteMutations";

const PREFIX = "accountWrites-";
const DELETED = "lyridDeletedAccounts";

type LifecycleArgs = Extract<
  QueuedOperation,
  { readonly _tag: "Lifecycle" }
>["args"];

interface SettingsModule {
  readonly getConstants: () => unknown;
  readonly setValues: (values: Record<string, unknown>) => void;
}

export interface AccountWriteSettings {
  readonly read: () => Readonly<Record<string, unknown>>;
  readonly write: (key: string, value: unknown) => void;
  readonly deleted: () => ReadonlyArray<string>;
}

function isSettingsModule(value: unknown): value is SettingsModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "getConstants" in value &&
    isFunction(value.getConstants) &&
    "setValues" in value &&
    isFunction(value.setValues)
  );
}

const decodeSettings = Schema.decodeUnknownOption(
  Schema.Struct({
    settings: Schema.Record(Schema.String, Schema.Unknown),
  }),
);

const decodeDeleted = Schema.decodeUnknownOption(Schema.Array(Schema.String));

export const accountWriteSettings = Effect.gen(function* () {
  const device = yield* Native.Device;
  const found: unknown = device.module("SettingsManager");
  if (!isSettingsModule(found)) return undefined;
  const settingsModule = found;
  const read = () => {
    try {
      const decoded = decodeSettings(settingsModule.getConstants());
      return Option.isSome(decoded) ? decoded.value.settings : {};
    } catch {
      return {};
    }
  };
  return {
    read,
    write: (key, value) => {
      try {
        settingsModule.setValues({ [key]: value });
      } catch {}
    },
    deleted: () => {
      const held = decodeDeleted(read()[DELETED]);
      return Option.isSome(held) ? held.value : [];
    },
  } satisfies AccountWriteSettings;
});

const isJsonValue = (value: unknown): value is JSONValue => {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return true;
  }
  if (Array.isArray(value)) return value.every(isJsonValue);
  return typeof value === "object" && Object.values(value).every(isJsonValue);
};

const JsonValue = Schema.declare(isJsonValue);

const Scope = Schema.Struct({
  articleId: Schema.String,
  unitIndex: Schema.NullOr(Schema.Finite),
});

const Passage = Schema.Struct({
  text: Schema.String,
  paragraphIndex: Schema.Finite,
  occurrence: Schema.optionalKey(Schema.Finite),
});

const StoredOperation = Schema.Union([
  Schema.TaggedStruct("MarkCreate", {
    id: Schema.String,
    scope: Scope,
    localId: Schema.String,
    clientKey: Schema.String,
    kind: Schema.Literals(["highlight", "underline"]),
    color: Schema.optionalKey(Schema.String),
    passage: Passage,
  }),
  Schema.TaggedStruct("HighlightRemove", {
    id: Schema.String,
    scope: Scope,
    highlightId: Schema.String,
  }),
  Schema.TaggedStruct("HighlightColor", {
    id: Schema.String,
    scope: Scope,
    highlightId: Schema.String,
    color: Schema.String,
  }),
  Schema.TaggedStruct("NoteCreate", {
    id: Schema.String,
    scope: Scope,
    localId: Schema.String,
    input: CreateNote,
    paragraphIndex: Schema.optionalKey(Schema.Finite),
  }),
  Schema.TaggedStruct("NoteUpdate", {
    id: Schema.String,
    noteId: Schema.String,
    base: Schema.String,
    text: Schema.String,
  }),
  Schema.TaggedStruct("NoteRemove", {
    id: Schema.String,
    noteId: Schema.String,
  }),
  Schema.TaggedStruct("ThreadRemove", {
    id: Schema.String,
    threadId: Schema.String,
  }),
  Schema.TaggedStruct("Love", {
    id: Schema.String,
    articleId: Schema.String,
    loved: Schema.Boolean,
  }),
  Schema.TaggedStruct("Save", {
    id: Schema.String,
    articleId: Schema.String,
    saved: Schema.Boolean,
  }),
  Schema.TaggedStruct("Lifecycle", {
    id: Schema.String,
    articleId: Schema.String,
    unitIndex: Schema.NullOr(Schema.Finite),
    path: Schema.String,
    args: JsonValue,
    finished: Schema.Boolean,
  }),
  Schema.TaggedStruct("Reflection", {
    id: Schema.String,
    articleId: Schema.String,
    reflectionId: Schema.String,
    userResponse: Schema.String,
    base: Schema.String,
  }),
  Schema.TaggedStruct("Impression", {
    id: Schema.String,
    articleId: Schema.String,
    mine: Schema.Struct({
      rating: Schema.NullOr(Schema.Finite),
      tags: Schema.Array(Schema.String),
      note: Schema.String,
    }),
    base: Schema.Struct({
      rating: Schema.NullOr(Schema.Finite),
      tags: Schema.Array(Schema.String),
      note: Schema.String,
    }),
  }),
]);

type Stored = typeof StoredOperation.Type;

const StoredRecord = Schema.Struct({
  version: Schema.Literal(1),
  account: Schema.String,
  operations: Schema.Array(StoredOperation),
  markIds: Schema.Record(Schema.String, Schema.String),
  noteIds: Schema.Record(Schema.String, Schema.String),
});

const decodeRecord = Schema.decodeUnknownOption(
  Schema.fromJsonString(StoredRecord),
);

export interface RestoredAccountWrites {
  readonly account: string;
  readonly operations: ReadonlyArray<QueuedOperation>;
  readonly markIds: ReadonlyMap<string, string>;
  readonly noteIds: ReadonlyMap<string, string>;
}

function encodeArgs(args: LifecycleArgs): JSONValue {
  const clean: Record<string, Value> = {};
  for (const [key, value] of Object.entries(args)) {
    if (value !== undefined) clean[key] = value;
  }
  return convexToJson(clean);
}

function isValueRecord(
  value: Value,
): value is { readonly [key: string]: Value | undefined } {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof ArrayBuffer) &&
    !(value instanceof CommitTsPlaceholder)
  );
}

function decodeArgs(json: JSONValue): LifecycleArgs | undefined {
  const value = jsonToConvex(json);
  if (!isValueRecord(value)) return undefined;
  const args: Record<string, Value | undefined> = {};
  for (const [key, item] of Object.entries(value)) {
    args[key] = item;
  }
  return args;
}

function storeOperation(operation: QueuedOperation): Stored {
  if (operation._tag !== "Lifecycle") return operation;
  return {
    _tag: "Lifecycle",
    id: operation.id,
    articleId: operation.articleId,
    unitIndex: operation.unitIndex,
    path: operation.path,
    args: encodeArgs(operation.args),
    finished: operation.finished,
  };
}

function restoreOperation(stored: Stored): QueuedOperation | undefined {
  if (stored._tag !== "Lifecycle") return stored;
  const args = decodeArgs(stored.args);
  if (args === undefined) return undefined;
  return { ...stored, args };
}

export function restoreAccountWrites(
  settings: AccountWriteSettings,
): ReadonlyArray<RestoredAccountWrites> {
  const restored: Array<RestoredAccountWrites> = [];
  const deleted = new Set(settings.deleted());
  for (const [key, raw] of Object.entries(settings.read())) {
    if (!key.startsWith(PREFIX)) continue;
    const account = key.slice(PREFIX.length);
    if (typeof raw !== "string" || deleted.has(account)) {
      settings.write(key, null);
      continue;
    }
    const decoded = decodeRecord(raw);
    if (Option.isNone(decoded) || decoded.value.account !== account) {
      settings.write(key, null);
      continue;
    }
    const record = decoded.value;
    const operations: Array<QueuedOperation> = [];
    let valid = true;
    for (const stored of record.operations) {
      const operation = restoreOperation(stored);
      if (operation === undefined) {
        valid = false;
        break;
      }
      operations.push(operation);
    }
    if (!valid) {
      settings.write(key, null);
      continue;
    }
    const markIds = new Map(Object.entries(record.markIds));
    const noteIds = new Map(Object.entries(record.noteIds));
    if (operations.length === 0 && markIds.size === 0 && noteIds.size === 0) {
      settings.write(key, null);
      continue;
    }
    restored.push({ account, operations, markIds, noteIds });
  }
  return restored;
}

export function persistAccountWrites(
  settings: AccountWriteSettings | undefined,
  account: string,
  operations: ReadonlyArray<QueuedOperation>,
  markIds: ReadonlyMap<string, string>,
  noteIds: ReadonlyMap<string, string>,
): void {
  if (settings === undefined) return;
  const key = `${PREFIX}${account}`;
  if (operations.length === 0 && markIds.size === 0 && noteIds.size === 0) {
    settings.write(key, null);
    return;
  }
  settings.write(
    key,
    JSON.stringify({
      version: 1,
      account,
      operations: operations.map(storeOperation),
      markIds: Object.fromEntries(markIds),
      noteIds: Object.fromEntries(noteIds),
    }),
  );
}
