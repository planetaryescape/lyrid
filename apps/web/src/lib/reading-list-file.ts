import {
  READING_LIST_LIMIT,
  type ReadingListEntry,
  uniqueReadingList,
} from "@marginalia/backend/reading-list";
import { Unzip, UnzipInflate } from "fflate";
import {
  noLinks,
  type Parsed,
  parseText,
  tooLarge,
} from "./reading-list-formats";

export type ReadingListPreview = ReturnType<typeof uniqueReadingList> & {
  source: string;
  folders?: Map<string, ReadingListEntry[]>;
};
const MAX_FILE_BYTES = 128 * 1024 * 1024;
const MAX_CONTENT_BYTES = 48 * 1024 * 1024;

function archive(bytes: Uint8Array) {
  const files: Parsed[] = [];
  let size = 0;
  let rows = 0;
  let count = 0;
  let pending = 0;
  let group: string | undefined;
  let failure: Error | undefined;
  const zip = new Unzip((file) => {
    const name = file.name.split("/").at(-1) ?? "";
    if (file.name.includes("__MACOSX")) return;
    const part = /^part_?\d+\.csv$/iu.test(name)
      ? "Pocket"
      : /^metadata_\d+_to_\d+\.json$/iu.test(name)
        ? "Omnivore"
        : null;
    const supported =
      /^(?:(?:bookmarks?|ril_export|pocket|readlater|reading[ _-]?list|favorites|raindrop(?:\.io)?)(?:[ _-][\w -]+)?\.html?|(?:links|goodlinks|bookmarks|items|karakeep-export-[\dT:.Z_-]+)\.json|(?:matter|articles|library|reading[ _-]?history|instapaper|readwise|raindrop(?:\.io)?|bookmarks|reader|pocket)(?:[ _-][\w -]+)?\.csv)$/iu;
    if (!part && !supported.test(name)) return;
    const groupKey = file.name.slice(0, -name.length) + (part ?? name);
    if (group !== undefined && (!part || group !== groupKey)) {
      throw new Error(
        "This ZIP has more than one reading list. Open it and choose one list to import.",
      );
    }
    group = groupKey;
    if (++count > 200 || (file.originalSize ?? 0) > MAX_CONTENT_BYTES - size)
      throw new Error(tooLarge);
    pending++;
    let text = "";
    const decoder = new TextDecoder();
    file.ondata = (error, chunk, final) => {
      if (error)
        throw (
          failure ??
          new Error(
            "Couldn’t open that ZIP. Try an uncompressed CSV or HTML file.",
          )
        );
      size += chunk.length;
      if (size > MAX_CONTENT_BYTES) throw new Error(tooLarge);
      text += decoder.decode(chunk, { stream: !final });
      if (!final) return;
      pending--;
      try {
        const parsed = parseText(name, text);
        if (part && parsed.entries.length && parsed.source !== part)
          throw new Error(
            "Unrecognized export part. Open the ZIP and choose a single reading list.",
          );
        rows += parsed.entries.length;
        if (rows > READING_LIST_LIMIT) throw new Error(tooLarge);
        files.push(parsed);
      } catch (error) {
        failure = error instanceof Error ? error : new Error(noLinks);
        throw failure;
      }
    };
    file.start();
  });
  zip.register(UnzipInflate);
  for (let at = 0; at < bytes.length; at += 16384)
    zip.push(bytes.subarray(at, at + 16384), at + 16384 >= bytes.length);
  if (pending || !files.length)
    throw new Error(
      "No reading list found in the ZIP. Open it and choose the bookmarks or article list.",
    );
  return {
    source: files[0].source,
    entries: files.flatMap((file) => file.entries),
  };
}

export function readReadingList(
  name: string,
  bytes: Uint8Array,
): ReadingListPreview {
  if (bytes.length > MAX_FILE_BYTES) throw new Error(tooLarge);
  const parsed =
    bytes[0] === 80 && bytes[1] === 75
      ? archive(bytes)
      : parseText(name, new TextDecoder().decode(bytes));
  const result = uniqueReadingList(parsed.entries);
  if (!result.entries.length) throw new Error(noLinks);
  const folders = new Map<string, ReadingListEntry[]>();
  for (const entry of parsed.entries) {
    const names = entry.memberships ?? (entry.folder ? [entry.folder] : []);
    for (const name of new Set(names)) {
      if (!name) continue;
      const links = folders.get(name) ?? [];
      links.push({ ...entry, folder: name });
      folders.set(name, links);
    }
  }
  for (const [name, links] of folders) {
    const group = uniqueReadingList(links).entries;
    if (group.length) folders.set(name, group);
    else folders.delete(name);
  }
  return { ...result, source: parsed.source, folders };
}

export async function previewReadingList(file: File) {
  if (file.size > MAX_FILE_BYTES) throw new Error(tooLarge);
  return readReadingList(file.name, new Uint8Array(await file.arrayBuffer()));
}
