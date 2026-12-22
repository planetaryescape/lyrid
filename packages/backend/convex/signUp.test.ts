/// <reference types="vite/client" />
import { afterEach, describe, expect, it, vi } from "vitest";
import { addReader, secondReaderTest } from "../test/owner";
import { api, components, internal } from "./_generated/api";
import { MAX_OPEN_FEEDS, spendDocumentAllowance } from "./lib/openSignUpLimits";
import { READER_LIMITS } from "./limits";
import { SIGN_UP_LIMITS } from "./signUp";

const modules = import.meta.glob("./**/*.ts");
const PASSWORD = "fixture-only-password-1234";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

type Fixture = Awaited<ReturnType<typeof secondReaderTest>>;

function signUp(
  t: Fixture["t"],
  body: { email: string; password?: string; name?: string },
  headers: Record<string, string> = {},
) {
  vi.stubEnv(
    "BETTER_AUTH_SECRET",
    "fixture-only-secret-at-least-32-characters",
  );
  return t.fetch("/api/auth/sign-up/email", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://reader.example.com",
      ...headers,
    },
    body: JSON.stringify({ password: PASSWORD, name: "New Reader", ...body }),
  });
}

/** A signed-in client for an account created through sign-up. */
async function clientFor(t: Fixture["t"], email: string) {
  const user = await t.query(components.betterAuth.adapter.findOne, {
    model: "user",
    where: [{ field: "email", value: email }],
  });
  if (!user) throw new Error("Fixture user missing");
  const session = await t.query(components.betterAuth.adapter.findOne, {
    model: "session",
    where: [{ field: "userId", value: user._id }],
  });
  if (!session) throw new Error("Fixture session missing");
  return {
    userId: String(user._id),
    client: t.withIdentity({
      issuer: process.env.CONVEX_SITE_URL,
      subject: user._id,
      sessionId: session._id,
    }),
  };
}

async function readerCount(t: Fixture["t"]) {
  return (await t.run((ctx) => ctx.db.query("readers").take(200))).length;
}

describe("open sign-up", () => {
  it("gives a stranger an isolated library without an invite", async () => {
    const { t, owner } = await secondReaderTest(modules);
    const response = await signUp(t, { email: "New.Reader@example.com" });
    expect(response.status).toBe(200);
    const { userId, client } = await clientFor(t, "new.reader@example.com");
    const row = await t.run((ctx) =>
      ctx.db
        .query("readers")
        .withIndex("by_authId", (q) => q.eq("authId", userId))
        .unique(),
    );
    expect(row).toMatchObject({
      libraryId: userId,
      status: "active",
      email: "new.reader@example.com",
      openSignUp: true,
    });
    expect(await client.query(api.auth.currentReader, {})).toEqual({
      isOwner: false,
      email: "new.reader@example.com",
      name: "New Reader",
    });
    await client.mutation(api.feeds.add, {
      url: "https://new.example/feed",
      title: "New reader's feed",
    });
    await owner.mutation(api.feeds.add, {
      url: "https://owner.example/feed",
      title: "Owner feed",
    });
    expect(
      (await client.query(api.feeds.list, {})).map((feed) => feed.title),
    ).toEqual(["New reader's feed"]);
    expect(
      (await owner.query(api.feeds.list, {})).map((feed) => feed.title),
    ).toEqual(["Owner feed"]);
    await expect(client.query(api.readers.list, {})).rejects.toThrow("Sign in");
  });

  it("accepts sign-up from an old invite link and leaves the invite alone", async () => {
    const { t } = await secondReaderTest(modules);
    const inviteId = await t.run((ctx) =>
      ctx.db.insert("invites", {
        tokenHash: "a".repeat(64),
        email: "someone@example.com",
        expiresAt: 1,
        createdAt: 1,
      }),
    );
    const before = await t.run((ctx) => ctx.db.get(inviteId));
    const response = await signUp(
      t,
      { email: "new.reader@example.com" },
      { "x-reader-invite": "an-old-token" },
    );
    expect(response.status).toBe(200);
    expect(await t.run((ctx) => ctx.db.get(inviteId))).toEqual(before);
  });

  it("does not replace an existing account", async () => {
    const { t } = await secondReaderTest(modules);
    expect((await signUp(t, { email: "one@example.com" })).status).toBe(200);
    const count = await readerCount(t);
    const again = await signUp(t, {
      email: "ONE@example.com",
      password: "a-different-password-1234",
    });
    expect(again.status).toBe(422);
    expect(await readerCount(t)).toBe(count);
  });

  it("refuses everyone when the operator closes sign-up", async () => {
    const { t } = await secondReaderTest(modules);
    vi.stubEnv("SIGN_UPS", "closed");
    const count = await readerCount(t);
    const response = await signUp(t, { email: "new.reader@example.com" });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "SIGN_UP_CLOSED" });
    expect(await readerCount(t)).toBe(count);
    expect(await t.query(api.ownerSetup.availability, {})).toEqual({
      claimed: true,
      signUpsOpen: false,
    });
  });

  it("does not treat a wrong setup token as an open sign-up", async () => {
    const { t } = await secondReaderTest(modules);
    const response = await signUp(
      t,
      { email: "new.reader@example.com" },
      { "x-reader-setup": "not-a-setup-token" },
    );
    expect(response.status).toBe(403);
  });

  it("never opens a second account on the owner's library", async () => {
    const { t } = await secondReaderTest(modules);
    await expect(
      t.mutation(internal.auth.onCreate, {
        model: "user",
        doc: { _id: "default_user", email: "new.reader@example.com" },
      }),
    ).rejects.toThrow("Sign-up is closed");
  });

  it("limits new accounts by the hour and by the day", async () => {
    vi.useFakeTimers();
    const { t } = await secondReaderTest(modules);
    const create = (id: string) =>
      t.mutation(internal.auth.onCreate, {
        model: "user",
        doc: { _id: id, email: `${id}@example.com` },
      });
    const { accountsPerHour, accountsPerDay } = SIGN_UP_LIMITS;
    let made = 0;
    for (let hour = 0; made < accountsPerDay; hour++) {
      for (let i = 0; i < accountsPerHour; i++) await create(`reader${made++}`);
      await expect(create("late")).rejects.toThrow("Too many new accounts");
      expect(await t.mutation(internal.signUp.admit, {})).toBe("busy");
      vi.advanceTimersByTime(60 * 60_000);
      await t.mutation(internal.access.sweepAuthAttempts, {});
    }
    await t.run(async (ctx) => {
      for (const reader of await ctx.db.query("readers").collect())
        await ctx.db.delete(reader._id);
    });
    await expect(create("late")).rejects.toThrow("Too many new accounts");
    expect(await t.mutation(internal.signUp.admit, {})).toBe("busy");
    vi.advanceTimersByTime(24 * 60 * 60_000);
    expect(await t.mutation(internal.signUp.admit, {})).toBe("open");
    await create("late");
  });
});

describe("deleting an open account", () => {
  it("leaves an old request and invite for the same address alone", async () => {
    vi.useFakeTimers();
    const { t } = await secondReaderTest(modules);
    const email = "asked@example.com";
    await t.run(async (ctx) => {
      const requestId = await ctx.db.insert("accessRequests", {
        email,
        name: "Asked",
        status: "approved",
        createdAt: 1,
      });
      await ctx.db.insert("invites", {
        tokenHash: "b".repeat(64),
        email,
        requestId,
        expiresAt: 1,
        createdAt: 1,
      });
    });
    await signUp(t, { email });
    const { client, userId } = await clientFor(t, email);
    await client.mutation(api.account.deleteMine, { confirmation: "DELETE" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const left = await t.run(async (ctx) => ({
      readers: (await ctx.db.query("readers").collect()).map(
        (reader) => reader.libraryId,
      ),
      requests: (await ctx.db.query("accessRequests").collect()).length,
      invites: (await ctx.db.query("invites").collect()).length,
    }));
    expect(left.readers).not.toContain(userId);
    expect(left).toMatchObject({ requests: 1, invites: 1 });
  });
});

describe("limits for open sign-ups", () => {
  it("caps feeds for a new reader but not for an existing one", async () => {
    const { t, reader } = await secondReaderTest(modules);
    await signUp(t, { email: "new.reader@example.com" });
    const { client } = await clientFor(t, "new.reader@example.com");
    const add = (who: typeof client, i: number) =>
      who.mutation(api.feeds.add, {
        url: `https://feed${i}.example/feed`,
        title: `Feed ${i}`,
      });
    for (let i = 0; i < MAX_OPEN_FEEDS; i++) {
      await add(client, i);
      await add(reader, i);
    }
    await expect(add(client, MAX_OPEN_FEEDS)).rejects.toThrow(
      "You can follow up to 50 feeds",
    );
    await add(reader, MAX_OPEN_FEEDS);
  });

  it("caps documents over a month for a new reader only", async () => {
    vi.useFakeTimers();
    const { t, reader } = await secondReaderTest(modules);
    await signUp(t, { email: "new.reader@example.com" });
    const { client, userId } = await clientFor(t, "new.reader@example.com");
    const spend = (id: string) =>
      t.run((ctx) => spendDocumentAllowance(ctx, id));
    const file = { sha256: "a".repeat(64), size: 1000 };
    for (let i = 0; i < READER_LIMITS.documentsMonthly.max; i++)
      expect(await spend(userId)).toBe(true);
    await expect(
      client.mutation(api.documentImports.generateUploadUrl, file),
    ).rejects.toThrow("60 documents in the last 30 days");
    await expect(
      reader.mutation(api.documentImports.generateUploadUrl, file),
    ).resolves.toBeDefined();
  });

  it("keeps the operator's licensed Bible key for existing readers", async () => {
    vi.stubEnv("YOUVERSION_READING_ENABLED", "true");
    vi.stubEnv("YOUVERSION_APP_KEY", "fixture-only-key");
    const { t, reader } = await secondReaderTest(modules);
    await signUp(t, { email: "new.reader@example.com" });
    const { client } = await clientFor(t, "new.reader@example.com");
    for (const who of [client, reader])
      await who.mutation(api.bible.setPreferences, { enabled: true });
    const available = async (who: typeof client) =>
      (await who.query(api.bible.translations, {}))
        .filter((translation) => translation.available)
        .map((translation) => translation.code);
    expect(await available(client)).toEqual(["web"]);
    expect((await available(reader)).length).toBeGreaterThan(1);
    vi.stubEnv("YOUVERSION_OPEN_SIGN_UPS", "true");
    expect(await available(client)).toEqual(await available(reader));
  });
});

describe("app versions that still show the invite flow", () => {
  it("answers an access request without storing it", async () => {
    vi.stubEnv("SITE_URL", "https://reader.example.org");
    const { t } = await secondReaderTest(modules);
    const answer = await t.mutation(api.waitlist.request, {
      email: "someone@example.com",
      name: "Someone",
      note: "Hello",
    });
    expect(answer.message).toContain("https://reader.example.org");
    expect(
      await t.run((ctx) => ctx.db.query("accessRequests").take(5)),
    ).toEqual([]);
  });

  it("shows the owner nothing to review and refuses other readers", async () => {
    const { t, owner, reader } = await secondReaderTest(modules);
    expect(await owner.query(api.waitlist.listRequests, {})).toEqual({
      pending: [],
      recent: [],
    });
    expect(await owner.query(api.waitlist.listInvites, {})).toEqual([]);
    expect(await owner.query(api.waitlist.pendingCount, {})).toBe(0);
    for (const client of [t, reader])
      await expect(client.query(api.waitlist.listRequests, {})).rejects.toThrow(
        "Sign in",
      );
  });
});

describe("reader status", () => {
  it("disabling cuts access and sessions at once; enabling restores it", async () => {
    const fixture = await secondReaderTest(modules);
    const { t, owner, reader, readerLibraryId } = fixture;
    expect(await reader.query(api.auth.currentReader, {})).toMatchObject({
      isOwner: false,
      email: "reader@example.com",
    });
    const row = await t.run((ctx) =>
      ctx.db
        .query("readers")
        .withIndex("by_authId", (q) => q.eq("authId", readerLibraryId))
        .unique(),
    );
    if (!row) throw new Error("Fixture reader missing");
    await owner.mutation(api.readers.setStatus, {
      readerId: row._id,
      status: "disabled",
    });
    expect(await reader.query(api.auth.currentReader, {})).toBeNull();
    await expect(reader.query(api.home.overview, {})).rejects.toThrow(
      "Sign in",
    );
    expect(
      await t.query(components.betterAuth.adapter.findOne, {
        model: "session",
        where: [{ field: "userId", value: readerLibraryId }],
      }),
    ).toBeNull();

    await owner.mutation(api.readers.setStatus, {
      readerId: row._id,
      status: "active",
    });
    const session = await t.mutation(components.betterAuth.adapter.create, {
      input: {
        model: "session",
        data: {
          userId: readerLibraryId,
          token: "fixture-session-token-again",
          expiresAt: Date.now() + 86400000,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
      },
    });
    const again = t.withIdentity({
      issuer: process.env.CONVEX_SITE_URL,
      subject: readerLibraryId,
      sessionId: session._id,
    });
    expect(await again.query(api.auth.currentReader, {})).toMatchObject({
      isOwner: false,
    });
    await expect(again.query(api.home.overview, {})).resolves.toBeDefined();
  });

  it("returns null for unknown users and the owner flag only for the owner", async () => {
    const fixture = await secondReaderTest(modules);
    const stranger = await addReader(fixture.t, {
      email: "stranger@example.com",
      register: false,
    });
    expect(await stranger.client.query(api.auth.currentReader, {})).toBeNull();
    expect(await fixture.t.query(api.auth.currentReader, {})).toBeNull();
    expect(await fixture.owner.query(api.auth.currentReader, {})).toEqual({
      isOwner: true,
      email: "owner@example.com",
      name: "Owner fixture",
    });
  });
});
