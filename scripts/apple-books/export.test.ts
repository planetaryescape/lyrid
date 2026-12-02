import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { readAppleBooksSource } from "../../packages/backend/scripts/apple-books-export-source";
import { verifyAttachedNotes } from "../../packages/backend/scripts/apple-books-verify-notes";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true })),
  );
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "marginalia-apple-books-"));
  roots.push(root);
  const input = {
    book: join(root, "source.epub"),
    library: join(root, "library.sqlite"),
    annotations: join(root, "annotations.sqlite"),
  };
  await writeFile(
    input.book,
    zipSync({
      mimetype: strToU8("application/epub+zip"),
      "META-INF/container.xml": strToU8(
        '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>',
      ),
      "book.opf": strToU8(
        '<package unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">edition-1</dc:identifier><dc:title>Test Book</dc:title><dc:creator>Test Author</dc:creator></metadata></package>',
      ),
    }),
  );
  const library = new Database(input.library);
  library.exec("CREATE TABLE ZBKLIBRARYASSET (ZEPUBID TEXT, ZASSETID TEXT)");
  library.exec("INSERT INTO ZBKLIBRARYASSET VALUES ('edition-1','asset-1')");
  library.close();
  const annotations = new Database(input.annotations);
  annotations.exec(`CREATE TABLE ZAEANNOTATION (
    Z_PK INTEGER PRIMARY KEY, ZANNOTATIONUUID TEXT, ZANNOTATIONASSETID TEXT,
    ZANNOTATIONTYPE INTEGER, ZANNOTATIONDELETED INTEGER,
    ZANNOTATIONLOCATION TEXT, ZANNOTATIONSELECTEDTEXT TEXT, ZANNOTATIONNOTE TEXT,
    ZANNOTATIONSTYLE INTEGER, ZANNOTATIONISUNDERLINE INTEGER,
    ZANNOTATIONCREATIONDATE REAL, ZANNOTATIONMODIFICATIONDATE REAL
  )`);
  const insert = annotations.query(
    "INSERT INTO ZAEANNOTATION VALUES (?,?,'asset-1',2,0,'epubcfi(/6/2!/4/2)','Source quote',?,5,0,0,?)",
  );
  insert.run(1, "mark-1", "Old note", 1);
  insert.run(2, "mark-1", "Attached <note>", 2);
  annotations.exec(`INSERT INTO ZAEANNOTATION VALUES
    (3,'underline-1','asset-1',2,0,NULL,'Underlined quote',NULL,0,1,0,3),
    (4,'deleted','asset-1',2,1,NULL,'Deleted quote',NULL,1,0,0,4),
    (5,'other-book','asset-2',2,0,NULL,'Other quote',NULL,1,0,0,5)`);
  annotations.close();
  return input;
}

test("exports the matching edition, newest source IDs, notes and underlines without changing source files", async () => {
  const input = await fixture();
  const before = await Promise.all(
    Object.values(input).map((path) => readFile(path)),
  );
  const result = await readAppleBooksSource(input);
  expect(result.ok).toBe(true);
  expect(result.manifest).toMatchObject({
    title: "Test Book",
    author: "Test Author",
    assetId: "asset-1",
    bookDigest: createHash("sha256")
      .update(before[0] ?? "")
      .digest("hex"),
    markdownSources: [],
  });
  expect(result.snapshot?.annotations).toEqual([
    {
      id: "mark-1",
      cfi: "epubcfi(/6/2!/4/2)",
      sourceLocation: "epubcfi(/6/2!/4/2)",
      text: "Source quote",
      note: "Attached <note>",
      color: "purple",
      sourceStyle: 5,
      underline: false,
      createdAt: "2001-01-01T00:00:00.000Z",
      modifiedAt: "2001-01-01T00:00:02.000Z",
    },
    {
      id: "underline-1",
      cfi: null,
      sourceLocation: null,
      text: "Underlined quote",
      note: null,
      color: "yellow",
      sourceStyle: 0,
      underline: true,
      createdAt: "2001-01-01T00:00:00.000Z",
      modifiedAt: "2001-01-01T00:00:03.000Z",
    },
  ]);
  expect(
    await Promise.all(Object.values(input).map((path) => readFile(path))),
  ).toEqual(before);
});

test("refuses ambiguous editions and unsupported styles rather than guessing", async () => {
  const input = await fixture();
  const library = new Database(input.library);
  library.exec("INSERT INTO ZBKLIBRARYASSET VALUES ('edition-1','asset-2')");
  library.close();
  expect(await readAppleBooksSource(input)).toMatchObject({
    ok: false,
    error: "EPUB does not uniquely match an Apple Books edition.",
  });
  const reset = new Database(input.library);
  reset.exec("DELETE FROM ZBKLIBRARYASSET WHERE ZASSETID='asset-2'");
  reset.close();
  const annotations = new Database(input.annotations);
  annotations.exec("UPDATE ZAEANNOTATION SET ZANNOTATIONSTYLE=99 WHERE Z_PK=2");
  annotations.close();
  expect(await readAppleBooksSource(input)).toMatchObject({
    ok: false,
    error: "Unsupported Apple Books annotation style.",
  });
});

test("does not create missing source databases", async () => {
  const input = await fixture();
  const missing = `${input.library}.missing`;
  expect((await readAppleBooksSource({ ...input, library: missing })).ok).toBe(
    false,
  );
  expect(await Bun.file(missing).exists()).toBe(false);
});

test("stages private EPUB and annotation files once and refuses to overwrite them", async () => {
  const input = await fixture();
  const output = join(input.book, "..", "staged");
  const command = [
    process.execPath,
    new URL(
      "../../packages/backend/scripts/apple-books-export.ts",
      import.meta.url,
    ).pathname,
    "--book",
    input.book,
    "--library-db",
    input.library,
    "--annotations-db",
    input.annotations,
    "--output",
    output,
  ];
  const first = Bun.spawn(command, { stdout: "pipe", stderr: "pipe" });
  expect(await first.exited).toBe(0);
  expect(JSON.parse(await new Response(first.stdout).text())).toMatchObject({
    stagedOnly: true,
    annotations: 2,
    attachedNotes: 1,
    underlines: 1,
    unlinked: 1,
  });
  const snapshot = join(output, ".local/books/current.annotations.json");
  const before = await readFile(snapshot);
  expect((await stat(output)).mode & 0o777).toBe(0o700);
  expect((await stat(snapshot)).mode & 0o777).toBe(0o600);
  expect(await readFile(join(output, ".local/books/current.epub"))).toEqual(
    await readFile(input.book),
  );
  const replay = Bun.spawn(command, { stdout: "pipe", stderr: "pipe" });
  expect(await replay.exited).toBe(1);
  expect(await readFile(snapshot)).toEqual(before);
});

test("verifies attached note text, safe display, passage, dates and one-to-one matching", async () => {
  const result = await readAppleBooksSource(await fixture());
  const original = result.snapshot?.annotations.find(
    (annotation) => annotation.id === "mark-1",
  );
  if (!original) throw new Error("Expected the fixture annotation.");
  const annotations = [{ original, unitIndex: 2 }];
  const note = {
    selectedText: "Source quote",
    unitIndex: 2,
    content: "<p>Attached &lt;note&gt;</p>",
    contentPlain: "Attached <note>",
    createdAt: Date.UTC(2001, 0, 1),
    updatedAt: Date.UTC(2001, 0, 1, 0, 0, 2),
  };
  expect(verifyAttachedNotes(annotations, [note])).toEqual({
    matched: 1,
    complete: true,
  });
  expect(verifyAttachedNotes(annotations, [])).toEqual({
    matched: 0,
    complete: false,
  });
  for (const changed of [
    { ...note, contentPlain: "Changed" },
    { ...note, content: "<p>Unescaped <note></p>" },
    { ...note, selectedText: "Different quote" },
    { ...note, unitIndex: 3 },
    { ...note, updatedAt: 0 },
  ])
    expect(verifyAttachedNotes(annotations, [changed]).complete).toBe(false);
  expect(
    verifyAttachedNotes(
      [
        ...annotations,
        { original: { ...original, id: "another-source-id" }, unitIndex: 2 },
      ],
      [note],
    ),
  ).toEqual({ matched: 1, complete: false });
});
