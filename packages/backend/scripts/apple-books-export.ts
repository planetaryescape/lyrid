import { mkdir, readdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { readAppleBooksSource } from "./apple-books-export-source";

async function defaultDatabase(directory: string) {
  const root = join(
    homedir(),
    "Library/Containers/com.apple.iBooksX/Data/Documents",
    directory,
  );
  const files = (await readdir(root)).filter((file) =>
    file.endsWith(".sqlite"),
  );
  const file = files[0];
  if (files.length !== 1 || !file)
    throw new Error(
      `Expected one Apple Books ${directory} database; pass its path explicitly.`,
    );
  return join(root, file);
}

async function main() {
  process.umask(0o077);
  const { values } = parseArgs({
    options: {
      book: { type: "string" },
      output: { type: "string" },
      "library-db": { type: "string" },
      "annotations-db": { type: "string" },
    },
  });
  if (!values.book || !values.output)
    throw new Error(
      "Usage: bun scripts/apple-books-export.ts --book /path/book.epub --output /new/private/staging [--library-db PATH --annotations-db PATH]",
    );
  const result = await readAppleBooksSource({
    book: resolve(values.book),
    library: values["library-db"] ?? (await defaultDatabase("BKLibrary")),
    annotations:
      values["annotations-db"] ?? (await defaultDatabase("AEAnnotation")),
  });
  if (!result.ok || !result.snapshot || !result.manifest || !result.bytes)
    throw new Error(result.error ?? "Apple Books export failed.");
  const root = resolve(values.output);
  await mkdir(root, { mode: 0o700 });
  await mkdir(join(root, ".local/books"), { recursive: true, mode: 0o700 });
  await writeFile(join(root, ".local/books/current.epub"), result.bytes, {
    flag: "wx",
    mode: 0o600,
  });
  await writeFile(
    join(root, ".local/books/current.annotations.json"),
    `${JSON.stringify(result.snapshot, null, 2)}\n`,
    { flag: "wx", mode: 0o600 },
  );
  await writeFile(
    join(root, "manifest.json"),
    `${JSON.stringify(result.manifest, null, 2)}\n`,
    { flag: "wx", mode: 0o600 },
  );
  console.log(
    JSON.stringify({
      stagedOnly: true,
      title: result.manifest.title,
      annotations: result.snapshot.annotations.length,
      attachedNotes: result.snapshot.annotations.filter(
        (annotation) => annotation.note,
      ).length,
      underlines: result.snapshot.annotations.filter(
        (annotation) => annotation.underline,
      ).length,
      unlinked: result.snapshot.annotations.filter(
        (annotation) => !annotation.cfi,
      ).length,
    }),
  );
}

await main().catch((cause: unknown) => {
  console.error(
    cause instanceof Error ? cause.message : "Apple Books export failed.",
  );
  process.exitCode = 1;
});
