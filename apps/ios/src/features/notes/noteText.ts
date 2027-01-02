import { Effect, Schema } from "effect";
import { AccountApi } from "../../account/AccountApi";

export const HeaderArticle = Schema.Struct({
  title: Schema.String,
  url: Schema.String,
});

export const ArticleHeader = Schema.Struct({
  articleId: Schema.String,
  article: Schema.NullOr(HeaderArticle),
});

export type ArticleHeaderValue = typeof ArticleHeader.Type;

export const fetchArticleHeaders = (articleIds: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const api = yield* AccountApi;
    const unique = [...new Set(articleIds)];
    const results: Array<ArticleHeaderValue> = [];
    for (let index = 0; index < unique.length; index += 8) {
      const chunk = unique.slice(index, index + 8);
      const rows = yield* api.query(
        "articleMetadata:headers",
        { articleIds: chunk },
        Schema.Array(ArticleHeader),
      );
      results.push(...rows);
    }
    return results;
  });

export function plainToHtml(text: string): string {
  const escaped = text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
  const blocks = escaped
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter((block) => block.length > 0);
  if (blocks.length === 0) return "<p></p>";
  return blocks
    .map((block) => `<p>${block.replaceAll("\n", "<br>")}</p>`)
    .join("");
}

export function shortDate(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

export function hostOf(url: string): string | null {
  try {
    const host = new URL(url).hostname;
    return host.startsWith("www.") ? host.slice(4) : host;
  } catch {
    return null;
  }
}

const MARGIN_KINDS: Readonly<
  Record<string, { readonly name: string; readonly family: string }>
> = {
  tension: { name: "Tension", family: "pushback" },
  fallacy: { name: "Fallacy", family: "pushback" },
  assumption: { name: "Assumption", family: "pushback" },
  unsupported: { name: "Unsupported", family: "pushback" },
  other_explanation: { name: "Other explanation", family: "pushback" },
  strong_point: { name: "Strong point", family: "support" },
  crux: { name: "Crux", family: "support" },
  cross_reference: { name: "Connection", family: "connection" },
  context: { name: "Context", family: "connection" },
  question: { name: "Question", family: "connection" },
};

export function marginKindInfo(
  type: string,
  fallacyName?: string | null,
): { readonly label: string; readonly family: string | null } {
  const entry = MARGIN_KINDS[type];
  if (!entry) return { label: "Note", family: null };
  const label =
    type === "fallacy" && fallacyName
      ? `${entry.name} · ${fallacyName}`
      : entry.name;
  return { label, family: entry.family };
}

export function annotationPlace(
  type: string,
  articleRefId: string | null | undefined,
  family: string | null,
): string {
  if (type === "cross_reference") {
    return articleRefId ? "in your library" : "in your notes";
  }
  if (type === "question") return "for you";
  return family ?? "";
}

export function annotationInvitation(
  type: string,
  family: string | null,
): string {
  if (type === "question") return "Write your reflection";
  if (family === "pushback") return "Where do you land on this?";
  return "Add your thoughts";
}

export function answerLabel(
  mode: string,
  annotation?: {
    readonly type: string;
    readonly fallacyName?: string | null;
  } | null,
): string {
  if (annotation) {
    return marginKindInfo(annotation.type, annotation.fallacyName).label;
  }
  if (mode === "explain") return "Explain";
  if (mode === "simplify") return "Simplify";
  if (mode === "define") return "Define";
  if (mode === "article") return "Ask the article";
  return "Ask";
}

export function ideaKindLabel(kind: string): string {
  if (kind === "note") return "Your note";
  if (kind === "highlight") return "Your highlight";
  if (kind === "answer") return "Lyrid’s answer, kept";
  if (kind === "vault") return "From your vault";
  if (kind === "article") return "Article";
  return "Idea";
}

export function ideaSymbol(kind: string): string {
  if (kind === "note") return "pencil.line";
  if (kind === "highlight") return "highlighter";
  if (kind === "answer") return "text.bubble";
  if (kind === "vault") return "archivebox";
  return "book.pages";
}
