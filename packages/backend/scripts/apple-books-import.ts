import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { appleBooksBatch } from "../convex/lib/appleBooksImport";
import { parseMarginaliaImport } from "../convex/lib/epub/engineAdapter";
import { attachedNote, verifyAttachedNotes } from "./apple-books-verify-notes";

const preparedSchema = z.object({
  sourceDigest: z.string().regex(/^[a-f0-9]{64}$/u),
  importDigest: z.string().regex(/^[a-f0-9]{64}$/u),
  preserveOriginal: z.boolean().optional(),
  title: z.string(),
  author: z.string(),
  unitCount: z.number().int().positive(),
  batch: appleBooksBatch,
});
const journalSchema = z.object({
  sourceDigest: z.string(),
  importDigest: z.string().optional(),
  storageId: z.string().optional(),
  importId: z.string().optional(),
  articleId: z.string().optional(),
  uploadRequested: z.boolean().optional(),
  startRequested: z.boolean().optional(),
});
const importedSchema = z.object({
  _id: z.string(),
  userId: z.string(),
  status: z.enum(["reading", "ready", "failed"]),
  articleId: z.string().optional(),
});
const nonempty = z.string().min(1);
const backend = resolve(dirname(fileURLToPath(import.meta.url)), "..");

async function main() {
  const [directory, deployment, origin, phase] = process.argv.slice(2);
  if (
    !directory ||
    !deployment ||
    !origin ||
    !["book", "annotations", "verify"].includes(phase)
  )
    throw new Error(
      "Usage: bun scripts/apple-books-import.ts PRIVATE_DIRECTORY DEPLOYMENT ORIGIN book|annotations|verify",
    );
  if (!process.argv.includes("--apply") && phase !== "verify")
    throw new Error("Writes require --apply.");
  process.umask(0o077);
  const root = resolve(directory);
  const prepared = preparedSchema.parse(
    JSON.parse(await readFile(resolve(root, "prepared.json"), "utf8")),
  );
  if (
    prepared.preserveOriginal &&
    prepared.importDigest !== prepared.sourceDigest
  )
    throw new Error("Original-byte preparation has a different upload digest.");
  const invoke = (
    functionName: string,
    args: unknown,
    identity?: unknown,
  ): unknown => {
    const flags = identity ? ["--identity", JSON.stringify(identity)] : [];
    const result = spawnSync(
      "bun",
      [
        "x",
        "convex",
        "run",
        functionName,
        JSON.stringify(args),
        "--deployment",
        deployment,
        "--codegen",
        "disable",
        ...flags,
      ],
      {
        cwd: backend,
        encoding: "utf8",
        timeout: 120_000,
        maxBuffer: 8_000_000,
        env: { ...process.env, NO_COLOR: "1" },
      },
    );
    if (result.status !== 0) {
      writeFileSync(resolve(root, "last-cli-error.txt"), result.stderr, {
        mode: 0o600,
      });
      throw new Error(
        `Convex call failed: ${functionName}. Reconcile remote state before retrying writes.`,
      );
    }
    return JSON.parse(result.stdout);
  };
  const readonly = (source: string, component?: string): unknown => {
    const flags = component ? ["--component", component] : [];
    const result = spawnSync(
      "bun",
      [
        "x",
        "convex",
        "run",
        "--deployment",
        deployment,
        "--inline-query",
        source,
        ...flags,
      ],
      {
        cwd: backend,
        encoding: "utf8",
        timeout: 120_000,
        maxBuffer: 8_000_000,
        env: { ...process.env, NO_COLOR: "1" },
      },
    );
    if (result.status !== 0)
      throw new Error("Read-only destination verification failed.");
    return JSON.parse(result.stdout);
  };
  const target = z
    .object({ origin: z.string(), authId: z.string() })
    .parse(
      readonly(
        'const owner=await ctx.db.query("readerAccess").withIndex("by_key",q=>q.eq("key","owner")).unique(); return {origin:process.env.SITE_URL,authId:owner?.authId};',
      ),
    );
  if (target.origin !== origin)
    throw new Error("Destination origin differs; no write attempted.");
  const sessions = z
    .array(
      z.object({
        _id: z.string(),
        userId: z.string(),
        expiresAt: z.number(),
      }),
    )
    .parse(
      readonly(
        'return (await ctx.db.query("session").take(100)).map(({_id,userId,expiresAt})=>({_id,userId,expiresAt}));',
        "betterAuth",
      ),
    );
  const session = sessions.find(
    (row) => row.userId === target.authId && row.expiresAt > Date.now(),
  );
  if (!session)
    throw new Error(
      "No live owner session; sign in through the existing personal reader.",
    );
  const identity = {
    subject: target.authId,
    issuer: `https://${deployment}.convex.site`,
    sessionId: session._id,
  };
  const reader = z
    .object({ isOwner: z.literal(true) })
    .safeParse(invoke("auth:currentReader", {}, identity));
  if (!reader.success) throw new Error("Destination is not the owner library.");
  const path = resolve(root, "import-journal.json");
  let journal: z.infer<typeof journalSchema> = {
    sourceDigest: prepared.sourceDigest,
    importDigest: prepared.importDigest,
  };
  try {
    journal = journalSchema.parse(JSON.parse(await readFile(path, "utf8")));
  } catch (error) {
    if (
      !(error instanceof Error) ||
      !("code" in error) ||
      error.code !== "ENOENT"
    )
      throw error;
  }
  if (journal.sourceDigest !== prepared.sourceDigest)
    throw new Error("Journal belongs to a different source EPUB.");
  if (
    (journal.importDigest !== undefined &&
      journal.importDigest !== prepared.importDigest) ||
    (prepared.preserveOriginal &&
      journal.importDigest === undefined &&
      (journal.storageId ||
        journal.importId ||
        journal.articleId ||
        journal.uploadRequested ||
        journal.startRequested))
  )
    throw new Error(
      "Upload bytes differ from the journal; reconcile before retrying.",
    );
  const save = () =>
    writeFile(path, `${JSON.stringify(journal, null, 2)}\n`, { mode: 0o600 });
  if (journal.importId && !journal.articleId) {
    const row = importedSchema.parse(
      invoke("documentImports:get", { importId: journal.importId }),
    );
    if (row.userId !== "default_user")
      throw new Error("Import belongs to another library.");
    if (row.status === "failed")
      throw new Error("Reader import failed; inspect its recorded diagnostic.");
    if (row.articleId) {
      journal.articleId = row.articleId;
      await save();
    } else {
      console.log(
        JSON.stringify({ status: row.status, importId: journal.importId }),
      );
      return;
    }
  }
  if (phase === "book" && !journal.articleId) {
    const bytes = await readFile(
      resolve(root, ".local/books/marginalia-import.epub"),
    );
    if (
      createHash("sha256").update(bytes).digest("hex") !== prepared.importDigest
    )
      throw new Error("Prepared upload changed.");
    const stem = prepared.title.replace(/[\\/]/gu, "_").slice(0, 80);
    const fileName = `${stem}.apple-books-${prepared.sourceDigest.slice(0, 12)}.epub`;
    const existing = z
      .array(
        z.object({
          articleId: z.string(),
          uploadedFileName: z.string().optional(),
        }),
      )
      .parse(
        readonly(
          `return (await ctx.db.query("articleMetadata").withSearchIndex("search_title",q=>q.search("title",${JSON.stringify(prepared.title)}).eq("userId","default_user")).take(20)).filter(r=>r.title===${JSON.stringify(prepared.title)}).map(({articleId,uploadedFileName})=>({articleId,uploadedFileName}));`,
        ),
      );
    const own = existing.find((row) => row.uploadedFileName === fileName);
    if (own) {
      if (prepared.preserveOriginal)
        throw new Error(
          "An existing book requires upload-byte reconciliation before original-byte adoption.",
        );
      journal.articleId = own.articleId;
      await save();
    } else {
      if (existing.length)
        throw new Error(
          "A same-title book already exists; inspect it before importing another.",
        );
      if (!journal.storageId) {
        if (journal.uploadRequested)
          throw new Error(
            "Upload outcome is uncertain; reconcile storage before retrying.",
          );
        const uploadUrl = z.url().parse(
          invoke(
            "documentImports:generateUploadUrl",
            {
              sha256: prepared.importDigest,
              size: bytes.length,
              format: "epub",
            },
            identity,
          ),
        );
        if (new URL(uploadUrl).hostname !== `${deployment}.convex.cloud`)
          throw new Error("Unexpected upload host.");
        journal.uploadRequested = true;
        await save();
        const response = await fetch(uploadUrl, {
          method: "POST",
          headers: { "Content-Type": "application/epub+zip" },
          body: bytes,
        });
        if (!response.ok)
          throw new Error("Upload failed; reconcile before retrying.");
        journal.storageId = z
          .object({ storageId: nonempty })
          .parse(await response.json()).storageId;
        await save();
      }
      if (journal.startRequested) {
        const row = importedSchema
          .nullable()
          .parse(
            readonly(
              `return await ctx.db.query("documentImports").withIndex("by_storageId",q=>q.eq("storageId",${JSON.stringify(journal.storageId)})).first();`,
            ),
          );
        if (!row)
          throw new Error(
            "Start outcome is uncertain; reconcile before retrying.",
          );
        journal.importId = row._id;
      } else {
        journal.startRequested = true;
        await save();
        const started = z
          .object({ ok: z.literal(true), importId: nonempty })
          .parse(
            invoke(
              "documentImports:start",
              { storageId: journal.storageId, fileName, format: "epub" },
              identity,
            ),
          );
        journal.importId = started.importId;
      }
      await save();
      console.log(
        JSON.stringify({ status: "started", importId: journal.importId }),
      );
      return;
    }
  }
  if (!journal.articleId)
    throw new Error("Run the book phase and wait for publication first.");
  if (phase === "annotations") {
    const outcome = invoke("appleBooksImport:importAnnotations", {
      expectedOrigin: origin,
      articleId: journal.articleId,
      payload: JSON.stringify(prepared.batch),
    });
    console.log(JSON.stringify(outcome));
  } else {
    const book = z
      .object({ outline: z.array(z.object({ title: z.string() })) })
      .passthrough()
      .parse(invoke("books:get", { articleId: journal.articleId }, identity));
    const firstUnit = z
      .object({ content: z.string().min(1) })
      .passthrough()
      .parse(
        invoke(
          "books:unit",
          { articleId: journal.articleId, index: 0 },
          identity,
        ),
      );
    const units = z
      .array(z.object({ index: z.number(), content: z.string() }))
      .parse(
        readonly(
          `return (await ctx.db.query("bookUnits").withIndex("by_userId_and_articleId_and_index",q=>q.eq("userId","default_user").eq("articleId",${JSON.stringify(journal.articleId)})).take(100)).map(({index,content})=>({index,content}));`,
        ),
      );
    const projection = await parseMarginaliaImport(
      new Uint8Array(
        await readFile(resolve(root, ".local/books/marginalia-import.epub")),
      ),
    );
    if (!projection.ok)
      throw new Error("The verified upload projection is no longer readable.");
    const expectedUnits = projection.value.units;
    if (
      units.length !== prepared.unitCount ||
      units.some((unit) => expectedUnits[unit.index]?.content !== unit.content)
    )
      throw new Error(
        "Published book parts differ from the verified projection.",
      );
    const annotations = z
      .object({
        marks: z.array(
          z.object({
            kind: z.enum(["highlight", "underline"]),
            annotationId: z.string(),
            cfi: z.string().nullable(),
            sourceStyle: z.number().nullable(),
            originalNote: z.string().nullable(),
            sourceCreatedAt: z.string().nullable(),
            sourceModifiedAt: z.string().nullable(),
          }),
        ),
        notes: z.array(
          z.object({ sha256: z.string(), paths: z.array(z.string()) }),
        ),
        attachedNotes: z.array(attachedNote),
      })
      .parse(
        readonly(
          `const marks=await ctx.db.query("highlights").withIndex("by_article",q=>q.eq("articleId",${JSON.stringify(journal.articleId)})).take(500);const notes=await ctx.db.query("userNotes").withIndex("by_article",q=>q.eq("articleId",${JSON.stringify(journal.articleId)})).take(500);return {marks:marks.filter(r=>r.userId==="default_user"&&r.appleBooks?.assetId===${JSON.stringify(prepared.batch.assetId)}).map(r=>({kind:r.kind,annotationId:r.appleBooks.annotationId,cfi:r.appleBooks.cfi,sourceStyle:r.appleBooks.sourceStyle,originalNote:r.appleBooks.originalNote,sourceCreatedAt:r.appleBooks.createdAt,sourceModifiedAt:r.appleBooks.modifiedAt})),notes:notes.filter(r=>r.userId==="default_user"&&r.importedDocument).map(r=>({sha256:r.importedDocument.sha256,paths:r.importedDocument.paths})),attachedNotes:notes.filter(r=>r.userId==="default_user"&&!r.importedDocument&&r.selectedText).map(({selectedText,unitIndex,content,contentPlain,createdAt,updatedAt})=>({selectedText,unitIndex,content,contentPlain,createdAt,updatedAt}))};`,
        ),
      );
    const sourceIds = new Set(
      annotations.marks.map((mark) => mark.annotationId),
    );
    const provenanceMatches = prepared.batch.annotations.every(({ original }) =>
      annotations.marks.some(
        (mark) =>
          mark.annotationId === original.id &&
          mark.cfi === original.cfi &&
          mark.sourceStyle === original.sourceStyle &&
          mark.originalNote === original.note &&
          mark.sourceCreatedAt === original.createdAt &&
          mark.sourceModifiedAt === original.modifiedAt,
      ),
    );
    const notesMatch = prepared.batch.documents.every((source) =>
      annotations.notes.some(
        (note) =>
          note.sha256 === source.sha256 &&
          source.paths.every((path) => note.paths.includes(path)),
      ),
    );
    const attached = verifyAttachedNotes(
      prepared.batch.annotations,
      annotations.attachedNotes,
    );
    console.log(
      JSON.stringify({
        articleId: journal.articleId,
        readUrl: `${origin}/read/${journal.articleId}`,
        units: book.outline.length,
        allUnitsMatch: true,
        firstUnitReadable: firstUnit.content.length > 0,
        importedHighlights: annotations.marks.length,
        importedUnderlines: annotations.marks.filter(
          (mark) => mark.kind === "underline",
        ).length,
        importedDocuments: annotations.notes.length,
        verifiedAttachedNotes: attached.matched,
        attachedNotesMatch: attached.complete,
        annotationsComplete:
          sourceIds.size === prepared.batch.annotations.length &&
          annotations.marks.length === sourceIds.size &&
          provenanceMatches &&
          notesMatch &&
          attached.complete,
      }),
    );
  }
}

await main();
