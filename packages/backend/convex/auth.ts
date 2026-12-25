import { passkey } from "@better-auth/passkey";
import {
  type AuthFunctions,
  createClient,
  type GenericCtx,
} from "@convex-dev/better-auth";
import { convex } from "@convex-dev/better-auth/plugins";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { type BetterAuthOptions, betterAuth } from "better-auth/minimal";
import { twoFactor } from "better-auth/plugins";
import { v } from "convex/values";
import { components, internal } from "./_generated/api";
import type { DataModel } from "./_generated/dataModel";
// Raw, unauthenticated query: used ONLY for `currentReader`, which tells the
// web app whether this session may enter and returns null otherwise.
import { query as publicQuery } from "./_generated/server";
import { getReaderSession } from "./access";
import authConfig from "./auth.config";
import authSchema from "./betterAuth/schema";
import { DEFAULT_USER_ID } from "./lib/constants";
import { iosHandoff } from "./lib/iosHandoff";
import { normalizeEmail, sha256Hex, siteUrl } from "./lib/tokens";
import { openLibrary } from "./signUp";

const MAX_NAME_CHARS = 100;

const authFunctions: AuthFunctions = internal.auth;
export const authComponent = createClient<DataModel, typeof authSchema>(
  components.betterAuth,
  {
    local: { schema: authSchema },
    authFunctions,
    triggers: {
      user: {
        onCreate: async (ctx, user) => {
          const owner = await ctx.db
            .query("readerAccess")
            .withIndex("by_key", (q) => q.eq("key", "owner"))
            .unique();
          if (
            owner &&
            !owner.authId &&
            owner.email === user.email.toLowerCase() &&
            owner.setupHash &&
            (owner.setupExpiresAt ?? 0) > Date.now()
          ) {
            await ctx.db.patch(owner._id, {
              authId: user._id,
              setupHash: undefined,
              setupExpiresAt: undefined,
              onboarding: { step: "security" },
            });
            return;
          }
          await openLibrary(ctx, user);
        },
        onUpdate: async (_ctx, next, previous) => {
          if (next.email !== previous.email)
            throw new Error(
              "Owner email changes require administrator recovery",
            );
        },
        // Readers delete their accounts through account.deleteMine, which
        // purges auth records directly; Better Auth's own route stays closed
        onDelete: async () => {
          throw new Error("Account deletion runs from the account page");
        },
      },
    },
  },
);
export const { onCreate, onUpdate, onDelete } = authComponent.triggersApi();

function passwordRunner(ctx: GenericCtx<DataModel>) {
  if (!("runAction" in ctx))
    throw new APIError("FORBIDDEN", {
      message: "Password checks require an action context",
    });
  return ctx;
}

export const createAuthOptions = (ctx: GenericCtx<DataModel>) =>
  ({
    appName: "Lyrid",
    baseURL: {
      allowedHosts: [
        new URL(siteUrl()).host,
        "localhost:3107",
        "localhost:3108",
      ],
      fallback: siteUrl(),
    },
    advanced: { trustedProxyHeaders: true },
    secret: process.env.BETTER_AUTH_SECRET,
    trustedOrigins: [
      siteUrl(),
      "http://localhost:3107",
      "http://localhost:3108",
    ],
    database: authComponent.adapter(ctx),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 12,
      requireEmailVerification: false,
      password: {
        hash: (password) =>
          passwordRunner(ctx).runAction(internal.actions.passwords.hash, {
            password,
          }),
        verify: (args) =>
          passwordRunner(ctx).runAction(
            internal.actions.passwords.verify,
            args,
          ),
      },
    },
    session: { expiresIn: 60 * 60 * 24 * 30, updateAge: 60 * 60 * 24 },
    rateLimit: {
      enabled: true,
      storage: "database",
      window: 60,
      max: 100,
      customRules: {
        // Every page load calls these, and each limit check is a database read
        // and write. They only answer for a valid session cookie, so the
        // limits that matter stay on sign-in and sign-up.
        "/get-session": false,
        "/convex/token": false,
        "/ios-handoff/capabilities": false,
        "/ios-handoff/issue": { window: 60, max: 20 },
        "/ios-handoff/redeem": { window: 60, max: 20 },
        "/sign-in/email": { window: 60, max: 8 },
        "/sign-up/email": { window: 60, max: 3 },
      },
    },
    hooks: {
      after: createAuthMiddleware(async (request) => {
        if (request.path !== "/passkey/generate-authenticate-options") return;
        const options = request.context.returned;
        if (
          options &&
          typeof options === "object" &&
          "challenge" in options &&
          "rpId" in options
        )
          return request.json({ ...options, userVerification: "required" });
      }),
      before: createAuthMiddleware(async (request) => {
        if (request.path === "/sign-in/email") {
          const email =
            typeof request.body?.email === "string" ? request.body.email : "";
          if (
            !("runMutation" in ctx) ||
            !(await ctx.runMutation(internal.access.allowPasswordAttempt, {
              email,
            }))
          )
            throw new APIError("TOO_MANY_REQUESTS", {
              message:
                "Too many password attempts. Wait a minute or use your passkey.",
            });
        }
        if (request.path !== "/sign-up/email") return;
        const setup = request.headers?.get("x-reader-setup");
        const email =
          typeof request.body?.email === "string"
            ? normalizeEmail(request.body.email)
            : "";
        if (!email || email.length > 254)
          throw new APIError("BAD_REQUEST", {
            code: "INVALID_EMAIL",
            message: "Enter a valid email address.",
          });
        if (!("runMutation" in ctx))
          throw new APIError("FORBIDDEN", {
            message: "Signup requires a writable context",
          });
        if (setup) {
          try {
            if (setup.length > 200) throw new Error("Invalid setup token");
            await ctx.runMutation(internal.access.reserveSetup, {
              hash: await sha256Hex(setup),
              email,
            });
          } catch {
            throw new APIError("FORBIDDEN", {
              message: "Owner setup is closed or this link has expired.",
            });
          }
        } else {
          const answer: "open" | "closed" | "busy" = await ctx.runMutation(
            internal.signUp.admit,
            {},
          );
          if (answer === "closed")
            throw new APIError("FORBIDDEN", {
              code: "SIGN_UP_CLOSED",
              message: "This reader isn't accepting new accounts.",
            });
          if (answer === "busy")
            throw new APIError("TOO_MANY_REQUESTS", {
              code: "TOO_MANY_REQUESTS",
              message: "Too many new accounts right now. Try again later.",
            });
        }
        if (typeof request.body.name === "string")
          request.body.name = request.body.name.trim().slice(0, MAX_NAME_CHARS);
        request.body.email = email;
      }),
    },
    plugins: [
      passkey({
        rpName: "Lyrid",
        origin: [siteUrl(), "http://localhost:3107", "http://localhost:3108"],
        authenticatorSelection: { userVerification: "required" },
        registration: {
          afterVerification: async ({ verification }) => {
            if (!verification.registrationInfo?.userVerified)
              throw new APIError("UNAUTHORIZED", {
                message: "Verify on your device to register this passkey.",
              });
          },
        },
        authentication: {
          afterVerification: async ({ verification }) => {
            if (!verification.authenticationInfo.userVerified)
              throw new APIError("UNAUTHORIZED", {
                message: "Verify on your device to sign in.",
              });
          },
        },
      }),
      twoFactor({ issuer: "Lyrid" }),
      iosHandoff({
        enabled: () =>
          process.env.IOS_BROWSER_PASSKEY_HANDOFF?.trim().toLowerCase() !==
          "false",
        isAdmitted: async (userId) => {
          if (!("runQuery" in ctx)) return false;
          return await ctx.runQuery(internal.access.isAdmitted, {
            authId: userId,
          });
        },
      }),
      convex({ authConfig }),
    ],
  }) satisfies BetterAuthOptions;
export const createAuth = (ctx: GenericCtx<DataModel>) =>
  betterAuth(createAuthOptions(ctx));

/** Who is signed in, when this session may use the reader; otherwise null. */
export const currentReader = publicQuery({
  args: {},
  returns: v.union(
    v.null(),
    v.object({ isOwner: v.boolean(), email: v.string(), name: v.string() }),
  ),
  handler: async (ctx) => {
    const session = await getReaderSession(ctx);
    if (!session) return null;
    const user = await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "user",
      where: [{ field: "_id", value: session.authId }],
    });
    return {
      isOwner: session.libraryId === DEFAULT_USER_ID,
      email: String(user?.email ?? ""),
      name: String(user?.name ?? ""),
    };
  },
});
