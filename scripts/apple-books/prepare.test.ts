import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true })),
  );
});
const digest = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

async function prepare(original: boolean) {
  const root = await mkdtemp(join(tmpdir(), "marginalia-prepare-"));
  roots.push(root);
  const directory = join(root, ".local/books");
  await mkdir(directory, { recursive: true });
  const bytes = zipSync(
    {
      mimetype: strToU8("application/epub+zip"),
      "META-INF/container.xml": strToU8(
        '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
      ),
      "book.opf": strToU8(
        '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">generated-edition</dc:identifier><dc:title>Generated book</dc:title></metadata><manifest><item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/><item id="font" href="font.woff" media-type="font/woff"/></manifest><spine><itemref idref="chapter"/></spine></package>',
      ),
      "chapter.xhtml": strToU8(
        '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Generated</title></head><body><p>Generated source text.</p></body></html>',
      ),
      "font.woff": strToU8("generated unused font"),
    },
    { level: 0 },
  );
  const bookDigest = digest(bytes);
  await writeFile(join(directory, "current.epub"), bytes);
  await writeFile(
    join(directory, "current.annotations.json"),
    JSON.stringify({
      version: 1,
      source: "apple-books",
      bookDigest,
      publicationIdentifier: "generated-edition",
      annotations: [],
    }),
  );
  await writeFile(
    join(root, "manifest.json"),
    JSON.stringify({
      assetId: "generated-asset",
      bookDigest,
      markdownSources: [],
    }),
  );
  const child = Bun.spawn(
    [
      process.execPath,
      fileURLToPath(
        new URL(
          "../../packages/backend/scripts/apple-books-prepare.ts",
          import.meta.url,
        ),
      ),
      root,
      ...(original ? ["--original"] : []),
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const [out, error, status] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  expect(error).toBe("");
  expect(status).toBe(0);
  expect(digest(await readFile(join(directory, "current.epub")))).toBe(
    bookDigest,
  );
  const prepared: unknown = JSON.parse(
    await readFile(join(root, "prepared.json"), "utf8"),
  );
  const output: unknown = JSON.parse(out);
  return {
    bytes,
    upload: await readFile(join(directory, "marginalia-import.epub")),
    prepared,
    output,
  };
}

test("original-byte preparation preserves every upload byte and its source binding", async () => {
  const result = await prepare(true);
  expect(result.upload).toEqual(result.bytes);
  expect(result.prepared).toMatchObject({
    preserveOriginal: true,
    sourceDigest: digest(result.bytes),
    importDigest: digest(result.bytes),
    omittedFonts: [],
  });
  expect(result.output).toMatchObject({
    preparedOnly: true,
    sourceUnchanged: true,
    uploadMatchesOriginal: true,
  });
});

test("default preparation retains its existing font-omitting behavior", async () => {
  const result = await prepare(false);
  expect(result.upload).not.toEqual(result.bytes);
  expect(result.prepared).toMatchObject({
    preserveOriginal: false,
    omittedFonts: ["font.woff"],
  });
  const files = unzipSync(result.upload);
  expect(files["font.woff"]).toBeUndefined();
  expect(strFromU8(files["book.opf"] ?? new Uint8Array())).not.toContain(
    'href="font.woff"',
  );
  expect(result.output).toMatchObject({
    sourceUnchanged: true,
    uploadMatchesOriginal: false,
  });
});
