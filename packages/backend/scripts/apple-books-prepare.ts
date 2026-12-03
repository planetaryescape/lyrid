import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { z } from "zod";
import {
  appleAnnotation,
  appleBooksBatch,
  placeAppleAnnotation,
  plainNoteHtml,
} from "../convex/lib/appleBooksImport";
import { EPUB_LIMITS } from "../convex/lib/epub/archive";
import { parseMarginaliaImport } from "../convex/lib/epub/engineAdapter";

const snapshotSchema = z.strictObject({
  version: z.literal(1),
  source: z.literal("apple-books"),
  bookDigest: z.string().regex(/^[a-f0-9]{64}$/u),
  publicationIdentifier: z.string().min(1),
  annotations: z.array(appleAnnotation).max(100),
});
const manifestSchema = z.object({
  assetId: z.string().min(1),
  bookDigest: z.string(),
  markdownSources: z
    .array(
      z.object({
        sha256: z.string(),
        file: z.string().min(1),
        sources: z.array(z.string()).min(1),
      }),
    )
    .max(10),
});
const digest = (bytes: Uint8Array | string) =>
  createHash("sha256").update(bytes).digest("hex");

async function main() {
  const [directory, mode, ...extra] = process.argv.slice(2);
  if (
    !directory ||
    (mode !== undefined && mode !== "--original") ||
    extra.length
  )
    throw new Error(
      "Usage: bun scripts/apple-books-prepare.ts PRIVATE_STAGING_DIRECTORY [--original]",
    );
  process.umask(0o077);
  const root = resolve(directory);
  const inputPath = resolve(root, ".local/books/current.epub");
  const bytes = await readFile(inputPath);
  if (bytes.length > EPUB_LIMITS.archiveBytes)
    throw new Error("EPUB exceeds the archive byte limit.");
  const snapshot = snapshotSchema.parse(
    JSON.parse(
      await readFile(
        resolve(root, ".local/books/current.annotations.json"),
        "utf8",
      ),
    ),
  );
  const manifest = manifestSchema.parse(
    JSON.parse(await readFile(resolve(root, "manifest.json"), "utf8")),
  );
  if (
    digest(bytes) !== snapshot.bookDigest ||
    manifest.bookDigest !== snapshot.bookDigest
  )
    throw new Error("Staged EPUB and annotation checksums differ.");
  const omittedFonts: string[] = [];
  const preserveOriginal = mode === "--original";
  let projected: Uint8Array = bytes;
  if (!preserveOriginal) {
    const names = new Set<string>();
    let count = 0;
    let total = 0;
    const files = unzipSync(bytes, {
      filter: (entry) => {
        if (
          names.has(entry.name) ||
          entry.name.startsWith("/") ||
          /[\\\p{Cc}?#]/u.test(entry.name) ||
          entry.name.split("/").some((part) => part === "." || part === "..")
        )
          throw new Error("Unsafe or duplicate EPUB entry.");
        names.add(entry.name);
        count++;
        total += entry.originalSize;
        if (count > EPUB_LIMITS.files || total > EPUB_LIMITS.expandedBytes)
          throw new Error("EPUB exceeds expanded archive limits.");
        if (/\.(?:otf|ttf|woff2?)$/iu.test(entry.name)) {
          omittedFonts.push(entry.name);
          return false;
        }
        if (entry.originalSize > EPUB_LIMITS.entryBytes)
          throw new Error("A non-font entry exceeds the reader byte limit.");
        return true;
      },
    });
    for (const [path, content] of Object.entries(files)) {
      if (!path.endsWith(".opf")) continue;
      const document = new DOMParser().parseFromString(
        strFromU8(content),
        "application/xml",
      );
      const items = Array.from(document.getElementsByTagName("*"));
      for (const item of items) {
        if (
          item.localName === "item" &&
          /\.(?:otf|ttf|woff2?)$/iu.test(item.getAttribute("href") ?? "")
        )
          item.parentNode?.removeChild(item);
      }
      files[path] = strToU8(new XMLSerializer().serializeToString(document));
    }
    const mimetype = files.mimetype;
    if (!mimetype || strFromU8(mimetype) !== "application/epub+zip")
      throw new Error("Invalid EPUB mimetype.");
    const ordered: Record<string, Uint8Array> = { mimetype };
    for (const name of Object.keys(files)
      .filter((name) => name !== "mimetype")
      .sort())
      ordered[name] = files[name];
    projected = zipSync(ordered, {
      level: 0,
      mtime: new Date("1980-01-01T00:00:00Z"),
    });
  }
  const parsed = await parseMarginaliaImport(projected);
  if (!parsed.ok)
    throw new Error(
      `Reader refused projection: ${parsed.diagnostic?.code ?? parsed.reason}`,
    );
  if (parsed.value.metadata.identifier !== snapshot.publicationIdentifier)
    throw new Error("Projection changed the publication identifier.");
  const annotations = snapshot.annotations.map((original) => {
    const placement = placeAppleAnnotation(original, parsed.value.units);
    if (placement.unitIndex === undefined)
      throw new Error(
        "A quote could not be uniquely placed; no live import attempted.",
      );
    return { original, unitIndex: placement.unitIndex };
  });
  const documents = [];
  for (const source of manifest.markdownSources) {
    const path = resolve(root, source.file);
    if (!path.startsWith(root + sep))
      throw new Error("Note path escapes the private staging directory.");
    const plain = await readFile(path, "utf8");
    if (digest(plain) !== source.sha256)
      throw new Error("Source note checksum differs.");
    documents.push({
      sha256: source.sha256,
      paths: source.sources,
      title:
        plain
          .split("\n")
          .find((line) => /^# /u.test(line))
          ?.slice(2) ?? "Imported book note",
      plain,
      html: plainNoteHtml(plain),
    });
  }
  const batch = appleBooksBatch.parse({
    assetId: manifest.assetId,
    bookDigest: snapshot.bookDigest,
    annotations,
    documents,
  });
  await writeFile(
    resolve(root, ".local/books/marginalia-import.epub"),
    projected,
    { mode: 0o600 },
  );
  await writeFile(
    resolve(root, "prepared.json"),
    `${JSON.stringify(
      {
        sourceDigest: snapshot.bookDigest,
        importDigest: digest(projected),
        preserveOriginal,
        omittedFonts,
        title: parsed.value.metadata.title,
        author: parsed.value.metadata.creators.join(", "),
        unitCount: parsed.value.units.length,
        batch,
      },
      null,
      2,
    )}\n`,
    { mode: 0o600 },
  );
  console.log(
    JSON.stringify({
      preparedOnly: true,
      units: parsed.value.units.length,
      annotations: annotations.length,
      documents: documents.length,
      omittedUnusedFonts: omittedFonts.length,
      sourceUnchanged:
        digest(await readFile(inputPath)) === snapshot.bookDigest,
      uploadMatchesOriginal: digest(projected) === snapshot.bookDigest,
    }),
  );
}

await main();
