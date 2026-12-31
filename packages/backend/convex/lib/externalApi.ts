import { z } from "zod";
import { colorSchema } from "./readingApi";

// Requests over this are refused before parsing; stored HTML is capped again
// after slimming (lib/ingest.ts)
export const MAX_ARTICLE_REQUEST_BYTES = 2_000_000;

/** Articles the Chromium extension saved, and the only ones it may undo. */
export const EXTENSION_EXTERNAL_PREFIX = "marginalia:chromium:";
export const EXTENSION_GUID_PREFIX = `external:${EXTENSION_EXTERNAL_PREFIX}`;

/**
 * An article another app sends in with its HTML already extracted. The
 * sender's `externalId` makes the request idempotent: sending the same ID
 * again returns the article it created the first time.
 */
export const externalArticleSchema = z.object({
  externalId: z.string().trim().min(1).max(200),
  title: z.string().trim().min(1).max(500),
  html: z.string().min(1).max(MAX_ARTICLE_REQUEST_BYTES),
  url: z
    .url({ protocol: /^https?$/ })
    .max(2048)
    .optional(),
  author: z.string().trim().max(200).optional(),
  publishedAt: z.number().int().positive().optional(),
});

export type ExternalArticle = z.infer<typeof externalArticleSchema>;

const utf8Encoder = new TextEncoder();

export const externalHighlightSchema = z.object({
  text: z
    .string()
    .trim()
    .min(1)
    .refine(
      (value) =>
        utf8Encoder.encode(value.replace(/\s+/g, " ").trim()).byteLength <=
        32_000,
    ),
  kind: z.enum(["highlight", "underline"]).optional(),
  color: colorSchema.optional(),
  prefix: z.string().max(400).optional(),
  suffix: z.string().max(400).optional(),
  clientKey: z.string().trim().min(1).max(128).optional(),
});

export type ExternalHighlight = z.infer<typeof externalHighlightSchema>;

export const externalNoteSchema = externalHighlightSchema.extend({
  note: z.string().trim().min(1).max(12_000),
  clientKey: z.string().trim().min(1).max(128),
  highlightId: z.string().trim().min(1).max(128).optional(),
});

export type ExternalNote = z.infer<typeof externalNoteSchema>;

export const externalLinkSchema = z.object({
  externalId: z.string().trim().min(1).max(200),
  url: z.url({ protocol: /^https?$/ }).max(2048),
});

export type ExternalLink = z.infer<typeof externalLinkSchema>;

export const externalPdfUploadUrlSchema = z.object({
  sha256: z.string().regex(/^[0-9a-f]{64}$/i),
  size: z.number().int().min(1),
});

export const externalPdfStartSchema = z.object({
  externalId: z.string().trim().min(1).max(200),
  storageId: z.string().trim().min(1).max(200),
  fileName: z.string().trim().min(1).max(200),
  url: z
    .url({ protocol: /^https?$/ })
    .max(2048)
    .optional(),
});

export function externalGuid(externalId: string): string {
  return `external:${externalId}`;
}

export function highlightsPathArticleId(
  pathname: string,
  notes = false,
): string | null {
  const pattern = notes
    ? /^\/api\/v1\/articles\/([^/]+)\/notes\/?$/
    : /^\/api\/v1\/articles\/([^/]+)\/highlights\/?$/;
  const match = pattern.exec(pathname);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

export function highlightItemPath(
  pathname: string,
): { articleId: string; highlightId: string } | null {
  const match = /^\/api\/v1\/articles\/([^/]+)\/highlights\/([^/]+)\/?$/.exec(
    pathname,
  );
  if (!match) return null;
  try {
    return {
      articleId: decodeURIComponent(match[1]),
      highlightId: decodeURIComponent(match[2]),
    };
  } catch {
    return null;
  }
}

export function pdfImportPathId(pathname: string): string | null {
  const match = /^\/api\/v1\/pdfs\/([^/]+)\/?$/.exec(pathname);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

export function articlePathId(pathname: string): string | null {
  const match = /^\/api\/v1\/articles\/([^/]+)\/?$/.exec(pathname);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

export function bearerToken(header: string | null): string | null {
  const match = /^Bearer\s+(\S+)$/.exec(header ?? "");
  return match ? match[1] : null;
}
