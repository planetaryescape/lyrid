import { makeFunctionReference } from "convex/server";
import { afterEach, expect, it, vi } from "vitest";
import { ownerTest } from "../test/owner";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { appleAnnotation, placeAppleAnnotation } from "./lib/appleBooksImport";
import { sha256Hex } from "./lib/tokens";

const modules = import.meta.glob("./**/*.ts");
const origin = "https://personal.example.com";
const importAnnotations = makeFunctionReference<
  "mutation",
  { expectedOrigin: string; articleId: Id<"articles">; payload: string }
>("appleBooksImport:importAnnotations");
afterEach(() => vi.unstubAllEnvs());

const original = {
  id: "apple-uuid",
  cfi: "epubcfi(/6/4!/4/2/1,:0,:12)",
  sourceLocation: "epubcfi(/6/4!/4/2/1,:0,:12)",
  text: "A small experiment",
  note: null,
  color: "purple",
  sourceStyle: 5,
  underline: false,
  createdAt: "2026-01-01T00:00:00+00:00",
  modifiedAt: "2026-01-02T00:00:00+00:00",
};

async function fixture() {
  vi.stubEnv("SITE_URL", origin);
  const t = await ownerTest(modules);
  const articleId = await t.run(async (ctx) => {
    const id = await ctx.db.insert("articles", {
      userId: "default_user",
      guid: "book:synthetic",
      url: "book:synthetic",
      title: "Synthetic book",
      bookUnitCount: 1,
      extractionStatus: "extracted",
      annotationStatus: "skipped",
      createdAt: 1,
    });
    await ctx.db.insert("bookUnits", {
      userId: "default_user",
      articleId: id,
      index: 0,
      title: "Chapter",
      content: "A small experiment is worth trying.",
      contentHtml: "<p>A small experiment is worth trying.</p>",
      wordCount: 7,
      estimatedReadMinutes: 1,
      annotationStatus: "deferred",
    });
    return id;
  });
  const plain = "A personal note with <script>untrusted text</script>.";
  const batch = {
    assetId: "asset",
    bookDigest: "a".repeat(64),
    annotations: [{ original: { ...original }, unitIndex: 0 }],
    documents: [
      {
        sha256: await sha256Hex(plain),
        paths: ["/private/local.md", "/private/icloud.md"],
        title: "Personal note",
        plain,
        html: "<script>not trusted</script>",
      },
    ],
  };
  const input = () => ({
    expectedOrigin: origin,
    articleId,
    payload: JSON.stringify(batch),
  });
  return { t, articleId, batch, input };
}

it("imports exact source provenance, purple highlights and safe notes without jobs", async () => {
  const { t, input } = await fixture();
  expect(await t.mutation(importAnnotations, input())).toEqual({
    created: 1,
    skipped: 0,
    notesCreated: 1,
    unplaced: 0,
  });
  await t.run(async (ctx) => {
    const mark = await ctx.db.query("highlights").unique();
    expect(mark).toMatchObject({
      kind: "highlight",
      color: "purple",
      unitIndex: 0,
      createdAt: Date.parse(original.createdAt),
      appleBooks: {
        annotationId: original.id,
        cfi: original.cfi,
        sourceStyle: 5,
        modifiedAt: original.modifiedAt,
      },
    });
    const note = await ctx.db.query("userNotes").unique();
    expect(note?.importedDocument?.paths).toHaveLength(2);
    expect(note?.content).toContain("&lt;script&gt;");
    expect(note?.content).not.toContain("<script>");
    expect(await ctx.db.system.query("_scheduled_functions").collect()).toEqual(
      [],
    );
  });
});

it("replays without duplicates and preserves edits and deletion tombstones", async () => {
  const { t, input } = await fixture();
  await t.mutation(importAnnotations, input());
  await t.run(async (ctx) => {
    const mark = await ctx.db.query("highlights").unique();
    const note = await ctx.db.query("userNotes").unique();
    if (!mark || !note) throw new Error("Missing fixture records");
    await ctx.db.patch("userNotes", note._id, { contentPlain: "Owner edit" });
    await ctx.db.delete("highlights", mark._id);
  });
  expect(await t.mutation(importAnnotations, input())).toEqual({
    created: 0,
    skipped: 1,
    notesCreated: 0,
    unplaced: 0,
  });
  await t.run(async (ctx) => {
    expect(await ctx.db.query("highlights").collect()).toHaveLength(0);
    expect((await ctx.db.query("userNotes").unique())?.contentPlain).toBe(
      "Owner edit",
    );
  });
});

it("imports the marks again after the reader deletes the book and adds it back", async () => {
  vi.useFakeTimers();
  try {
    const { t, articleId, input } = await fixture();
    await t.mutation(importAnnotations, input());
    const copy = await t.run(async (ctx) => {
      const book = await ctx.db.get("articles", articleId);
      const unit = await ctx.db.query("bookUnits").unique();
      if (!book || !unit) throw new Error("Missing fixture records");
      return { book, unit };
    });
    await t.mutation(api.articles.remove, { articleId });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const again = await t.run(async (ctx) => {
      const { _id: _book, _creationTime: _bookAt, ...book } = copy.book;
      const { _id: _unit, _creationTime: _unitAt, ...unit } = copy.unit;
      const id = await ctx.db.insert("articles", book);
      await ctx.db.insert("bookUnits", { ...unit, articleId: id });
      return id;
    });
    const batch = { ...input(), articleId: again };
    expect(await t.mutation(importAnnotations, batch)).toMatchObject({
      created: 1,
      notesCreated: 1,
    });
    expect(await t.mutation(importAnnotations, batch)).toMatchObject({
      created: 0,
      skipped: 1,
    });
  } finally {
    vi.useRealTimers();
  }
});

it("retains default Apple underlines as graphite underlines", async () => {
  const { t, batch, input } = await fixture();
  batch.annotations[0].original = {
    ...original,
    underline: true,
    sourceStyle: 0,
    color: "yellow",
  };
  await t.mutation(importAnnotations, input());
  expect(
    await t.run((ctx) => ctx.db.query("highlights").unique()),
  ).toMatchObject({
    kind: "underline",
    color: "graphite",
    appleBooks: { sourceStyle: 0, originalColor: "yellow" },
  });
});

it("rejects unsupported underline colours atomically", async () => {
  const { t, batch, input } = await fixture();
  batch.annotations.push({
    unitIndex: 0,
    original: { ...original, id: "other", underline: true, sourceStyle: 5 },
  });
  await expect(t.mutation(importAnnotations, input())).rejects.toThrow(
    "Unsupported source",
  );
  expect(
    await t.run((ctx) => ctx.db.query("highlights").collect()),
  ).toHaveLength(0);
});

it("rejects a wrong target or a quote absent from the book", async () => {
  const { t, batch, input } = await fixture();
  await expect(
    t.mutation(importAnnotations, {
      ...input(),
      expectedOrigin: "https://other.example.com",
    }),
  ).rejects.toThrow("target");
  batch.annotations[0].original.text = "Not in the book";
  await expect(t.mutation(importAnnotations, input())).rejects.toThrow("quote");
});

it("refuses another library's book", async () => {
  const { t, articleId, input } = await fixture();
  await t.run((ctx) =>
    ctx.db.patch("articles", articleId, { userId: "other" }),
  );
  await expect(t.mutation(importAnnotations, input())).rejects.toThrow(
    "owner library",
  );
});

it("imports attached personal notes as notes and retains their source timestamps", async () => {
  const { t, batch, input } = await fixture();
  const payload = {
    ...batch,
    documents: [],
    annotations: batch.annotations.map((annotation) => ({
      ...annotation,
      original: { ...annotation.original, note: "<b>My observation</b>" },
    })),
  };
  expect(
    await t.mutation(importAnnotations, {
      ...input(),
      payload: JSON.stringify(payload),
    }),
  ).toMatchObject({ created: 1, notesCreated: 1 });
  expect(
    await t.run((ctx) => ctx.db.query("userNotes").unique()),
  ).toMatchObject({
    selectedText: original.text,
    contentPlain: "<b>My observation</b>",
    content: "<p>&lt;b&gt;My observation&lt;/b&gt;</p>",
    createdAt: Date.parse(original.createdAt),
    updatedAt: Date.parse(original.modifiedAt),
  });
});

it("refuses an incorrect note checksum without partial writes", async () => {
  const { t, batch, input } = await fixture();
  batch.documents[0].sha256 = "0".repeat(64);
  await expect(t.mutation(importAnnotations, input())).rejects.toThrow(
    "checksum",
  );
  expect(
    await t.run((ctx) => ctx.db.query("highlights").collect()),
  ).toHaveLength(0);
});

it("refuses an unplaced quote instead of creating a misleading jump target", async () => {
  const { t, batch, input } = await fixture();
  await expect(
    t.mutation(importAnnotations, {
      ...input(),
      payload: JSON.stringify({
        ...batch,
        annotations: [{ original }],
      }),
    }),
  ).rejects.toThrow("Invalid annotation");
});

it("uses source-spine evidence to disambiguate repeated quotes, without guessing", () => {
  const annotation = appleAnnotation.parse(original);
  const first = { content: original.text, sourceSpans: [{ spineIndex: 0 }] };
  const second = { content: original.text, sourceSpans: [{ spineIndex: 1 }] };
  expect(placeAppleAnnotation(annotation, [first, second])).toEqual({
    unitIndex: 1,
  });
  expect(
    placeAppleAnnotation({ ...annotation, cfi: null }, [first, second]),
  ).toEqual({});
});
