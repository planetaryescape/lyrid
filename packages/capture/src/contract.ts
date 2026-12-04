import { Schema, type SchemaAST } from "effect";

export const MAX_REQUEST_BYTES = 2_000_000;
export const httpUrlSchema = Schema.String.check(
  Schema.isMaxLength(2048),
  Schema.makeFilter((value) => {
    try {
      const url = new URL(value);
      return (
        ["https:", "http:"].includes(url.protocol) &&
        !url.username &&
        !url.password
      );
    } catch {
      return false;
    }
  }),
);

export const articleSchema = Schema.Struct({
  externalId: Schema.Trim.check(Schema.isBetweenLength(1, 200)),
  title: Schema.Trim.check(Schema.isBetweenLength(1, 500)),
  html: Schema.String.check(Schema.isBetweenLength(1, MAX_REQUEST_BYTES)),
  url: Schema.optionalKey(httpUrlSchema),
  author: Schema.optionalKey(Schema.Trim.check(Schema.isMaxLength(200))),
  publishedAt: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
}).check(Schema.makeFilter((value) => byteLength(value) <= MAX_REQUEST_BYTES));

export type Article = typeof articleSchema.Type;

export const extractedSchema = Schema.Struct({
  title: articleSchema.fields.title,
  html: articleSchema.fields.html,
  url: httpUrlSchema,
  author: articleSchema.fields.author,
});

export const receiptSchema = Schema.Struct({
  articleId: Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_-]{1,200}$/)),
  readUrl: httpUrlSchema,
  created: Schema.Boolean,
});

export type Receipt = typeof receiptSchema.Type;

export const strict = {
  onExcessProperty: "error",
} satisfies SchemaAST.ParseOptions;

export function byteLength(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

export function parseReaderOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    const local = ["localhost", "127.0.0.1"].includes(url.hostname);
    if (
      (url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash ||
      url.hostname.includes("*")
    ) {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

export function safeReadUrl(receipt: Receipt, origin: string): string | null {
  const url = new URL(receipt.readUrl);
  if (
    url.origin !== origin ||
    url.pathname !== `/read/${receipt.articleId}` ||
    url.search ||
    url.hash
  ) {
    return null;
  }
  return url.href;
}
