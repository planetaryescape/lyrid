import { Schema } from "effect";
import { DeskMinutes } from "./Routes";

export const DeepLink = Schema.Union([
  Schema.TaggedStruct("Resume", {}),
  Schema.TaggedStruct("Listen", {
    articleId: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("Desk", {
    minutes: Schema.optionalKey(DeskMinutes),
  }),
  Schema.TaggedStruct("Pdf", {}),
  Schema.TaggedStruct("Saved", { url: Schema.String }),
  Schema.TaggedStruct("Article", {
    articleId: Schema.String,
    unit: Schema.optionalKey(Schema.Finite),
    paragraph: Schema.optionalKey(Schema.Finite),
    quote: Schema.optionalKey(Schema.String),
    note: Schema.optionalKey(Schema.String),
    answer: Schema.optionalKey(Schema.String),
  }),
]);
export type DeepLink = typeof DeepLink.Type;

const isDeskMinutes = Schema.is(DeskMinutes);

function numeric(value: string | null): number | undefined {
  if (value === null || !/^\d+$/.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

function articleLink(
  parts: ReadonlyArray<string>,
  query: URLSearchParams,
): DeepLink | null {
  if (parts.length !== 1) return null;
  const articleId = parts[0];
  if (articleId === undefined || articleId === "") return null;
  const unit = numeric(query.get("unit"));
  const paragraph = numeric(query.get("p") ?? query.get("paragraph"));
  const quote = query.get("quote");
  const note = query.get("note");
  const answer = query.get("answer");
  return {
    _tag: "Article",
    articleId,
    ...(unit === undefined ? {} : { unit }),
    ...(paragraph === undefined ? {} : { paragraph }),
    ...(quote === null ? {} : { quote }),
    ...(note === null ? {} : { note }),
    ...(answer === null ? {} : { answer }),
  };
}

export function parseDeepLink(raw: string): DeepLink | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol.toLowerCase() !== "lyrid-effect:") return null;
  const host = url.hostname.toLowerCase();
  const parts = url.pathname
    .split("/")
    .filter((part) => part !== "")
    .map((part) => {
      try {
        return decodeURIComponent(part);
      } catch {
        return part;
      }
    });
  const query = url.searchParams;

  if (host === "resume") return parts.length === 0 ? { _tag: "Resume" } : null;
  if (host === "listen") {
    if (parts.length > 1) return null;
    const articleId = parts[0];
    return {
      _tag: "Listen",
      ...(articleId === undefined || articleId === "" ? {} : { articleId }),
    };
  }
  if (host === "desk") {
    if (parts.length > 0) return null;
    const rawMinutes = query.get("minutes");
    if (rawMinutes === null) return { _tag: "Desk" };
    if (!/^\d+$/.test(rawMinutes)) return null;
    const minutes = Number(rawMinutes);
    if (!isDeskMinutes(minutes)) return null;
    return { _tag: "Desk", minutes };
  }
  if (host === "pdf") return parts.length === 0 ? { _tag: "Pdf" } : null;
  if (host === "saved") {
    if (parts.length > 0) return null;
    const value = query.get("url");
    if (value === null) return null;
    try {
      const target = new URL(value);
      if (target.protocol !== "http:" && target.protocol !== "https:") {
        return null;
      }
    } catch {
      return null;
    }
    return { _tag: "Saved", url: value };
  }
  if (host === "article" || host === "read" || host === "story") {
    return articleLink(parts, query);
  }
  return null;
}

export function securedUrl(value: string): string {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:") return url.toString();
    url.protocol = "https:";
    if (url.port === "80") url.port = "";
    return url.toString();
  } catch {
    return value;
  }
}
