/// <reference types="vite/client" />
import { appendFileSync } from "node:fs";
import { convexTest } from "convex-test";
import { expect, it, onTestFailed } from "vitest";
import {
  seedBudgetVectors,
  seedBudgetVocabulary,
} from "../test/tag-budget-fixture";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { metadataTriggers } from "./lib/metadataTriggers";
import {
  aliasState,
  migrateTagAliases,
  verifyAndActivateTagAliases,
} from "./lib/tagAliases";
import {
  migrateTagVectors,
  verifyAndActivateTagVectors,
} from "./lib/tagVectors";
import { purgeTagVocabulary } from "./lib/tagVocabulary";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const userId = "default_user";
const names = ["alpha", "beta", "gamma"];
function evidence(label: string, value: string) {
  const line = `${label} ${value}`;
  console.log(line);
  if (process.env.TAG_ASSIGNMENT_EVIDENCE)
    appendFileSync(process.env.TAG_ASSIGNMENT_EVIDENCE, `${line}\n`);
}

async function fixture(
  ready: boolean,
  maxReadBytes?: number,
  shortAliases = false,
  construction: "seed" | "vocabulary" | "aliases" = "seed",
) {
  const t = convexTest({
    schema,
    modules,
    transactionLimits: maxReadBytes ? { bytesRead: maxReadBytes } : true,
  });
  const articleId = await t.run((ctx) =>
    ctx.db.insert("articles", {
      userId,
      guid: "large-tags",
      url: "https://example.com/large-tags",
      title: "Fixture",
      extractionStatus: "extracted",
      annotationStatus: "annotated",
      createdAt: 0,
    }),
  );
  const tagIds: Id<"tags">[] = [];
  for (let start = 0; start < 540; start += 20)
    await t.run(async (ctx) => {
      for (let i = start; i < start + 20; i++) {
        const name = names[i] ?? `topic ${i}`;
        tagIds.push(
          await ctx.db.insert("tags", {
            userId,
            name,
            key: name,
            aliases: [
              `alias-${"x".repeat(15_500)}-${i}`,
              ...(shortAliases && i < 3 ? [`known${i}`] : []),
            ],
            count: 0,
            status: "active",
            createdAt: i,
            embedding: Array.from({ length: 1536 }, () => 0.125),
          }),
        );
      }
    });
  if (ready && construction !== "vocabulary")
    await seedBudgetVocabulary(
      t,
      userId,
      tagIds,
      construction === "seed" && shortAliases,
    );
  if (ready && construction === "vocabulary") {
    let done = false;
    let maxReadBytes = 0;
    let maxWriteBytes = 0;
    for (let page = 0; page < 600 && !done; page++) {
      const measured = await t.run(async (ctx) => {
        const result = await ctx.runMutation(internal.tags.migrateVocabulary, {
          userId,
        });
        return { result, metrics: await ctx.meta.getTransactionMetrics() };
      });
      done = measured.result.done;
      maxReadBytes = Math.max(maxReadBytes, measured.metrics.bytesRead.used);
      maxWriteBytes = Math.max(
        maxWriteBytes,
        measured.metrics.bytesWritten.used,
      );
    }
    evidence(
      "B12 installed migration maxima",
      JSON.stringify({ maxReadBytes, maxWriteBytes }),
    );
    expect(done).toBe(true);
  }
  if (ready && shortAliases && construction !== "vocabulary") {
    let done = false;
    for (
      let page = 0;
      construction === "aliases" && page < 600 && !done;
      page++
    )
      done = (
        await t.run(async (ctx) => {
          const result = await migrateTagAliases(ctx, userId);
          const metrics = await ctx.meta.getTransactionMetrics();
          expect(metrics.bytesRead.used).toBeLessThan(1_000_000);
          return result;
        })
      ).done;
    if (construction === "aliases") expect(done).toBe(true);
    const sources = await t.run((ctx) =>
      ctx.db.query("tagAliasSources").collect(),
    );
    expect(sources).toHaveLength(540);
    for (let start = 0; start < sources.length; start += 20)
      await t.run(async (ctx) => {
        for (const source of sources.slice(start, start + 20)) {
          const tag = await ctx.db.get(source.tagId);
          if (!tag) throw new Error("Missing canonical fixture tag");
          const rows = await ctx.db
            .query("tagAliases")
            .withIndex("by_tagId", (q) => q.eq("tagId", tag._id))
            .collect();
          const index = names.indexOf(tag.key);
          expect(rows.map((r) => r.alias)).toEqual(
            index < 0 ? [] : [`known${index}`],
          );
          for (const row of rows)
            expect(row).toMatchObject({
              key: tag.key,
              userId: tag.userId,
              sourceCreationTime: tag._creationTime,
            });
        }
        expect(
          (await ctx.meta.getTransactionMetrics()).bytesRead.used,
        ).toBeLessThan(1_000_000);
      });
    if (!maxReadBytes) {
      await t.run(async (ctx) => {
        expect(await verifyAndActivateTagAliases(ctx, userId)).toBe(true);
        evidence(
          "B12 alias production activation metrics",
          JSON.stringify(await ctx.meta.getTransactionMetrics()),
        );
      });
    } else
      await t.run(async (ctx) => {
        const state = await aliasState(ctx, userId);
        if (!state?.backfilled || state.overflow)
          throw new Error("Incomplete stress projection");
        expect(await ctx.db.query("tagAliases").collect()).toHaveLength(3);
        await ctx.db.patch(state._id, { ready: true });
      });
  }
  return { t, articleId, tagIds };
}

async function measuredAssignment(
  f: Awaited<ReturnType<typeof fixture>>,
  phase: string,
  proposals = names.map((name) => ({ name })),
  bounded = false,
) {
  return f.t.run(async (ctx) => {
    const links = await ctx.runMutation(internal.tags.assign, {
      userId,
      articleId: f.articleId,
      proposals,
    });
    const metrics = await ctx.meta.getTransactionMetrics();
    if (bounded) {
      expect(metrics.bytesRead.used).toBeLessThan(1_000_000);
    }
    evidence(
      "B12 installed writer metrics",
      JSON.stringify({ phase, ...metrics }),
    );
    return links;
  });
}

async function activateBudgetVectors(
  current: Awaited<ReturnType<typeof fixture>>,
) {
  // The legacy one-snapshot boolean still refuses this >8MB baseline.
  expect(
    await current.t.run((ctx) => verifyAndActivateTagVectors(ctx, userId)),
  ).toBe(false);
  const initialProofStatus = await current.t.query(
    internal.tags.vectorProofStatus,
    { userId },
  );
  if (!initialProofStatus) throw new Error("Missing vector proof state");
  let proof = await current.t.mutation(internal.tags.beginVectorProof, {
    userId,
    expectedStateId: initialProofStatus.stateId,
    expectedRun: 0,
  });
  expect(proof).not.toBeNull();
  const activationMetrics = [];
  for (
    let i = 0;
    i < 100 && proof && proof.phase !== "complete" && proof.phase !== "failed";
    i++
  ) {
    const { token, step: expectedStep } = proof;
    const measured = await current.t.run(async (ctx) => {
      const result = await ctx.runMutation(internal.tags.stepVectorProof, {
        userId,
        token,
        expectedStep,
      });
      return { result, metrics: await ctx.meta.getTransactionMetrics() };
    });
    activationMetrics.push({ phase: proof.phase, ...measured.metrics });
    expect(measured.metrics.bytesRead.used).toBeLessThan(8_000_000);
    expect(measured.metrics.bytesWritten.used).toBeLessThan(10_000);
    proof = measured.result;
  }
  expect(proof?.phase).toBe("complete");
  evidence(
    "B12 production paged vector activation",
    JSON.stringify(activationMetrics),
  );
}

it.each([false, true])(
  "seeds only active AVL nodes while retaining canonical candidate and overflow rows (overflow: %s)",
  async (overflow) => {
    const t = convexTest({ schema, modules, transactionLimits: true });
    const tagIds = await t.run(async (ctx) => {
      const ids: Id<"tags">[] = [];
      for (const [key, status, count] of [
        ["alpha", "active", 2],
        ["candidate", "candidate", 10],
        ["beta", "active", 1],
      ] as const)
        ids.push(
          await ctx.db.insert("tags", {
            userId,
            key,
            name: key,
            aliases: [],
            status,
            count,
            createdAt: 0,
          }),
        );
      if (overflow)
        ids.push(
          await ctx.db.insert("tags", {
            userId,
            key: "oversized",
            name: "oversized",
            aliases: [],
            description: "x".repeat(17_000),
            status: "active",
            count: 20,
            createdAt: 0,
          }),
        );
      return ids;
    });
    const canonical = await t.run((ctx) => ctx.db.query("tags").collect());
    await seedBudgetVocabulary(t, userId, tagIds, false);
    expect(await t.run((ctx) => ctx.db.query("tags").collect())).toEqual(
      canonical,
    );
    const nodes = await t.run((ctx) => ctx.db.query("tagVocabulary").collect());
    expect(new Set(nodes.map((node) => node.tagId))).toEqual(new Set(tagIds));
    expect(
      await t.run((ctx) => ctx.db.query("tagVocabularyPayloads").collect()),
    ).toHaveLength(tagIds.length);
    for (const node of nodes.filter((node) => !node.active))
      expect(node).toMatchObject({ left: null, right: null, height: 1 });
    expect(
      await t.run((ctx) => ctx.db.query("tagVocabularyState").unique()),
    ).toMatchObject({ ready: true, overflow: Number(overflow) });
    const expected = canonical
      .filter((tag) => tag.status === "active")
      .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key))
      .map(({ name, key, aliases }) => ({ name, key, aliases }));
    expect(await t.query(internal.tags.vocabulary, { userId })).toEqual(
      expected,
    );
    if (overflow) {
      const oversized = canonical.find((tag) => tag.key === "oversized");
      if (!oversized) throw new Error("Missing overflow fixture tag");
      await t.run((ctx) =>
        metadataTriggers
          .wrapDB(ctx)
          .db.patch(oversized._id, { description: "bounded" }),
      );
      expect(
        await t.run((ctx) => ctx.db.query("tagVocabularyState").unique()),
      ).toMatchObject({ ready: true, overflow: 0 });
      expect(await t.query(internal.tags.vocabulary, { userId })).toEqual(
        expected,
      );
    }
  },
);

it("migrates vocabulary for all 540 unchanged full payloads through production functions", async () => {
  const current = await fixture(true, undefined, true, "vocabulary");
  expect(
    await current.t.run((ctx) => ctx.db.query("tagVocabulary").collect()),
  ).toHaveLength(540);
});

it("migrates and activates aliases for all 540 unchanged full payloads through production functions", async () => {
  await fixture(true, undefined, true, "aliases");
});

it("migrates all 540 unchanged full vectors within native budgets", async () => {
  const current = await fixture(false, undefined, true);
  let done = false;
  let migrationRead = 0;
  let migrationWrite = 0;
  for (let i = 0; i < 600 && !done; i++) {
    const measured = await current.t.run(async (ctx) => {
      const result = await migrateTagVectors(ctx, userId);
      return { result, metrics: await ctx.meta.getTransactionMetrics() };
    });
    done = measured.result.done;
    migrationRead = Math.max(migrationRead, measured.metrics.bytesRead.used);
    migrationWrite = Math.max(
      migrationWrite,
      measured.metrics.bytesWritten.used,
    );
  }
  expect(done).toBe(true);
  expect(migrationRead).toBeLessThan(1_000_000);
  expect(migrationWrite).toBeLessThan(1_000_000);
  evidence(
    "B12 vector migration maxima",
    JSON.stringify({ migrationRead, migrationWrite }),
  );
  expect(
    await current.t.run((ctx) => ctx.db.query("tagVectorState").unique()),
  ).toMatchObject({ backfilled: true, count: 540, ready: false });
});

it("activates all 540 unchanged full vectors through production paged proof", async () => {
  const current = await fixture(false, undefined, true);
  await seedBudgetVectors(current.t, userId, current.tagIds);
  await activateBudgetVectors(current);
});

it("assigns actual candidate/semantic proposals and relinks with the unchanged 540 full payloads under native limits", async () => {
  const current = await fixture(true, undefined, true);
  await seedBudgetVectors(current.t, userId, current.tagIds);
  await activateBudgetVectors(current);
  const semantic = {
    name: "semantic synonym",
    embedding: Array(1536).fill(0.125),
  };
  const novel = {
    name: "novel candidate",
    embedding: Array.from({ length: 1536 }, (_, i) => (i % 2 ? 0.125 : -0.125)),
  };
  const proposals = [semantic, novel, { name: "novel candidate" }];
  let expected: string[] = [];
  for (const phase of [
    "native candidate+semantic",
    "native candidate+semantic unlink/relink",
  ]) {
    const result = await current.t.run(async (ctx) => {
      const ids = await ctx.runMutation(internal.tags.assign, {
        userId,
        articleId: current.articleId,
        proposals,
      });
      const metrics = await ctx.meta.getTransactionMetrics();
      expect(metrics.bytesRead.used).toBeLessThan(12_000_000);
      expect(metrics.bytesWritten.used).toBeLessThan(1_000_000);
      evidence(
        "B12 actual semantic assignment",
        JSON.stringify({ phase, ...metrics }),
      );
      return ids;
    });
    expect(result).toHaveLength(2);
    if (expected.length) expect(result).toEqual(expected);
    expected = result;
  }
  // A true .8-.9 near miss links both the candidate and its nearest tag.
  const near = Array.from(
    { length: 1536 },
    (_, i) => 0.85 + (i % 2 ? 1 : -1) * Math.sqrt(1 - 0.85 ** 2),
  );
  for (const phase of [
    "native near candidate",
    "native near candidate unlink/relink",
  ]) {
    await current.t.run(async (ctx) => {
      expect(
        await ctx.runMutation(internal.tags.assign, {
          userId,
          articleId: current.articleId,
          proposals: [{ name: "near candidate", embedding: near }],
        }),
      ).toHaveLength(2);
      const metrics = await ctx.meta.getTransactionMetrics();
      expect(metrics.bytesRead.used).toBeLessThan(12_000_000);
      expect(metrics.bytesWritten.used).toBeLessThan(1_000_000);
      evidence(
        "B12 actual near assignment",
        JSON.stringify({ phase, ...metrics }),
      );
    });
  }
  await current.t.run(async (ctx) => {
    const alpha = await ctx.db
      .query("tags")
      .withIndex("by_user_key", (q) =>
        q.eq("userId", userId).eq("key", "alpha"),
      )
      .unique();
    const beta = await ctx.db
      .query("tags")
      .withIndex("by_user_key", (q) => q.eq("userId", userId).eq("key", "beta"))
      .unique();
    if (!alpha || !beta) throw new Error("Missing large fixture candidate");
    await metadataTriggers.wrapDB(ctx).db.patch(alpha._id, {
      status: "candidate",
      count: 1,
      nearestTagId: beta._id,
    });
  });
  for (const phase of [
    "native full-payload exact candidate",
    "native full-payload exact candidate relink",
  ]) {
    await current.t.run(async (ctx) => {
      expect(
        await ctx.runMutation(internal.tags.assign, {
          userId,
          articleId: current.articleId,
          proposals: [{ name: "alpha" }, { name: "alpha" }],
        }),
      ).toHaveLength(2);
      const metrics = await ctx.meta.getTransactionMetrics();
      expect(metrics.bytesRead.used).toBeLessThan(12_000_000);
      expect(metrics.bytesWritten.used).toBeLessThan(1_000_000);
      evidence(
        "B12 actual exact candidate",
        JSON.stringify({ phase, ...metrics }),
      );
    });
  }
}, 30_000);

it("assigns and replaces three existing active names under a native 1MB read limit", async () => {
  const current = await fixture(true, 1_000_000);
  const assigned = await measuredAssignment(
    current,
    "native 1MB exact",
    undefined,
    true,
  );
  expect(assigned).toHaveLength(3);
  expect(
    await measuredAssignment(
      current,
      "native 1MB three unlink/relinks",
      undefined,
      true,
    ),
  ).toEqual(assigned);
});

it("assigns/relinks three exact aliases with the SAME 540 vectors and 15.5KB raw alias payloads under native 1MB", async () => {
  const current = await fixture(true, 1_000_000, true);
  const proposals = names.map((_, i) => ({ name: `known${i}` }));
  const assigned = await measuredAssignment(
    current,
    "native 1MB exact aliases",
    proposals,
    true,
  );
  expect(assigned).toHaveLength(3);
  expect(
    await measuredAssignment(
      current,
      "native 1MB alias unlink/relinks",
      proposals,
      true,
    ),
  ).toEqual(assigned);
  expect(
    await measuredAssignment(
      current,
      "native 1MB alias to direct relink",
      undefined,
      true,
    ),
  ).toEqual(assigned);
});

it("activates the full 540-tag alias projection with bounded same-snapshot winner proof, then preserves near-limit unsupported fallback", async () => {
  const current = await fixture(true, undefined, true);
  const proposals = names.map((_, i) => ({ name: `known${i}` }));
  expect(
    await measuredAssignment(
      current,
      "production-gated alias exact",
      proposals,
      true,
    ),
  ).toHaveLength(3);
  expect(
    await measuredAssignment(
      current,
      "alias unsupported final proposal: no speculative vectors",
      [{ name: "known0" }, { name: "known1" }, { name: "absent" }],
    ),
  ).toHaveLength(2);
});

it("keeps a previously valid near-limit assignment valid with installed vocabulary maintenance", async () => {
  let phase = "baseline setup";
  onTestFailed(() => console.error("Tag writer budget phase:", phase));
  const registered = metadataTriggers.registered.tags;
  expect(registered?.length).toBeGreaterThan(0);
  const baseline = await fixture(false);
  try {
    // The canonical assignment algorithm is unchanged. Disable only the new
    // tag projection to measure the previously deployed writer's read budget.
    delete metadataTriggers.registered.tags;
    phase = "baseline assignment";
    expect(await measuredAssignment(baseline, phase)).toHaveLength(3);
    phase = "baseline unlink + relink";
    expect(await measuredAssignment(baseline, phase)).toHaveLength(3);
  } finally {
    metadataTriggers.registered.tags = registered;
  }
  phase = "ready metadata setup";
  const current = await fixture(true);
  phase = "maintained assignment";
  expect(
    await measuredAssignment(current, phase, undefined, true),
  ).toHaveLength(3);
  phase = "maintained unlink + relink";
  expect(
    await measuredAssignment(current, phase, undefined, true),
  ).toHaveLength(3);
  phase = "legacy full scan: MAX3 with four proposals and three prior links";
  expect(
    await measuredAssignment(current, phase, [
      ...names.map((name) => ({ name })),
      { name: "ignored after MAX3" },
    ]),
  ).toHaveLength(3);
  phase = "unsupported final name: no speculative vector hydration";
  expect(
    await measuredAssignment(current, phase, [
      { name: "alpha" },
      { name: "beta" },
      { name: "absent" },
    ]),
  ).toHaveLength(2);
  phase = "restore exact links";
  expect(
    await measuredAssignment(current, phase, undefined, true),
  ).toHaveLength(3);
  const tags = await current.t.run((ctx) => ctx.db.query("tags").collect());
  expect(
    tags
      .filter((tag) => tag.count === 1)
      .map((tag) => tag.name)
      .sort(),
  ).toEqual(names);
  expect(tags).toHaveLength(540);
  const state = await current.t.run((ctx) =>
    ctx.db.query("tagVocabularyState").unique(),
  );
  expect(state).toMatchObject({ ready: true, overflow: 0 });
  const expected = tags
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key))
    .slice(0, 150)
    .map(({ name, key, aliases }) => ({ name, key, aliases }));
  expect(await current.t.query(internal.tags.vocabulary, { userId })).toEqual(
    expected,
  );
  expect(
    await current.t.query(internal.tags.missingEmbeddings, { userId }),
  ).toEqual([]);
  await current.t.run(async (ctx) => {
    const prompt = await ctx.runQuery(internal.tags.vocabulary, { userId });
    evidence(
      "B12 installed prompt metrics",
      JSON.stringify({
        count: prompt.length,
        ...(await ctx.meta.getTransactionMetrics()),
      }),
    );
  });
  phase = "generic replace / delete / ownership transfer";
  await current.t.run(async (raw) => {
    const { db } = metadataTriggers.wrapDB(raw);
    const alpha = tags.find((tag) => tag.name === "alpha");
    const beta = tags.find((tag) => tag.name === "beta");
    const gamma = tags.find((tag) => tag.name === "gamma");
    if (!alpha || !beta || !gamma) throw new Error("Missing fixture tags");
    await db.insert("readers", {
      authId: "budget-other-reader",
      libraryId: "budget-other-library",
      status: "disabled",
      createdAt: 1,
    });
    await db.replace(alpha._id, {
      userId,
      key: "renamedalpha",
      name: "renamed alpha",
      aliases: alpha.aliases,
      count: alpha.count,
      status: alpha.status,
      createdAt: alpha.createdAt,
      embedding: alpha.embedding,
    });
    await db.delete(beta._id);
    await db.patch(gamma._id, { userId: "budget-other-library" });
    evidence(
      "B12 installed generic writer metrics",
      JSON.stringify(await raw.meta.getTransactionMetrics()),
    );
  });
  const nodes = await current.t.run((ctx) =>
    ctx.db.query("tagVocabulary").collect(),
  );
  const payloads = await current.t.run((ctx) =>
    ctx.db.query("tagVocabularyPayloads").collect(),
  );
  expect(nodes).toHaveLength(539);
  expect(payloads).toHaveLength(539);
  expect(nodes.filter((row) => row.userId === userId)).toHaveLength(538);
  expect(payloads.filter((row) => row.userId === userId)).toHaveLength(538);
  expect(
    await current.t.query(internal.tags.vocabulary, {
      userId: "budget-other-library",
    }),
  ).toEqual([
    {
      name: "gamma",
      key: "gamma",
      aliases: tags.find((tag) => tag.name === "gamma")?.aliases,
    },
  ]);
  const afterGeneric = await current.t.query(internal.tags.vocabulary, {
    userId,
  });
  expect(afterGeneric[0]).toMatchObject({
    name: "renamed alpha",
    key: "renamedalpha",
  });
  expect(
    afterGeneric.some((row) => row.key === "beta" || row.key === "gamma"),
  ).toBe(false);
  phase = "purge and late canonical write";
  await current.t.run(async (raw) => {
    const reader = await raw.db
      .query("readers")
      .withIndex("by_libraryId", (q) =>
        q.eq("libraryId", "budget-other-library"),
      )
      .unique();
    const gamma = tags.find((tag) => tag.name === "gamma");
    if (!reader || !gamma) throw new Error("Missing transferred fixture");
    await raw.db.patch(reader._id, { deletingAt: 1 });
    expect(await purgeTagVocabulary(raw, "budget-other-library")).toBe(1);
    const { db } = metadataTriggers.wrapDB(raw);
    await db.patch(gamma._id, { count: 2 });
    evidence(
      "B12 installed purge/late-write metrics",
      JSON.stringify(await raw.meta.getTransactionMetrics()),
    );
  });
  await current.t.run(async (ctx) => {
    expect(await purgeTagVocabulary(ctx, "budget-other-library")).toBe(1);
    expect(await purgeTagVocabulary(ctx, "budget-other-library")).toBe(0);
  });
  expect(
    await current.t.query(internal.tags.vocabulary, {
      userId: "budget-other-library",
    }),
  ).toEqual([]);
  expect(
    await current.t.run((ctx) =>
      ctx.db
        .query("tagVocabularyPayloads")
        .withIndex("by_userId", (q) => q.eq("userId", "budget-other-library"))
        .collect(),
    ),
  ).toEqual([]);
});
