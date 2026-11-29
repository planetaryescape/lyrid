import { v } from "convex/values";
import { z } from "zod";

const timestamp = z.iso.datetime({ offset: true }).nullable();

export const appleAnnotation = z.strictObject({
  id: z.string().min(1).max(200),
  cfi: z.string().nullable(),
  sourceLocation: z.string().nullable(),
  text: z
    .string()
    .min(1)
    .max(32_000)
    .refine((text) => /\S/u.test(text)),
  note: z.string().max(32_000).nullable(),
  color: z.enum(["yellow", "green", "blue", "pink", "purple"]),
  sourceStyle: z.number().int().nullable(),
  underline: z.boolean(),
  createdAt: timestamp,
  modifiedAt: timestamp,
});

export const appleBooksProvenance = v.object({
  assetId: v.string(),
  bookDigest: v.string(),
  annotationId: v.string(),
  cfi: v.union(v.string(), v.null()),
  sourceLocation: v.union(v.string(), v.null()),
  sourceStyle: v.union(v.number(), v.null()),
  originalColor: v.string(),
  originalNote: v.union(v.string(), v.null()),
  createdAt: v.union(v.string(), v.null()),
  modifiedAt: v.union(v.string(), v.null()),
});

export const importedDocumentProvenance = v.object({
  key: v.string(),
  sha256: v.string(),
  paths: v.array(v.string()),
});

export const appleBooksBatch = z.strictObject({
  assetId: z.string().min(1).max(200),
  bookDigest: z.string().regex(/^[a-f0-9]{64}$/u),
  annotations: z
    .array(
      z.strictObject({
        original: appleAnnotation,
        unitIndex: z.number().int().nonnegative(),
      }),
    )
    .max(100),
  documents: z
    .array(
      z.strictObject({
        sha256: z.string().regex(/^[a-f0-9]{64}$/u),
        paths: z.array(z.string().min(1)).min(1).max(10),
        title: z.string().min(1).max(200),
        html: z.string().max(64_000),
        plain: z.string().min(1).max(32_000),
      }),
    )
    .max(10),
});

export function normalizeAppleQuote(text: string): string {
  return text.normalize("NFKC").replace(/\s+/gu, " ").trim();
}

export function plainNoteHtml(text: string): string {
  const escaped = text.replace(/[&<>"']/gu, (character) => {
    switch (character) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
  return `<p>${escaped.replace(/\r?\n/gu, "<br>")}</p>`;
}

export function placeAppleAnnotation(
  annotation: z.infer<typeof appleAnnotation>,
  units: readonly {
    content: string;
    sourceSpans?: readonly { spineIndex: number }[];
  }[],
) {
  const quote = normalizeAppleQuote(annotation.text);
  const cfiSpine = annotation.cfi?.match(/^epubcfi\(\/6\/(\d+)/u);
  const spineIndex = cfiSpine ? Number(cfiSpine[1]) / 2 - 1 : undefined;
  const matches = units.flatMap((unit, unitIndex) => {
    const content = normalizeAppleQuote(unit.content);
    const offset = content.indexOf(quote);
    if (offset < 0 || content.lastIndexOf(quote) !== offset) return [];
    return [
      {
        unitIndex,
        matchesSpine: unit.sourceSpans?.some(
          (span) => span.spineIndex === spineIndex,
        ),
      },
    ];
  });
  const anchored = matches.filter((match) => match.matchesSpine);
  if (anchored.length === 1) return { unitIndex: anchored[0]?.unitIndex };
  if (matches.length === 1) return { unitIndex: matches[0]?.unitIndex };
  return {};
}
