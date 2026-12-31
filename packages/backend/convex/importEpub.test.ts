import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { makeEpub, tinyRasters } from "../test/epub";
import { runScheduled, secondReaderTest } from "../test/owner";
import { makePdf } from "../test/pdf";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { ActionCtx } from "./_generated/server";
import { purgeImages } from "./bookImages";
import { EPUB_LIMITS } from "./lib/epub/archive";
import { deleteArticle } from "./lib/feedRemoval";
import { withUnitText } from "./lib/sharedText";
import { storedSha256AsHex } from "./lib/uploadFingerprint";

const modules = import.meta.glob("./**/*.ts");
type Fixture = Awaited<ReturnType<typeof secondReaderTest>>;

beforeEach(() =>
  vi.useFakeTimers({
    toFake: [
      "Date",
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
    ],
  }),
);
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

it("keeps uploads without format on the PDF path", async () => {
  const f = await secondReaderTest(modules);
  const storageId = await f.t.run((ctx) =>
    ctx.storage.store(
      new Blob(
        [
          Uint8Array.from(
            makePdf([
              Array.from(
                { length: 8 },
                (_, index) =>
                  `A generated paragraph ${index} with enough words to read.`,
              ),
            ]),
          ),
        ],
        { type: "application/pdf" },
      ),
    ),
  );
  const file = await f.t.run((ctx) => ctx.db.system.get(storageId));
  if (!file) throw new Error("Missing PDF");
  const sha256 = storedSha256AsHex(file.sha256);
  if (!sha256) throw new Error("Missing PDF hash");
  await f.owner.mutation(api.documentImports.generateUploadUrl, {
    sha256,
    size: file.size,
  });
  const started = await f.owner.mutation(api.documentImports.start, {
    storageId,
    fileName: "fixture.pdf",
  });
  if (!started.ok) throw new Error(started.error);
  await f.t.action(internal.actions.importPdf.run, {
    importId: started.importId,
  });
  const row = await f.t.run((ctx) => ctx.db.get(started.importId));
  expect(row).toMatchObject({ status: "ready", pages: 1 });
  expect(row?.format).toBeUndefined();
  expect(await f.t.run((ctx) => ctx.db.query("books").take(1))).toEqual([]);
});

async function start(f: Fixture, bytes = makeEpub(), client = f.owner) {
  const storageId = await f.t.run((ctx) =>
    ctx.storage.store(
      new Blob([Uint8Array.from(bytes)], { type: "application/epub+zip" }),
    ),
  );
  const meta = await f.t.run((ctx) => ctx.db.system.get(storageId));
  if (!meta) throw new Error("Missing upload");
  const sha256 = storedSha256AsHex(meta.sha256);
  if (!sha256) throw new Error("Missing hash");
  await client.mutation(api.documentImports.generateUploadUrl, {
    sha256,
    size: meta.size,
    format: "epub",
  });
  const result = await client.mutation(api.documentImports.start, {
    storageId,
    fileName: "fixture.epub",
    format: "epub",
  });
  if (!result.ok) throw new Error(result.error);
  return { importId: result.importId, storageId };
}

async function pending(f: Fixture, importId: Id<"documentImports">) {
  const articleId = await f.t.mutation(internal.books.createBookArticle, {
    importId,
    userId: "default_user",
    guid: `upload:${importId}`,
    title: "Fixture",
    excerpt: "Fixture",
    fileName: "fixture.epub",
    wordCount: 2,
    estimatedReadMinutes: 1,
    outline: [{ title: "Part", minutes: 1 }],
  });
  if (!articleId) throw new Error("Missing pending article");
  return articleId;
}

it("publishes an owned book with spans, registered raster images and no fabricated pages", async () => {
  const f = await secondReaderTest(modules, { transactionLimits: true });
  const input = await start(f);
  await Promise.all([
    f.t.action(internal.actions.importEpub.run, { importId: input.importId }),
    f.t.action(internal.actions.importEpub.run, { importId: input.importId }),
  ]);
  const row = await f.t.run((ctx) => ctx.db.get(input.importId));
  expect(row).toMatchObject({ status: "ready", format: "epub", units: 1 });
  expect(row?.author).toBe("Fixture author");
  expect(row?.pages).toBeUndefined();
  if (!row?.articleId) throw new Error("Missing article");
  const articleId = row.articleId;
  const articles = await f.t.run((ctx) => ctx.db.query("articles").take(2));
  const books = await f.t.run((ctx) => ctx.db.query("books").take(2));
  expect(articles).toHaveLength(1);
  expect(articles[0]).toMatchObject({
    _id: articleId,
    extractionStatus: "extracted",
  });
  expect(books).toHaveLength(1);
  expect(books[0]).toMatchObject({ articleId });
  const article = await f.t.run((ctx) => ctx.db.get(articleId));
  expect(article?.pageCount).toBeUndefined();
  const unit = await f.owner.query(api.books.unit, {
    articleId: row.articleId,
    index: 0,
  });
  expect(unit?.sourceSpans).toEqual([{ spineIndex: 0, start: 0, end: 70 }]);
  expect(unit?.contentHtml).toContain('<img src="https://');
  expect(unit?.contentHtml).toContain("&lt;missing&gt;");
  expect(unit?.contentHtml).not.toMatch(
    /data-epub-image|publisher\.invalid|<script/,
  );
  expect(
    await f.reader.query(api.books.unit, {
      articleId: row.articleId,
      index: 0,
    }),
  ).toBeNull();
  const images = await f.t.run((ctx) => ctx.db.query("bookImages").take(5));
  expect(images).toHaveLength(1);
  expect(images[0]).toMatchObject({
    userId: "default_user",
    articleId: row.articleId,
    href: "OPS/chart.png",
  });
  expect(await f.t.run((ctx) => ctx.storage.get(input.storageId))).toBeNull();
  await f.t.run(async (ctx) => {
    const jobs = await ctx.db.system.query("_scheduled_functions").take(100);
    for (const job of jobs) await ctx.scheduler.cancel(job._id);
  });
  vi.setSystemTime(Date.now() + 3 * 60 * 60_000);
  await f.t.mutation(internal.documentImports.sweepUploads, {});
  const image = images[0];
  if (!image) throw new Error("Missing image");
  expect(
    await f.t.run((ctx) => ctx.db.system.get(image.storageId)),
  ).not.toBeNull();
  await f.t.run(async (ctx) => {
    const current = await ctx.db.get(articleId);
    if (current) await deleteArticle(ctx, current);
  });
  await runScheduled(f.t);
  expect(await f.t.run((ctx) => ctx.storage.get(image.storageId))).toBeNull();
});

it("terminally fails a refused image registration and compensates only its own partial book", async () => {
  const f = await secondReaderTest(modules);
  const kept = await start(f, makeEpub(), f.reader);
  await f.t.action(internal.actions.importEpub.run, {
    importId: kept.importId,
  });
  const keptRow = await f.t.run((ctx) => ctx.db.get(kept.importId));
  if (!keptRow?.articleId) throw new Error("Missing retained book");
  const keptArticleId = keptRow.articleId;
  const keptImages = await f.t.run((ctx) => ctx.db.query("bookImages").take(2));
  const files = unzipSync(
    makeEpub({
      body: '<p>Generated text.</p><img src="chart.png"/><img src="second.png"/>',
    }),
  );
  const raster = files["OPS/chart.png"];
  const packageBytes = files["OPS/book.opf"];
  if (!raster || !packageBytes) throw new Error("Missing generated entries");
  files["OPS/second.png"] = raster;
  files["OPS/book.opf"] = strToU8(
    strFromU8(packageBytes).replace(
      "</manifest>",
      '<item id="second-image" href="second.png" media-type="image/png"/></manifest>',
    ),
  );
  const input = await start(f, zipSync(files, { level: 0 }));
  const { run } = await import("./actions/importEpub");
  // SAFETY: Convex 1.46 registration_impl exposes the original action handler with this exact context and argument contract.
  const registered = run as typeof run & {
    _handler: (
      ctx: ActionCtx,
      args: { importId: Id<"documentImports"> },
    ) => Promise<void>;
  };
  const stored: Id<"_storage">[] = [];
  await f.t.action((ctx) =>
    registered._handler(
      {
        ...ctx,
        storage: {
          ...ctx.storage,
          store: async (blob) => {
            const id = await ctx.storage.store(blob);
            stored.push(id);
            if (stored.length === 2)
              await f.t.run(async (ctx) => {
                const row = await ctx.db.get(input.importId);
                if (!row?.partialArticleId)
                  throw new Error("Missing partial book");
                await ctx.db.patch(row.partialArticleId, {
                  extractionStatus: "failed",
                });
              });
            return id;
          },
        },
      },
      { importId: input.importId },
    ),
  );
  expect(stored).toHaveLength(2);
  const failed = await f.t.run((ctx) => ctx.db.get(input.importId));
  expect(failed).toMatchObject({ status: "failed", failure: "unreadable" });
  expect(failed?.partialArticleId).toBeUndefined();
  expect(failed?.articleId).toBeUndefined();
  expect(await f.t.run((ctx) => ctx.storage.get(input.storageId))).toBeNull();
  await runScheduled(f.t);
  for (const id of stored)
    expect(await f.t.run((ctx) => ctx.storage.get(id))).toBeNull();
  expect(
    await f.t.run((ctx) => ctx.db.query("articles").take(2)),
  ).toMatchObject([{ _id: keptArticleId }]);
  expect(await f.t.run((ctx) => ctx.db.query("books").take(2))).toMatchObject([
    { articleId: keptArticleId },
  ]);
  expect(
    await f.t.run((ctx) => ctx.db.query("bookUnits").take(2)),
  ).toMatchObject([{ articleId: keptArticleId }]);
  expect(await f.t.run((ctx) => ctx.db.query("bookImages").take(2))).toEqual(
    keptImages,
  );
  for (const image of keptImages)
    expect(
      await f.t.run((ctx) => ctx.db.system.get(image.storageId)),
    ).not.toBeNull();
});

it("retains verified metadata and a precise safe diagnostic when a single block is too large", async () => {
  const f = await secondReaderTest(modules);
  const input = await start(
    f,
    makeEpub({
      body: `<p>${"private_fixture_word ".repeat(EPUB_LIMITS.unitWords + 1)}</p>`,
    }),
  );
  await f.t.action(internal.actions.importEpub.run, {
    importId: input.importId,
  });
  const latest = await f.owner.query(api.documentImports.latest, {});
  expect(latest).toMatchObject({
    _id: input.importId,
    status: "failed",
    failure: "too_long",
    title: "Generated field guide",
    author: "Fixture author",
    diagnostic: {
      stage: "units",
      code: "block_words",
      observed: 4001,
      limit: 4000,
      spineIndex: 0,
      blockIndex: 0,
    },
  });
  expect(JSON.stringify(latest?.diagnostic)).not.toContain(
    "private_fixture_word",
  );
  expect(await f.reader.query(api.documentImports.latest, {})).toBeNull();
  expect(await f.t.run((ctx) => ctx.storage.get(input.storageId))).toBeNull();
  expect(await f.t.run((ctx) => ctx.db.query("books").take(1))).toEqual([]);
  await f.t.mutation(internal.documentImports.fail, {
    importId: input.importId,
    failure: "unreadable",
    diagnostic: {
      stage: "publish",
      code: "unexpected_failure",
      errorType: "error",
    },
  });
  expect(
    (await f.owner.query(api.documentImports.latest, {}))?.diagnostic?.code,
  ).toBe("block_words");
});

it("publishes long lists as bounded reading parts instead of rejecting the whole book", async () => {
  const f = await secondReaderTest(modules);
  const input = await start(
    f,
    makeEpub({
      body: `<ol>${Array.from({ length: 120 }, (_, i) => `<li>Item ${i}: ${"generated text ".repeat(70)}</li>`).join("")}</ol>`,
    }),
  );
  await f.t.action(internal.actions.importEpub.run, {
    importId: input.importId,
  });
  const row = await f.t.run((ctx) => ctx.db.get(input.importId));
  expect(row?.status).toBe("ready");
  expect(row?.units).toBeGreaterThan(1);
  expect(row?.failure).toBeUndefined();
  expect(row?.diagnostic).toBeUndefined();
});

it.each([
  { bytes: zipSync({ mimetype: strToU8("not an epub") }), reason: "not_epub" },
  { bytes: new Uint8Array([1, 2, 3]), reason: "unreadable" },
  { bytes: makeEpub({ protected: true }), reason: "protected" },
])("refuses $reason and removes its upload", async ({ bytes, reason }) => {
  const f = await secondReaderTest(modules);
  const input = await start(f, bytes);
  await f.t.action(internal.actions.importEpub.run, {
    importId: input.importId,
  });
  expect(await f.t.run((ctx) => ctx.db.get(input.importId))).toMatchObject({
    status: "failed",
    failure: reason,
  });
  expect(await f.t.run((ctx) => ctx.storage.get(input.storageId))).toBeNull();
  expect(await f.t.run((ctx) => ctx.db.query("articles").take(1))).toEqual([]);
});

it("keeps invalid raster bytes as escaped alt text without storing assets", async () => {
  const f = await secondReaderTest(modules);
  const input = await start(
    f,
    makeEpub({ image: new TextEncoder().encode("<script>alert(1)</script>") }),
  );
  await f.t.action(internal.actions.importEpub.run, {
    importId: input.importId,
  });
  const unit = await f.t.run((ctx) => ctx.db.query("bookUnits").first());
  expect(unit?.contentHtml).toContain("A &amp; B");
  expect(unit?.contentHtml).not.toContain("<img");
  expect(await f.t.run((ctx) => ctx.db.query("bookImages").take(1))).toEqual(
    [],
  );
});

it("stores only referenced images from a large manifest and reuses repeated references", async () => {
  const f = await secondReaderTest(modules);
  const files = unzipSync(
    makeEpub({
      body: '<p>Generated words to read.</p><img src="chart.png" alt="First"/><img src="chart.png" alt="Second"/>',
    }),
  );
  const raster = files["OPS/chart.png"];
  const packageBytes = files["OPS/book.opf"];
  if (!raster || !packageBytes) throw new Error("Missing fixture entries");
  const unused = Array.from({ length: 128 }, (_, index) => {
    files[`OPS/unused-${index}.png`] = raster;
    return `<item id="unused-${index}" href="unused-${index}.png" media-type="image/png"/>`;
  }).join("");
  files["OPS/book.opf"] = strToU8(
    strFromU8(packageBytes).replace("</manifest>", `${unused}</manifest>`),
  );
  const input = await start(f, zipSync(files, { level: 0 }));
  await f.t.action(internal.actions.importEpub.run, {
    importId: input.importId,
  });
  expect((await f.t.run((ctx) => ctx.db.get(input.importId)))?.status).toBe(
    "ready",
  );
  const images = await f.t.run((ctx) => ctx.db.query("bookImages").take(150));
  expect(images).toHaveLength(1);
  expect(images[0]?.href).toBe("OPS/chart.png");
  const unit = await f.t.run((ctx) => ctx.db.query("bookUnits").first());
  expect(unit?.contentHtml?.match(/<img src=/gu)).toHaveLength(2);
  expect(unit?.contentHtml).not.toContain("data-epub-image");
});

it("retains owned image rows on storage failure and can retry their deletion", async () => {
  const f = await secondReaderTest(modules);
  const input = await start(f);
  const articleId = await pending(f, input.importId);
  const storageId = await f.t.run((ctx) =>
    ctx.storage.store(new Blob(["generated image"], { type: "image/png" })),
  );
  await f.t.mutation(internal.bookImages.register, {
    importId: input.importId,
    articleId,
    storageId,
    href: "generated.png",
  });
  await expect(
    f.t.run((ctx) =>
      purgeImages(
        {
          ...ctx,
          storage: {
            ...ctx.storage,
            delete: async () => {
              throw new Error("Storage unavailable");
            },
          },
        },
        "default_user",
      ),
    ),
  ).rejects.toThrow("Storage unavailable");
  expect(
    await f.t.run((ctx) => ctx.db.query("bookImages").take(1)),
  ).toHaveLength(1);
  expect(await f.t.run((ctx) => ctx.db.system.get(storageId))).not.toBeNull();
  expect(await f.t.run((ctx) => purgeImages(ctx, "default_user"))).toBe(1);
  expect(await f.t.run((ctx) => ctx.db.query("bookImages").take(1))).toEqual(
    [],
  );
  expect(await f.t.run((ctx) => ctx.db.system.get(storageId))).toBeNull();
});

it("discards an owned image row when its storage object is already absent", async () => {
  const f = await secondReaderTest(modules);
  const input = await start(f);
  const articleId = await pending(f, input.importId);
  const storageId = await f.t.run((ctx) =>
    ctx.storage.store(new Blob(["generated image"], { type: "image/png" })),
  );
  await f.t.mutation(internal.bookImages.register, {
    importId: input.importId,
    articleId,
    storageId,
    href: "generated.png",
  });
  await f.t.run((ctx) => ctx.storage.delete(storageId));
  await f.t.run((ctx) => ctx.db.delete(articleId));
  await f.t.mutation(internal.bookImages.discard, {
    userId: "default_user",
    articleId,
  });
  expect(await f.t.run((ctx) => ctx.db.query("bookImages").take(1))).toEqual(
    [],
  );
});

it.each(tinyRasters)(
  "stores a complete generated $mediaType raster",
  async (image) => {
    const f = await secondReaderTest(modules);
    const input = await start(
      f,
      makeEpub({ image: image.bytes, imageMediaType: image.mediaType }),
    );
    await f.t.action(internal.actions.importEpub.run, {
      importId: input.importId,
    });
    expect((await f.t.run((ctx) => ctx.db.get(input.importId)))?.status).toBe(
      "ready",
    );
    expect(
      await f.t.run((ctx) => ctx.db.query("bookImages").take(2)),
    ).toHaveLength(1);
  },
);

const headerOnlyRasters = tinyRasters.map((image) => ({
  mediaType: image.mediaType,
  bytes:
    image.mediaType === "image/png"
      ? Uint8Array.from([
          ...image.bytes.subarray(0, 33),
          ...image.bytes.subarray(-12),
        ])
      : image.mediaType === "image/jpeg"
        ? Uint8Array.from([255, 216, 255, 217])
        : image.mediaType === "image/gif"
          ? Uint8Array.from([...image.bytes.subarray(0, 19), 59])
          : Uint8Array.from([
              ...new TextEncoder().encode("RIFF"),
              22,
              0,
              0,
              0,
              ...new TextEncoder().encode("WEBPVP8X"),
              10,
              0,
              0,
              0,
              ...new Uint8Array(10),
            ]),
}));

it.each([
  ...headerOnlyRasters.map((image) => ({ ...image, kind: "header-only" })),
  ...tinyRasters.map((image) => ({
    ...image,
    bytes: image.bytes.subarray(0, image.bytes.length - 2),
    kind: "truncated",
  })),
])(
  "keeps $kind $mediaType as escaped fallback without storing an image",
  async (image) => {
    const f = await secondReaderTest(modules);
    const input = await start(
      f,
      makeEpub({ image: image.bytes, imageMediaType: image.mediaType }),
    );
    await f.t.action(internal.actions.importEpub.run, {
      importId: input.importId,
    });
    expect((await f.t.run((ctx) => ctx.db.get(input.importId)))?.status).toBe(
      "ready",
    );
    expect(await f.t.run((ctx) => ctx.db.query("bookImages").take(1))).toEqual(
      [],
    );
    const unit = await f.t.run((ctx) => ctx.db.query("bookUnits").first());
    expect(unit?.contentHtml).toContain("A &amp; B");
    expect(unit?.contentHtml).not.toMatch(/<img|data-epub-image/);
  },
);

const publicationWrites: (
  | "metadata"
  | "register"
  | "addUnits"
  | "finishBook"
)[] = ["metadata", "register", "addUnits", "finishBook"];

it.each(publicationWrites)(
  "fences %s when deletion starts during a live pending import",
  async (firstWrite) => {
    const f = await secondReaderTest(modules);
    const input = await start(f, makeEpub(), f.reader);
    const articleId = await f.t.mutation(internal.books.createBookArticle, {
      importId: input.importId,
      userId: f.readerLibraryId,
      guid: `upload:${input.importId}`,
      title: "Pending fixture",
      excerpt: "Pending fixture",
      fileName: "fixture.epub",
      wordCount: 2,
      estimatedReadMinutes: 1,
      outline: [{ title: "Part", minutes: 1 }],
    });
    if (!articleId) throw new Error("Missing pending article");
    const image = tinyRasters[0];
    if (!image) throw new Error("Missing generated raster");
    const storageId = await f.t.run((ctx) =>
      ctx.storage.store(
        new Blob([Uint8Array.from(image.bytes)], { type: image.mediaType }),
      ),
    );
    expect(
      await f.t.mutation(internal.bookImages.register, {
        importId: input.importId,
        articleId,
        storageId,
        href: "before.png",
      }),
    ).not.toBeNull();
    expect((await f.t.run((ctx) => ctx.db.get(input.importId)))?.status).toBe(
      "reading",
    );
    expect(
      (await f.t.run((ctx) => ctx.db.get(articleId)))?.extractionStatus,
    ).toBe("pending");
    await f.t.run(async (ctx) => {
      for (const job of await ctx.db.system
        .query("_scheduled_functions")
        .take(100))
        await ctx.scheduler.cancel(job._id);
    });
    await f.reader.mutation(api.account.deleteMine, { confirmation: "DELETE" });
    expect((await f.t.run((ctx) => ctx.db.get(input.importId)))?.status).toBe(
      "reading",
    );
    const late = await f.t.run((ctx) =>
      ctx.storage.store(
        new Blob([Uint8Array.from(image.bytes)], { type: image.mediaType }),
      ),
    );
    const attempts = {
      metadata: async () =>
        expect(
          await f.t.mutation(internal.documentImports.setProgress, {
            importId: input.importId,
            step: "text",
            title: "Late title",
            author: "Late author",
          }),
        ).toBe(false),
      register: async () =>
        expect(
          await f.t.mutation(internal.bookImages.register, {
            importId: input.importId,
            articleId,
            storageId: late,
            href: "after.png",
          }),
        ).toBeNull(),
      addUnits: async () =>
        expect(
          await f.t.mutation(internal.books.addUnits, {
            importId: input.importId,
            userId: f.readerLibraryId,
            articleId,
            units: [
              {
                index: 0,
                title: "Part",
                content: "Late text",
                contentHtml: "<p>Late text</p>",
                wordCount: 2,
                estimatedReadMinutes: 1,
              },
            ],
          }),
        ).toBe(false),
      finishBook: async () =>
        expect(
          await f.t.mutation(internal.books.finishBook, {
            importId: input.importId,
            userId: f.readerLibraryId,
            articleId,
            title: "Pending fixture",
            units: 1,
            firstUnitTitle: "Part",
            firstUnitMinutes: 1,
          }),
        ).toBe(false),
    };
    await attempts[firstWrite]();
    for (const write of publicationWrites) await attempts[write]();
    expect(await f.t.run((ctx) => ctx.db.query("bookUnits").take(1))).toEqual(
      [],
    );
    expect(await f.t.run((ctx) => ctx.db.query("books").take(1))).toEqual([]);
    await runScheduled(f.t, { maxSteps: 300 });
    expect(await f.t.run((ctx) => ctx.db.query("bookImages").take(1))).toEqual(
      [],
    );
    expect(await f.t.run((ctx) => ctx.db.system.get(storageId))).toBeNull();
  },
);

it("does not write late metadata after an import has expired", async () => {
  const f = await secondReaderTest(modules);
  const input = await start(f);
  await f.t.mutation(internal.documentImports.expire, {
    importId: input.importId,
  });
  expect(
    await f.t.mutation(internal.documentImports.setProgress, {
      importId: input.importId,
      step: "text",
      title: "Late title",
      author: "Late author",
    }),
  ).toBe(false);
  const row = await f.t.run((ctx) => ctx.db.get(input.importId));
  expect(row?.status).toBe("failed");
  expect(row?.title).toBeUndefined();
  expect(row?.author).toBeUndefined();
});

it.each(["failure", "expiry"])(
  "drains partial assets after %s and rejects late registration",
  async (mode) => {
    const f = await secondReaderTest(modules);
    const input = await start(f);
    const articleId = await pending(f, input.importId);
    const ids: Id<"_storage">[] = [];
    for (let index = 0; index < 51; index++) {
      const storageId = await f.t.run((ctx) =>
        ctx.storage.store(new Blob([`image${index}`], { type: "image/png" })),
      );
      ids.push(storageId);
      expect(
        await f.t.mutation(internal.bookImages.register, {
          importId: input.importId,
          articleId,
          storageId,
          href: `${index}.png`,
        }),
      ).not.toBeNull();
    }
    if (mode === "failure")
      await f.t.mutation(internal.documentImports.fail, {
        importId: input.importId,
        failure: "unreadable",
      });
    else
      await f.t.mutation(internal.documentImports.expire, {
        importId: input.importId,
      });
    const orphan = await f.t.run((ctx) =>
      ctx.storage.store(new Blob(["orphan"])),
    );
    expect(
      await f.t.mutation(internal.bookImages.register, {
        importId: input.importId,
        articleId,
        storageId: orphan,
        href: "late.png",
      }),
    ).toBeNull();
    await f.t.mutation(internal.books.discardBook, {
      importId: input.importId,
      articleId,
      userId: "default_user",
    });
    expect(
      (await f.t.run((ctx) => ctx.db.get(input.importId)))?.partialArticleId,
    ).toBe(articleId);
    await f.t.mutation(internal.books.discardBook, {
      importId: input.importId,
      articleId,
      userId: "default_user",
    });
    expect(
      (await f.t.run((ctx) => ctx.db.get(input.importId)))?.partialArticleId,
    ).toBeUndefined();
    for (const id of ids)
      expect(await f.t.run((ctx) => ctx.storage.get(id))).toBeNull();
    await f.t.mutation(internal.documentImports.sweepUploads, {});
    expect(await f.t.run((ctx) => ctx.db.system.get(orphan))).not.toBeNull();
    vi.setSystemTime(Date.now() + 3 * 60 * 60_000);
    await f.t.mutation(internal.documentImports.sweepUploads, {});
    expect(await f.t.run((ctx) => ctx.storage.get(orphan))).toBeNull();
  },
);

it("publishes generated near-budget units within argument and transaction limits", async () => {
  const f = await secondReaderTest(modules, { transactionLimits: true });
  const paragraph = `<p>${"x".repeat(190_000)}</p>`;
  const input = await start(f, makeEpub({ body: paragraph.repeat(14) }));
  await f.t.action(internal.actions.importEpub.run, {
    importId: input.importId,
  });
  expect(await f.t.run((ctx) => ctx.db.get(input.importId))).toMatchObject({
    status: "ready",
    units: 14,
  });
  const units = await f.t.run(async (ctx) =>
    Promise.all(
      (await ctx.db.query("bookUnits").take(20)).map((unit) =>
        withUnitText(ctx, unit),
      ),
    ),
  );
  expect(units).toHaveLength(14);
  expect(
    await f.t.run((ctx) => ctx.db.query("sharedTexts").collect()),
  ).toHaveLength(1);
  expect(
    units.every(
      (unit) =>
        new TextEncoder().encode(`${unit.contentHtml}${unit.content}`).length >
        380_000,
    ),
  ).toBe(true);
});

it("fences image registration by import, article owner, pending state and storage ownership", async () => {
  const f = await secondReaderTest(modules);
  const first = await start(f);
  const articleId = await pending(f, first.importId);
  const other = await start(f, makeEpub(), f.reader);
  const image = await f.t.run((ctx) =>
    ctx.storage.store(new Blob(["raster"], { type: "image/png" })),
  );
  expect(
    await f.t.mutation(internal.bookImages.register, {
      importId: other.importId,
      articleId,
      storageId: image,
      href: "image.png",
    }),
  ).toBeNull();
  expect(
    await f.t.mutation(internal.bookImages.register, {
      importId: first.importId,
      articleId,
      storageId: first.storageId,
      href: "upload.png",
    }),
  ).toBeNull();
  const registered = await f.t.mutation(internal.bookImages.register, {
    importId: first.importId,
    articleId,
    storageId: image,
    href: "image.png",
  });
  expect(registered).not.toBeNull();
  expect(
    await f.t.mutation(internal.bookImages.register, {
      importId: other.importId,
      articleId,
      storageId: image,
      href: "stolen.png",
    }),
  ).toBeNull();
  expect(
    await f.reader.mutation(api.documentImports.start, {
      storageId: image,
      fileName: "stolen.epub",
      format: "epub",
    }),
  ).toMatchObject({ ok: false });
  await f.t.run((ctx) =>
    ctx.db.patch(articleId, { extractionStatus: "extracted" }),
  );
  const late = await f.t.run((ctx) =>
    ctx.storage.store(new Blob(["raster"], { type: "image/png" })),
  );
  expect(
    await f.t.mutation(internal.bookImages.register, {
      importId: first.importId,
      articleId,
      storageId: late,
      href: "late.png",
    }),
  ).toBeNull();
});

it("purges more than one image batch during account deletion without touching another owner", async () => {
  const f = await secondReaderTest(modules, { transactionLimits: true });
  const input = await start(f, makeEpub(), f.reader);
  await f.t.action(internal.actions.importEpub.run, {
    importId: input.importId,
  });
  const imported = await f.t.run((ctx) => ctx.db.get(input.importId));
  if (!imported?.articleId) throw new Error("Missing imported article");
  const articleId = imported.articleId;
  const ownerInput = await start(f);
  const ownerArticle = await pending(f, ownerInput.importId);
  const kept = await f.t.run((ctx) =>
    ctx.storage.store(new Blob(["owner"], { type: "image/png" })),
  );
  expect(
    await f.t.mutation(internal.bookImages.register, {
      importId: ownerInput.importId,
      articleId: ownerArticle,
      storageId: kept,
      href: "owner.png",
    }),
  ).not.toBeNull();
  const removed: Id<"_storage">[] = [];
  await f.t.run(async (ctx) => {
    for (let index = 0; index < 51; index++) {
      const storageId = await ctx.storage.store(
        new Blob([`fixture-${index}`], { type: "image/png" }),
      );
      removed.push(storageId);
      await ctx.db.insert("bookImages", {
        userId: f.readerLibraryId,
        articleId,
        storageId,
        href: `${index}.png`,
      });
    }
    for (const job of await ctx.db.system
      .query("_scheduled_functions")
      .take(100))
      await ctx.scheduler.cancel(job._id);
  });
  await f.reader.mutation(api.account.deleteMine, { confirmation: "DELETE" });
  expect(
    await f.t.mutation(internal.bookImages.register, {
      importId: input.importId,
      articleId,
      storageId: kept,
      href: "late.png",
    }),
  ).toBeNull();
  await runScheduled(f.t, { maxSteps: 300 });
  const remaining = await f.t.run((ctx) =>
    ctx.db.query("bookImages").take(100),
  );
  expect(remaining).toHaveLength(1);
  expect(remaining[0]?.userId).toBe("default_user");
  expect(await f.t.run((ctx) => ctx.db.system.get(kept))).not.toBeNull();
  for (const storageId of removed)
    expect(await f.t.run((ctx) => ctx.storage.get(storageId))).toBeNull();
});

it("lets a new copy share a book that was imported before pictures were matched", async () => {
  const f = await secondReaderTest(modules);
  const bring = async (client: typeof f.owner) => {
    const input = await start(f, makeEpub(), client);
    await f.t.action(internal.actions.importEpub.run, {
      importId: input.importId,
    });
  };
  const images = () => f.t.run((ctx) => ctx.db.query("bookImages").take(5));
  await bring(f.owner);
  await f.t.run(async (ctx) => {
    for (const image of await ctx.db.query("bookImages").take(5))
      await ctx.db.patch("bookImages", image._id, { sha256: undefined });
  });

  await f.t.mutation(internal.sharedTextBackfill.run, { table: "bookImages" });
  expect((await images()).map((image) => image.sha256)).toEqual([
    expect.stringMatching(/^[a-f0-9]{64}$/),
  ]);
  await bring(f.reader);
  const [old, added] = await images();
  expect(added?.storageId).toBe(old?.storageId);
  expect(
    await f.t.run((ctx) => ctx.db.system.query("_storage").take(10)),
  ).toHaveLength(1);
  expect(
    await f.t.run((ctx) => ctx.db.query("sharedTexts").take(5)),
  ).toHaveLength(1);
});

it("stores the text and the pictures of a book once when two readers bring the same file", async () => {
  const f = await secondReaderTest(modules);
  const articleIds: Id<"articles">[] = [];
  for (const client of [f.owner, f.reader]) {
    const input = await start(f, makeEpub(), client);
    await f.t.action(internal.actions.importEpub.run, {
      importId: input.importId,
    });
    const row = await f.t.run((ctx) => ctx.db.get(input.importId));
    if (!row?.articleId) throw new Error("Missing book");
    articleIds.push(row.articleId);
  }
  const [mine, theirs] = articleIds;
  if (!mine || !theirs) throw new Error("Missing book");

  const images = await f.t.run((ctx) => ctx.db.query("bookImages").take(5));
  expect(images.map((image) => image.userId).sort()).toEqual(
    ["default_user", f.readerLibraryId].sort(),
  );
  const storageId = images[0]?.storageId;
  if (!storageId) throw new Error("Missing image");
  expect(images[1]?.storageId).toBe(storageId);
  const files = await f.t.run((ctx) =>
    ctx.db.system.query("_storage").take(10),
  );
  expect(files.map((file) => file._id)).toEqual([storageId]);
  expect(
    await f.t.run((ctx) => ctx.db.query("sharedTexts").take(5)),
  ).toHaveLength(1);
  const part = await f.reader.query(api.books.unit, {
    articleId: theirs,
    index: 0,
  });
  expect(part?.contentHtml).toContain("<img src=");
  expect(part?.contentHtml).toBe(
    (await f.owner.query(api.books.unit, { articleId: mine, index: 0 }))
      ?.contentHtml,
  );

  await f.t.run(async (ctx) => {
    for (const job of await ctx.db.system
      .query("_scheduled_functions")
      .take(100))
      await ctx.scheduler.cancel(job._id);
  });
  await f.reader.mutation(api.account.deleteMine, { confirmation: "DELETE" });
  await runScheduled(f.t, { maxSteps: 300 });
  expect(await f.t.run((ctx) => ctx.db.get(theirs))).toBeNull();
  expect(await f.t.run((ctx) => ctx.db.system.get(storageId))).not.toBeNull();
  expect(
    (await f.owner.query(api.books.unit, { articleId: mine, index: 0 }))
      ?.contentHtml,
  ).toContain("<img src=");
  await f.t.run((ctx) => purgeImages(ctx, "default_user"));
  expect(await f.t.run((ctx) => ctx.db.system.get(storageId))).toBeNull();
});
