import { ConvexError, v } from "convex/values";
import { z } from "zod";
import { internal } from "./_generated/api";
import type { ActionCtx, MutationCtx, QueryCtx } from "./_generated/server";
import {
  action,
  internalMutation,
  internalQuery,
  mutation,
  query,
} from "./functions";
import { DEFAULT_USER_ID } from "./lib/constants";
import { importLibraryActive } from "./lib/importJobs";
import { decryptProviderKey, encryptProviderKey } from "./lib/providerKeys";
import {
  INSTAPAPER_PAGE_SIZE,
  READING_LIST_LIMIT,
  type ReadingListEntry,
} from "./lib/readingList";
import { newToken, sha256Hex, siteUrl } from "./lib/tokens";

const origin = "https://www.instapaper.com";
const callback = () => `${siteUrl()}/api/instapaper/callback`;
const allowed = (userId: string) =>
  userId === DEFAULT_USER_ID || process.env.INSTAPAPER_APPROVED === "true";
function oauthConfig(userId: string) {
  const clientId = process.env.INSTAPAPER_CLIENT_ID;
  const secret = process.env.INSTAPAPER_CLIENT_SECRET;
  if (
    !allowed(userId) ||
    !process.env.PROVIDER_KEYS_ENCRYPTION_KEY ||
    !clientId ||
    !secret
  )
    return null;
  return { clientId, secret };
}

const unavailable =
  "Instapaper isn’t available here. You can import an export file.";
const link = (ctx: Pick<QueryCtx, "db">, userId: string) =>
  ctx.db
    .query("instapaperLinks")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .unique();

export const status = query({
  args: {},
  returns: v.object({
    personal: v.boolean(),
    oauth: v.boolean(),
    connected: v.boolean(),
    enabled: v.boolean(),
  }),
  handler: async (ctx) => {
    const saved = (await link(ctx, ctx.readerId))?.token;
    const personal =
      ctx.readerId === DEFAULT_USER_ID &&
      Boolean(process.env.PROVIDER_KEYS_ENCRYPTION_KEY);
    const oauth = Boolean(oauthConfig(ctx.readerId));
    return {
      personal,
      oauth,
      connected: Boolean(saved),
      enabled: saved?.personal ? personal : oauth,
    };
  },
});

export const disconnect = mutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const row = await link(ctx, ctx.readerId);
    if (row) await ctx.db.delete(row._id);
    return null;
  },
});

async function checkLibrary(ctx: MutationCtx, userId: string) {
  if (!allowed(userId) || !(await importLibraryActive(ctx, userId)))
    throw new ConvexError(unavailable);
}

export const begin = internalMutation({
  args: { userId: v.string(), stateHash: v.string() },
  returns: v.null(),
  handler: async (ctx, { userId, stateHash }) => {
    await checkLibrary(ctx, userId);
    const row = await link(ctx, userId);
    const attempt = { stateHash, startedAt: Date.now(), used: false };
    if (row) await ctx.db.patch(row._id, { attempt });
    else await ctx.db.insert("instapaperLinks", { userId, attempt });
    return null;
  },
});

export const start = action({
  args: {},
  returns: v.string(),
  handler: async (ctx): Promise<string> => {
    const config = oauthConfig(ctx.readerId);
    if (!config) throw new ConvexError(unavailable);
    const state = newToken();
    await ctx.runMutation(internal.instapaper.begin, {
      userId: ctx.readerId,
      stateHash: await sha256Hex(state),
    });
    const url = new URL("/oauth2/authorize", origin);
    url.search = new URLSearchParams({
      state,
      client_id: config.clientId,
      redirect_uri: callback(),
      response_type: "code",
    }).toString();
    return url.href;
  },
});

export const claim = internalMutation({
  args: { userId: v.string(), stateHash: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { userId, stateHash }) => {
    await checkLibrary(ctx, userId);
    const row = await link(ctx, userId);
    if (
      !row?.attempt ||
      row.attempt.used ||
      row.attempt.stateHash !== stateHash ||
      row.attempt.startedAt < Date.now() - 10 * 60_000
    )
      return false;
    await ctx.db.patch(row._id, { attempt: { ...row.attempt, used: true } });
    return true;
  },
});

export const save = internalMutation({
  args: {
    userId: v.string(),
    stateHash: v.optional(v.string()),
    iv: v.string(),
    ciphertext: v.string(),
  },
  returns: v.boolean(),
  handler: async (ctx, { userId, stateHash, iv, ciphertext }) => {
    await checkLibrary(ctx, userId);
    const row = await link(ctx, userId);
    if (stateHash !== undefined) {
      if (
        !row?.attempt?.used ||
        row.attempt.stateHash !== stateHash ||
        !oauthConfig(userId)
      )
        return false;
    } else if (userId !== DEFAULT_USER_ID) return false;
    const token = { iv, ciphertext, personal: stateHash === undefined };
    if (row) await ctx.db.patch(row._id, { token, attempt: undefined });
    else await ctx.db.insert("instapaperLinks", { userId, token });
    return true;
  },
});

type Outcome = "connected" | "denied" | "expired" | "failed" | "unavailable";

export const complete = action({
  args: {
    state: v.string(),
    code: v.optional(v.string()),
    denied: v.boolean(),
  },
  returns: v.union(
    v.literal("connected"),
    v.literal("denied"),
    v.literal("expired"),
    v.literal("failed"),
    v.literal("unavailable"),
  ),
  handler: async (ctx, { state, code, denied }): Promise<Outcome> => {
    const userId = ctx.readerId;
    const config = oauthConfig(userId);
    if (!config) return "unavailable";
    if (state.length !== 43) return "expired";
    const stateHash = await sha256Hex(state);
    if (
      !(await ctx.runMutation(internal.instapaper.claim, { userId, stateHash }))
    )
      return "expired";
    if (denied) return "denied";
    if (!code || code.length > 4096) return "failed";
    try {
      const response = await fetch(new URL("/oauth2/token", origin), {
        method: "POST",
        redirect: "error",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: config.clientId,
          client_secret: config.secret,
          redirect_uri: callback(),
          code,
        }).toString(),
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) return "failed";
      const { access_token } = z
        .object({ access_token: z.string().min(1).max(4096) })
        .parse(await response.json());
      const sealed = await encryptProviderKey(
        access_token,
        userId,
        "instapaper",
      );
      return (await ctx.runMutation(internal.instapaper.save, {
        userId,
        stateHash,
        ...sealed,
      }))
        ? "connected"
        : "expired";
    } catch {
      return "failed";
    }
  },
});

const bookmarks = z.object({
  total: z.number().int().nonnegative(),
  bookmarks: z
    .array(
      z.object({
        url: z.string().nullish(),
        title: z.string().nullish(),
        author: z.string().nullish(),
        time: z.number().nullish(),
        archived: z.boolean().optional(),
        tags: z.array(z.object({ name: z.string() })).optional(),
      }),
    )
    .max(INSTAPAPER_PAGE_SIZE),
});

type List = "home" | "archive" | "liked" | number;

async function fetchList(
  token: string,
  section: List,
  offset: number,
  limit: number,
) {
  const url = new URL("/api/2/bookmarks", origin);
  const folder =
    section !== "home" && section !== "archive" && section !== "liked";
  url.search = new URLSearchParams({
    section: folder ? "folder" : section,
    offset: String(offset),
    limit: String(limit),
  }).toString();
  if (folder) {
    if (!Number.isSafeInteger(section) || section <= 0)
      throw new ConvexError("Choose an Instapaper folder.");
    url.searchParams.set("folder_id", String(section));
  }
  return readInstapaper(token, url, bookmarks);
}

async function readInstapaper<T>(
  token: string,
  url: URL,
  schema: z.ZodType<T>,
): Promise<T> {
  try {
    const response = await fetch(url, {
      redirect: "error",
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(20_000),
    });
    if (response.status === 403)
      throw new ConvexError(
        "Instapaper hasn’t granted access to this list. Import a CSV instead.",
      );
    if (response.status === 401)
      throw new ConvexError(
        "Instapaper didn’t allow access. Reconnect and try again.",
      );
    if (response.status === 429)
      throw new ConvexError("Instapaper is busy. Try again in a few minutes.");
    if (!response.ok) throw new Error();
    return schema.parse(await response.json());
  } catch (error) {
    if (error instanceof ConvexError) throw error;
    throw new ConvexError(
      "Couldn’t read Instapaper. Try again or import a file.",
    );
  }
}

export const connectPersonal = action({
  args: { token: v.string() },
  returns: v.null(),
  handler: async (ctx, { token }): Promise<null> => {
    const userId = ctx.readerId;
    if (userId !== DEFAULT_USER_ID || !process.env.PROVIDER_KEYS_ENCRYPTION_KEY)
      throw new ConvexError(unavailable);
    const key = token.trim();
    if (!key || key.length > 4096 || /\s/u.test(key))
      throw new ConvexError("Paste your Instapaper access token.");
    await fetchList(key, "home", 0, 1);
    await ctx.runMutation(internal.instapaper.save, {
      userId,
      ...(await encryptProviderKey(key, userId, "instapaper")),
    });
    return null;
  },
});

export const credential = internalQuery({
  args: { userId: v.string() },
  returns: v.union(
    v.null(),
    v.object({ iv: v.string(), ciphertext: v.string() }),
  ),
  handler: async (ctx, { userId }) => {
    const token = (await link(ctx, userId))?.token;
    if (
      !token ||
      !(token.personal ? userId === DEFAULT_USER_ID : oauthConfig(userId))
    )
      return null;
    return { iv: token.iv, ciphertext: token.ciphertext };
  },
});

async function access(
  ctx: Pick<ActionCtx, "runQuery">,
  userId: string,
): Promise<string> {
  const row = await ctx.runQuery(internal.instapaper.credential, { userId });
  if (!row) throw new ConvexError("Connect Instapaper first.");
  return decryptProviderKey({ userId, provider: "instapaper", ...row });
}

const folderList = z.object({
  folders: z.array(
    z.object({ id: z.number().int().positive(), title: z.string() }),
  ),
});

export const folders = action({
  args: {},
  returns: v.array(v.object({ id: v.number(), title: v.string() })),
  handler: async (ctx): Promise<{ id: number; title: string }[]> => {
    const token = await access(ctx, ctx.readerId);
    const data = await readInstapaper(
      token,
      new URL("/api/2/folders", origin),
      folderList,
    );
    return data.folders;
  },
});

export const page = action({
  args: {
    offset: v.number(),
    section: v.union(
      v.literal("home"),
      v.literal("archive"),
      v.literal("liked"),
      v.number(),
    ),
  },
  returns: v.object({
    total: v.number(),
    entries: v.array(
      v.object({
        url: v.string(),
        title: v.optional(v.string()),
        author: v.optional(v.string()),
        tags: v.optional(v.array(v.string())),
        archived: v.optional(v.boolean()),
        savedAt: v.optional(v.number()),
      }),
    ),
  }),
  handler: async (
    ctx,
    { offset, section },
  ): Promise<{ total: number; entries: ReadingListEntry[] }> => {
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset > READING_LIST_LIMIT
    )
      throw new ConvexError("Choose a smaller list.");
    const token = await access(ctx, ctx.readerId);
    const result = await fetchList(
      token,
      section,
      offset,
      INSTAPAPER_PAGE_SIZE,
    );
    return {
      total: result.total,
      entries: result.bookmarks.map((item) => ({
        url: item.url ?? "",
        title: item.title ?? undefined,
        author: item.author ?? undefined,
        tags: item.tags?.map((tag) => tag.name),
        archived: section === "archive" || item.archived,
        savedAt: item.time ? item.time * 1000 : undefined,
      })),
    };
  },
});
