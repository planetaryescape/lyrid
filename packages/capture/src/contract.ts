import { z } from "zod";

export const MAX_REQUEST_BYTES = 2_000_000;
export const httpUrlSchema = z
  .string()
  .max(2048)
  .refine((value) => {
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
  });

export const articleSchema = z
  .strictObject({
    externalId: z.string().trim().min(1).max(200),
    title: z.string().trim().min(1).max(500),
    html: z.string().min(1).max(MAX_REQUEST_BYTES),
    url: httpUrlSchema.optional(),
    author: z.string().trim().max(200).optional(),
    publishedAt: z.number().int().positive().optional(),
  })
  .refine((value) => byteLength(value) <= MAX_REQUEST_BYTES);

export type Article = z.infer<typeof articleSchema>;

export const extractedSchema = z.strictObject({
  title: z.string().trim().min(1).max(500),
  html: z.string().min(1).max(MAX_REQUEST_BYTES),
  url: httpUrlSchema,
  author: z.string().trim().max(200).optional(),
});

export const receiptSchema = z.strictObject({
  articleId: z.string().regex(/^[a-zA-Z0-9_-]{1,200}$/),
  readUrl: httpUrlSchema,
  created: z.boolean(),
});

export type Receipt = z.infer<typeof receiptSchema>;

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
