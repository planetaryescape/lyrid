import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { DOMParser } from "@xmldom/xmldom";
import { strFromU8, unzipSync } from "fflate";
import { z } from "zod";
import { appleAnnotation } from "../convex/lib/appleBooksImport";
import { EPUB_LIMITS, resolveEpubHref } from "../convex/lib/epub/archive";

const assetRows = z.array(z.object({ ZASSETID: z.string().min(1) }));
const sourceRows = z.array(
  z.object({
    ZANNOTATIONUUID: z.string().min(1),
    ZANNOTATIONLOCATION: z.string().nullable(),
    ZANNOTATIONSELECTEDTEXT: z.string(),
    ZANNOTATIONNOTE: z.string().nullable(),
    ZANNOTATIONSTYLE: z.number().int(),
    ZANNOTATIONISUNDERLINE: z.union([z.literal(0), z.literal(1)]),
    ZANNOTATIONCREATIONDATE: z.number().finite(),
    ZANNOTATIONMODIFICATIONDATE: z.number().finite(),
  }),
);
const colours = new Map([
  [0, "yellow"],
  [1, "yellow"],
  [2, "green"],
  [3, "blue"],
  [4, "pink"],
  [5, "purple"],
]);
const appleDate = (seconds: number) =>
  new Date(Date.UTC(2001, 0, 1) + seconds * 1000).toISOString();

function publication(bytes: Uint8Array) {
  if (bytes.length > EPUB_LIMITS.archiveBytes)
    throw new Error("EPUB exceeds the archive byte limit.");
  let expanded = 0;
  let count = 0;
  const names = new Set<string>();
  const files = unzipSync(bytes, {
    filter(entry) {
      expanded += entry.originalSize;
      count++;
      if (
        count > EPUB_LIMITS.files ||
        expanded > EPUB_LIMITS.expandedBytes ||
        names.has(entry.name) ||
        !resolveEpubHref("", entry.name)
      )
        throw new Error("Unsafe, duplicate or oversized EPUB archive.");
      names.add(entry.name);
      if (
        !entry.name.endsWith(".opf") &&
        entry.name !== "META-INF/container.xml"
      )
        return false;
      if (entry.originalSize > EPUB_LIMITS.entryBytes)
        throw new Error("EPUB metadata exceeds the entry byte limit.");
      return true;
    },
  });
  const xml = (path: string) => {
    const content = files[path];
    if (!content) throw new Error("EPUB metadata is missing.");
    return new DOMParser().parseFromString(
      strFromU8(content),
      "application/xml",
    );
  };
  const rootfile = Array.from(
    xml("META-INF/container.xml").getElementsByTagName("*"),
  ).find((element) => element.localName === "rootfile");
  const path = rootfile?.getAttribute("full-path");
  if (!path || !resolveEpubHref("", path))
    throw new Error("EPUB package path is missing or unsafe.");
  const document = xml(path);
  const identifierId =
    document.documentElement?.getAttribute("unique-identifier");
  const elements = Array.from(document.getElementsByTagName("*"));
  const identifier = elements
    .find(
      (element) =>
        element.localName === "identifier" &&
        element.namespaceURI === "http://purl.org/dc/elements/1.1/" &&
        element.getAttribute("id") === identifierId,
    )
    ?.textContent?.trim();
  if (!identifier)
    throw new Error("EPUB has no unique publication identifier.");
  const text = (name: string) =>
    elements
      .filter(
        (element) =>
          element.localName === name &&
          element.namespaceURI === "http://purl.org/dc/elements/1.1/",
      )
      .map((element) => element.textContent?.trim())
      .filter(Boolean)
      .join(", ");
  return { identifier, title: text("title"), author: text("creator") };
}

function query(path: string, sql: string, parameters: readonly string[]) {
  const database = new Database(path, { readonly: true, strict: true });
  try {
    database.exec("PRAGMA query_only=ON");
    return database.query(sql).all(...parameters);
  } finally {
    database.close();
  }
}

export async function readAppleBooksSource(input: {
  readonly book: string;
  readonly library: string;
  readonly annotations: string;
}) {
  try {
    const bytes = await readFile(input.book);
    const metadata = publication(bytes);
    const matches = assetRows.parse(
      query(
        input.library,
        "SELECT ZASSETID FROM ZBKLIBRARYASSET WHERE ZEPUBID=?1 OR ZASSETID=?2",
        [metadata.identifier, metadata.identifier],
      ),
    );
    const assets = [...new Set(matches.map((row) => row.ZASSETID))];
    const assetId = assets[0];
    if (assets.length !== 1 || !assetId)
      throw new Error("EPUB does not uniquely match an Apple Books edition.");
    const rows = sourceRows.parse(
      query(
        input.annotations,
        `SELECT ZANNOTATIONUUID, ZANNOTATIONLOCATION, ZANNOTATIONSELECTEDTEXT,
          ZANNOTATIONNOTE, ZANNOTATIONSTYLE, ZANNOTATIONISUNDERLINE,
          ZANNOTATIONCREATIONDATE, ZANNOTATIONMODIFICATIONDATE
        FROM ZAEANNOTATION WHERE ZANNOTATIONASSETID=?1
          AND ZANNOTATIONTYPE=2 AND coalesce(ZANNOTATIONDELETED,0)=0
        ORDER BY ZANNOTATIONMODIFICATIONDATE DESC, Z_PK DESC`,
        [assetId],
      ),
    );
    const annotations = new Map<string, z.infer<typeof appleAnnotation>>();
    for (const row of rows) {
      if (annotations.has(row.ZANNOTATIONUUID)) continue;
      const color = colours.get(row.ZANNOTATIONSTYLE);
      if (!color || (row.ZANNOTATIONSTYLE === 0 && !row.ZANNOTATIONISUNDERLINE))
        throw new Error("Unsupported Apple Books annotation style.");
      const location = row.ZANNOTATIONLOCATION;
      annotations.set(
        row.ZANNOTATIONUUID,
        appleAnnotation.parse({
          id: row.ZANNOTATIONUUID,
          cfi:
            location?.startsWith("epubcfi(") && location.endsWith(")")
              ? location
              : null,
          sourceLocation: location,
          text: row.ZANNOTATIONSELECTEDTEXT,
          note: row.ZANNOTATIONNOTE,
          color,
          sourceStyle: row.ZANNOTATIONSTYLE,
          underline: Boolean(row.ZANNOTATIONISUNDERLINE),
          createdAt: appleDate(row.ZANNOTATIONCREATIONDATE),
          modifiedAt: appleDate(row.ZANNOTATIONMODIFICATIONDATE),
        }),
      );
    }
    const bookDigest = createHash("sha256").update(bytes).digest("hex");
    return {
      ok: true,
      bytes,
      manifest: {
        version: 1,
        title: metadata.title,
        author: metadata.author,
        assetId,
        bookDigest,
        publicationIdentifier: metadata.identifier,
        markdownSources: [],
      },
      snapshot: {
        version: 1,
        source: "apple-books",
        bookDigest,
        publicationIdentifier: metadata.identifier,
        annotations: [...annotations.values()].sort((a, b) =>
          `${a.createdAt}:${a.id}`.localeCompare(`${b.createdAt}:${b.id}`),
        ),
      },
    };
  } catch (cause) {
    if (cause instanceof z.ZodError)
      return {
        ok: false,
        error: "Apple Books source records are incomplete or invalid.",
      };
    return {
      ok: false,
      error:
        cause instanceof Error ? cause.message : "Apple Books export failed.",
    };
  }
}
