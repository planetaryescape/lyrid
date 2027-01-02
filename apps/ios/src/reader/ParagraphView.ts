import { Native } from "@effect/ui-native";
import { Exit, Match, Result, Schema } from "effect";
import type { LineLook, PassageInk } from "../story/StoryParts";
import { NonNegativeInt, StoryId, SwiftInt } from "../story/SwiftPrimitives";

/** Registered Fabric name of the native TextKit 1 paragraph view. */
export const PARAGRAPH_VIEW_NAME = "LyridParagraphView" as const;

/** Wire protocol version tagged on every native paragraph event. */
export const PARAGRAPH_EVENT_VERSION = 1 as const;

const STRICT = { onExcessProperty: "error" } as const;

const splitsSurrogatePair = (text: string, index: number): boolean => {
  if (index <= 0 || index >= text.length) return false;
  const prev = text.charCodeAt(index - 1);
  const next = text.charCodeAt(index);
  return prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff;
};

/**
 * Checks whether a half-open UTF-16 range `[start, start + length)` lies within
 * `text` and neither endpoint splits a UTF-16 surrogate pair.
 */
export const isValidUtf16Range = (
  text: string,
  start: number,
  length: number,
): boolean => {
  if (!Number.isInteger(start) || !Number.isInteger(length)) return false;
  if (start < 0 || length < 0 || start + length > text.length) return false;
  return (
    !splitsSurrogatePair(text, start) &&
    !splitsSurrogatePair(text, start + length)
  );
};

const isSafeLinkUrlString = (value: string): boolean => {
  if (value.trim().length === 0 || value.trim() !== value) return false;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return false;
  }
  try {
    const parsed = new URL(value);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return /^https?:\/\//i.test(value) && parsed.hostname.length > 0;
    }
    if (parsed.protocol === "mailto:") {
      return parsed.pathname.length > 0;
    }
    return false;
  } catch {
    return false;
  }
};

/** Safe external link URL restricted to `http`, `https`, and `mailto`. */
export const SafeLinkUrl = Schema.String.check(
  Schema.makeFilter(isSafeLinkUrlString, {
    expected: "http, https, or mailto URL",
  }),
).pipe(Schema.brand("SafeLinkUrl"));
export type SafeLinkUrl = typeof SafeLinkUrl.Type;

const decodeSafeLinkUrl = Schema.decodeUnknownExit(SafeLinkUrl);

/** Reading theme token understood by the native paragraph palette. */
export const ParagraphTheme = Schema.Literals([
  "auto",
  "paper",
  "sepia",
  "snow",
  "dusk",
  "night",
  "ink",
]);
export type ParagraphTheme = typeof ParagraphTheme.Type;

/** Reading typeface token; `book` is Literata and `legible` is Atkinson Hyperlegible. */
export const ParagraphTypeface = Schema.Literals([
  "serif",
  "book",
  "sans",
  "legible",
]);
export type ParagraphTypeface = typeof ParagraphTypeface.Type;

/** Visual mark style rendered by the native paragraph primitive. */
export const ParagraphMarkKind = Schema.Literals(["highlight", "underline"]);
export type ParagraphMarkKind = typeof ParagraphMarkKind.Type;

/** Serialized block framing sent to `LyridParagraphView`. */
export const ParagraphBlockProp = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("body") }),
  Schema.Struct({ kind: Schema.Literal("heading"), level: SwiftInt }),
  Schema.Struct({ kind: Schema.Literal("quote") }),
  Schema.Struct({
    kind: Schema.Literal("item"),
    marker: Schema.String,
    depth: NonNegativeInt,
  }),
  Schema.Struct({ kind: Schema.Literal("code") }),
  Schema.Struct({ kind: Schema.Literal("caption") }),
  Schema.Struct({
    kind: Schema.Literal("cell"),
    row: NonNegativeInt,
    column: NonNegativeInt,
    header: Schema.Boolean,
  }),
]);
export type ParagraphBlockProp = typeof ParagraphBlockProp.Type;

/** Serialized inline style span sent to `LyridParagraphView`. */
export const ParagraphSpanProp = Schema.Struct({
  start: NonNegativeInt,
  length: NonNegativeInt,
  bold: Schema.Boolean,
  italic: Schema.Boolean,
  code: Schema.Boolean,
  struck: Schema.Boolean,
  raised: Schema.Boolean,
  lowered: Schema.Boolean,
  link: Schema.optionalKey(SafeLinkUrl),
});
export type ParagraphSpanProp = typeof ParagraphSpanProp.Type;

/** Serialized highlight or underline mark sent to `LyridParagraphView`. */
export const ParagraphMarkProp = Schema.Struct({
  start: NonNegativeInt,
  length: NonNegativeInt,
  kind: ParagraphMarkKind,
  color: Schema.String,
});
export type ParagraphMarkProp = typeof ParagraphMarkProp.Type;

/** Wire props accepted by the hosted `LyridParagraphView`. */
export interface ParagraphWireProps {
  readonly storyId: StoryId;
  readonly textVersion: number;
  readonly paragraphIndex: number;
  readonly text: string;
  readonly block: ParagraphBlockProp;
  readonly spans: ReadonlyArray<ParagraphSpanProp>;
  readonly marks: ReadonlyArray<ParagraphMarkProp>;
  readonly wash: boolean;
  readonly theme: ParagraphTheme;
  readonly typeface: ParagraphTypeface;
  readonly fontSize: number;
  readonly lineSpacing: number;
  readonly justified: boolean;
  readonly indented: boolean;
  readonly dropCap?: "off" | "text" | "ornate" | "gothic";
  readonly dropLines?: number;
  readonly clearSelection?: number;
  readonly selectable: boolean;
  readonly accessibilityLabel?: string | undefined;
  readonly accessibilityHint?: string | undefined;
}

/** Caller-facing props for rendering one story paragraph through TextKit 1. */
export interface ParagraphViewProps {
  readonly storyId: StoryId;
  readonly textVersion: number;
  readonly paragraphIndex: number;
  readonly text: string;
  readonly look?: LineLook | undefined;
  readonly marks?: ReadonlyArray<PassageInk> | undefined;
  readonly wash?: boolean | undefined;
  readonly theme?: ParagraphTheme | undefined;
  readonly typeface?: ParagraphTypeface | undefined;
  readonly fontSize?: number | undefined;
  readonly lineSpacing?: number | undefined;
  readonly justified?: boolean | undefined;
  readonly indented?: boolean | undefined;
  readonly dropCap?: ParagraphWireProps["dropCap"];
  readonly dropLines?: number | undefined;
  readonly clearSelection?: number | undefined;
  readonly selectable?: boolean | undefined;
  readonly accessibilityLabel?: string | undefined;
  readonly accessibilityHint?: string | undefined;
}

/** Expected identity and text used to validate incoming native paragraph events. */
export interface ParagraphEventContext {
  readonly storyId: StoryId;
  readonly textVersion: number;
  readonly paragraphIndex: number;
  readonly text: string;
}

const BaseEventFields = {
  version: Schema.Literal(PARAGRAPH_EVENT_VERSION),
  storyId: StoryId,
  textVersion: NonNegativeInt,
  paragraphIndex: NonNegativeInt,
};

/** Decoded `openMargin` semantic event from `LyridParagraphView`. */
export const OpenMarginEvent = Schema.Struct(BaseEventFields);
export interface OpenMarginEvent extends Schema.Schema.Type<
  typeof OpenMarginEvent
> {}

/** Decoded `selectionChanged` semantic event with half-open UTF-16 range. */
export const SelectionChangedEvent = Schema.Struct({
  ...BaseEventFields,
  start: NonNegativeInt,
  length: NonNegativeInt,
});
export interface SelectionChangedEvent extends Schema.Schema.Type<
  typeof SelectionChangedEvent
> {}

/** Decoded `linkActivated` semantic event with validated safe URL. */
export const LinkActivatedEvent = Schema.Struct({
  ...BaseEventFields,
  url: SafeLinkUrl,
});
export interface LinkActivatedEvent extends Schema.Schema.Type<
  typeof LinkActivatedEvent
> {}

const decodeOpenMarginSchema = Schema.decodeUnknownExit(
  OpenMarginEvent,
  STRICT,
);
const decodeSelectionChangedSchema = Schema.decodeUnknownExit(
  SelectionChangedEvent,
  STRICT,
);
const decodeLinkActivatedSchema = Schema.decodeUnknownExit(
  LinkActivatedEvent,
  STRICT,
);
const decodeMarkKind = Schema.decodeUnknownExit(ParagraphMarkKind);

/** Typed boundary failure when a native paragraph event is malformed, stale, or out of bounds. */
export class ParagraphEventRejected extends Schema.TaggedError<
  ParagraphEventRejected,
  { readonly brand: unique symbol }
>()("ParagraphEventRejected", {
  reason: Schema.Literals(["malformed", "stale_context", "invalid_range"]),
}) {}

const decodeContextEvent = <
  E extends {
    readonly storyId: StoryId;
    readonly textVersion: number;
    readonly paragraphIndex: number;
  },
>(
  decode: (raw: unknown) => Exit.Exit<E, Schema.SchemaError>,
  raw: unknown,
  context: ParagraphEventContext,
): Result.Result<E, ParagraphEventRejected> => {
  const parsed = decode(raw);
  if (Exit.isFailure(parsed)) {
    return Result.fail(new ParagraphEventRejected({ reason: "malformed" }));
  }
  if (
    parsed.value.storyId !== context.storyId ||
    parsed.value.textVersion !== context.textVersion ||
    parsed.value.paragraphIndex !== context.paragraphIndex
  ) {
    return Result.fail(new ParagraphEventRejected({ reason: "stale_context" }));
  }
  return Result.succeed(parsed.value);
};

/**
 * Decodes and validates a raw `openMargin` payload against the active paragraph
 * identity, failing with a typed `ParagraphEventRejected` for malformed or stale events.
 */
export const decodeOpenMarginEvent = (
  raw: unknown,
  context: ParagraphEventContext,
): Result.Result<OpenMarginEvent, ParagraphEventRejected> =>
  decodeContextEvent(decodeOpenMarginSchema, raw, context);

/**
 * Decodes and validates a raw `selectionChanged` payload against the active
 * paragraph identity and UTF-16 code-unit bounds, rejecting stale versions,
 * out-of-range offsets, and split surrogate pairs.
 */
export const decodeSelectionChangedEvent = (
  raw: unknown,
  context: ParagraphEventContext,
): Result.Result<SelectionChangedEvent, ParagraphEventRejected> => {
  const decoded = decodeContextEvent(
    decodeSelectionChangedSchema,
    raw,
    context,
  );
  if (Result.isFailure(decoded)) return decoded;
  if (
    !isValidUtf16Range(
      context.text,
      decoded.success.start,
      decoded.success.length,
    )
  ) {
    return Result.fail(new ParagraphEventRejected({ reason: "invalid_range" }));
  }
  return decoded;
};

/**
 * Decodes and validates a raw `linkActivated` payload against the active
 * paragraph identity and allowed URL schemes (`http`, `https`, `mailto`).
 */
export const decodeLinkActivatedEvent = (
  raw: unknown,
  context: ParagraphEventContext,
): Result.Result<LinkActivatedEvent, ParagraphEventRejected> =>
  decodeContextEvent(decodeLinkActivatedSchema, raw, context);

const encodeBlock = (look: LineLook | undefined): ParagraphBlockProp => {
  if (look === undefined) return { kind: "body" };
  return Match.value(look.block).pipe(
    Match.tagsExhaustive({
      body: (): ParagraphBlockProp => ({ kind: "body" }),
      heading: ({ level }): ParagraphBlockProp => ({ kind: "heading", level }),
      quote: (): ParagraphBlockProp => ({ kind: "quote" }),
      item: ({ marker, depth }): ParagraphBlockProp => ({
        kind: "item",
        marker,
        depth,
      }),
      code: (): ParagraphBlockProp => ({ kind: "code" }),
      caption: (): ParagraphBlockProp => ({ kind: "caption" }),
      cell: ({ row, column, header }): ParagraphBlockProp => ({
        kind: "cell",
        row,
        column,
        header,
      }),
    }),
  );
};

const encodeSpans = (
  text: string,
  look: LineLook | undefined,
): ReadonlyArray<ParagraphSpanProp> => {
  if (look === undefined || look.spans.length === 0) return [];
  const out: Array<ParagraphSpanProp> = [];
  for (const span of look.spans) {
    if (span.length <= 0 || !isValidUtf16Range(text, span.start, span.length)) {
      continue;
    }
    const safeLink =
      span.style.link === undefined
        ? undefined
        : decodeSafeLinkUrl(span.style.link);
    const link =
      safeLink !== undefined && Exit.isSuccess(safeLink)
        ? safeLink.value
        : undefined;
    const base = {
      start: span.start,
      length: span.length,
      bold: span.style.bold,
      italic: span.style.italic,
      code: span.style.code,
      struck: span.style.struck,
      raised: span.style.raised,
      lowered: span.style.lowered,
    };
    out.push(link === undefined ? base : { ...base, link });
  }
  return out;
};

const compareCodeUnits = (left: string, right: string): number => {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
};

const COMBINING_MARK = /^\p{M}/u;

type ClusterState = "other" | "hangulL" | "hangulLV";

interface CanonicalIndex {
  readonly nfc: string;
  readonly nfcToOrig: ReadonlyMap<number, number>;
  readonly origBoundaries: ReadonlySet<number>;
}

const buildCanonicalIndex = (text: string): CanonicalIndex => {
  const nfcToOrig = new Map<number, number>();
  const origBoundaries = new Set<number>();
  let nfc = "";
  let origOffset = 0;
  let clusterStart = -1;
  let clusterState: ClusterState = "other";

  const flushCluster = (clusterEnd: number) => {
    if (clusterStart < 0) return;
    nfcToOrig.set(nfc.length, clusterStart);
    origBoundaries.add(clusterStart);
    const slice = text.slice(clusterStart, clusterEnd);
    nfc +=
      clusterEnd - clusterStart === 1 && text.charCodeAt(clusterStart) < 0x80
        ? slice
        : slice.normalize("NFC");
  };

  for (const cp of text) {
    const code = cp.codePointAt(0) ?? 0;
    if (clusterStart >= 0) {
      if (code >= 0x300 && COMBINING_MARK.test(cp)) {
        clusterState = "other";
        origOffset += cp.length;
        continue;
      }
      if (clusterState === "hangulL" && code >= 0x1161 && code <= 0x1175) {
        clusterState = "hangulLV";
        origOffset += cp.length;
        continue;
      }
      if (clusterState === "hangulLV" && code >= 0x11a8 && code <= 0x11c2) {
        clusterState = "other";
        origOffset += cp.length;
        continue;
      }
      flushCluster(origOffset);
    }
    clusterStart = origOffset;
    if (code >= 0x1100 && code <= 0x1112) {
      clusterState = "hangulL";
    } else if (code >= 0xac00 && code <= 0xd7a3 && (code - 0xac00) % 28 === 0) {
      clusterState = "hangulLV";
    } else {
      clusterState = "other";
    }
    origOffset += cp.length;
  }
  flushCluster(origOffset);
  nfcToOrig.set(nfc.length, origOffset);
  origBoundaries.add(origOffset);

  return { nfc, nfcToOrig, origBoundaries };
};

const resolveMarkRange = (
  mark: PassageInk,
  paragraphIndex: number,
  text: string,
  getCanonicalIndex: () => CanonicalIndex,
): { readonly start: number; readonly length: number } | undefined => {
  if (mark.pieces !== undefined) {
    const piece = mark.pieces.find((item) => item.paragraph === paragraphIndex);
    if (
      piece === undefined ||
      piece.length <= 0 ||
      !isValidUtf16Range(text, piece.offset, piece.length)
    ) {
      return undefined;
    }
    return { start: piece.offset, length: piece.length };
  }
  if (mark.paragraph !== paragraphIndex || mark.text.length === 0) {
    return undefined;
  }
  const { nfc, nfcToOrig, origBoundaries } = getCanonicalIndex();
  const end = mark.offset + mark.text.length;
  if (
    origBoundaries.has(mark.offset) &&
    origBoundaries.has(end) &&
    text.slice(mark.offset, end) === mark.text
  ) {
    return { start: mark.offset, length: mark.text.length };
  }
  const target = mark.text.normalize("NFC");
  if (target.length === 0) return undefined;
  let from = 0;
  while (from <= nfc.length) {
    const match = nfc.indexOf(target, from);
    if (match < 0) return undefined;
    const origStart = nfcToOrig.get(match);
    const origEnd = nfcToOrig.get(match + target.length);
    if (
      origStart !== undefined &&
      origEnd !== undefined &&
      origEnd > origStart
    ) {
      return { start: origStart, length: origEnd - origStart };
    }
    from = match + 1;
  }
  return undefined;
};

const encodeMarks = (
  text: string,
  paragraphIndex: number,
  marks: ReadonlyArray<PassageInk> | undefined,
): ReadonlyArray<ParagraphMarkProp> => {
  if (marks === undefined || marks.length === 0) return [];
  let canonicalIndex: CanonicalIndex | undefined;
  const getCanonicalIndex = () =>
    (canonicalIndex ??= buildCanonicalIndex(text));
  const resolved: Array<{
    readonly id: string;
    readonly prop: ParagraphMarkProp;
  }> = [];
  for (const mark of marks) {
    const kind = decodeMarkKind(mark.kind);
    if (Exit.isFailure(kind)) continue;
    const range = resolveMarkRange(
      mark,
      paragraphIndex,
      text,
      getCanonicalIndex,
    );
    if (range === undefined) continue;
    resolved.push({
      id: mark.id,
      prop: {
        start: range.start,
        length: range.length,
        kind: kind.value,
        color: mark.color,
      },
    });
  }
  resolved.sort((left, right) => {
    if (left.prop.start !== right.prop.start) {
      return left.prop.start - right.prop.start;
    }
    if (left.prop.kind !== right.prop.kind) {
      return compareCodeUnits(left.prop.kind, right.prop.kind);
    }
    return compareCodeUnits(left.id.toUpperCase(), right.id.toUpperCase());
  });
  return resolved.map((entry) => entry.prop);
};

const normalizeNonNegativeInt = (value: number): number =>
  Number.isSafeInteger(value) && value >= 0 ? value : 0;

/** Encodes a `Story` paragraph, `LineLook`, and `PassageInk` list into wire props for `LyridParagraphView`. */
export const buildParagraphProps = (
  input: ParagraphViewProps,
): ParagraphWireProps => {
  const paragraphIndex = normalizeNonNegativeInt(input.paragraphIndex);
  return {
    storyId: input.storyId,
    textVersion: normalizeNonNegativeInt(input.textVersion),
    paragraphIndex,
    text: input.text,
    block: encodeBlock(input.look),
    spans: encodeSpans(input.text, input.look),
    marks: encodeMarks(input.text, paragraphIndex, input.marks),
    wash: input.wash ?? false,
    theme: input.theme ?? "auto",
    typeface: input.typeface ?? "serif",
    fontSize: input.fontSize ?? 18,
    lineSpacing: input.lineSpacing ?? 0.32,
    justified: input.justified ?? false,
    indented: input.indented ?? false,
    ...(input.dropCap === undefined
      ? {}
      : { dropCap: input.dropCap, dropLines: input.dropLines ?? 3 }),
    ...(input.clearSelection === undefined
      ? {}
      : { clearSelection: normalizeNonNegativeInt(input.clearSelection) }),
    selectable: input.selectable ?? true,
    accessibilityLabel: input.accessibilityLabel,
    accessibilityHint: input.accessibilityHint,
  };
};

interface RawParagraphEvents {
  readonly openMargin: unknown;
  readonly selectionChanged: unknown;
  readonly linkActivated: unknown;
}

const HostedParagraphView = Native.hostedView<
  ParagraphWireProps,
  RawParagraphEvents
>(PARAGRAPH_VIEW_NAME);

/** Options accepted by {@link ParagraphView}. */
export interface ParagraphViewOptions<Msg> {
  readonly props: ParagraphViewProps;
  readonly onOpenMargin?:
    | ((event: OpenMarginEvent) => NoInfer<Msg> | undefined)
    | undefined;
  readonly onSelectionChanged?:
    | ((event: SelectionChangedEvent) => NoInfer<Msg> | undefined)
    | undefined;
  readonly onLinkActivated?:
    | ((event: LinkActivatedEvent) => NoInfer<Msg> | undefined)
    | undefined;
}

/**
 * Effect UI wrapper over the native TextKit 1 `LyridParagraphView`.
 *
 * Validates all incoming native semantic events with Effect Schema and drops
 * stale `storyId`/`textVersion`/`paragraphIndex`, invalid UTF-16 ranges, and
 * disallowed URL schemes before dispatching messages to the owning component.
 */
export const ParagraphView = <Msg>(
  h: Native.H<Msg>,
  options: ParagraphViewOptions<Msg>,
) => {
  const wireProps = buildParagraphProps(options.props);
  const context: ParagraphEventContext = {
    storyId: wireProps.storyId,
    textVersion: wireProps.textVersion,
    paragraphIndex: wireProps.paragraphIndex,
    text: wireProps.text,
  };
  let element = HostedParagraphView(h).props(wireProps);
  const { onOpenMargin, onSelectionChanged, onLinkActivated } = options;
  if (onOpenMargin !== undefined) {
    element = element.on("openMargin", (raw) =>
      Result.match(decodeOpenMarginEvent(raw, context), {
        onFailure: () => undefined,
        onSuccess: (event) => onOpenMargin(event),
      }),
    );
  }
  if (onSelectionChanged !== undefined) {
    element = element.on("selectionChanged", (raw) =>
      Result.match(decodeSelectionChangedEvent(raw, context), {
        onFailure: () => undefined,
        onSuccess: (event) => onSelectionChanged(event),
      }),
    );
  }
  if (onLinkActivated !== undefined) {
    element = element.on("linkActivated", (raw) =>
      Result.match(decodeLinkActivatedEvent(raw, context), {
        onFailure: () => undefined,
        onSuccess: (event) => onLinkActivated(event),
      }),
    );
  }
  return element;
};
