import {
  APIError,
  createAuthEndpoint,
  sessionMiddleware,
} from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import type { BetterAuthPlugin } from "better-auth/types";
import { z } from "zod";
import { newToken, sha256Hex } from "./tokens";

export const IOS_HANDOFF_TTL_MS = 2 * 60 * 1000;
export const IOS_HANDOFF_PREFIX = "ios-handoff:";

const CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const VERIFIER_PATTERN = /^[A-Za-z0-9._~-]{43,128}$/;
const CODE_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;

const issueBodySchema = z.object({
  challenge: z.string().regex(CHALLENGE_PATTERN),
});

const redeemBodySchema = z.object({
  code: z.string().regex(CODE_PATTERN),
  verifier: z.string().regex(VERIFIER_PATTERN),
});

const storedHandoffSchema = z.object({
  sessionToken: z.string().min(1),
  challenge: z.string().regex(CHALLENGE_PATTERN),
});

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export async function pkceS256Challenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  return bytesToBase64Url(new Uint8Array(digest));
}

export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function iosHandoff(options: {
  isAdmitted: (userId: string) => Promise<boolean>;
  enabled?: () => boolean;
}): BetterAuthPlugin {
  const isEnabled = () => options.enabled?.() ?? true;
  return {
    id: "ios-handoff",
    endpoints: {
      iosHandoffCapabilities: createAuthEndpoint(
        "/ios-handoff/capabilities",
        { method: "GET" },
        async (ctx) => ctx.json({ browserPasskeySignIn: isEnabled() }),
      ),
      iosHandoffIssue: createAuthEndpoint(
        "/ios-handoff/issue",
        {
          method: "POST",
          body: issueBodySchema,
          use: [sessionMiddleware],
        },
        async (ctx) => {
          if (!isEnabled()) {
            throw new APIError("FORBIDDEN", {
              code: "HANDOFF_DISABLED",
              message: "Browser passkey sign-in is disabled on this server.",
            });
          }
          const { session, user } = ctx.context.session;
          if (!(await options.isAdmitted(user.id))) {
            throw new APIError("FORBIDDEN", {
              code: "READER_REFUSED",
              message: "This account can't open the reader.",
            });
          }
          const code = newToken();
          const codeHash = await sha256Hex(code);
          await ctx.context.internalAdapter.createVerificationValue({
            identifier: `${IOS_HANDOFF_PREFIX}${codeHash}`,
            value: JSON.stringify({
              sessionToken: session.token,
              challenge: ctx.body.challenge,
            }),
            expiresAt: new Date(Date.now() + IOS_HANDOFF_TTL_MS),
          });
          return ctx.json({ code });
        },
      ),
      iosHandoffRedeem: createAuthEndpoint(
        "/ios-handoff/redeem",
        {
          method: "POST",
          body: redeemBodySchema,
        },
        async (ctx) => {
          if (!isEnabled()) {
            throw new APIError("FORBIDDEN", {
              code: "HANDOFF_DISABLED",
              message: "Browser passkey sign-in is disabled on this server.",
            });
          }
          const codeHash = await sha256Hex(ctx.body.code);
          const consumed =
            await ctx.context.internalAdapter.consumeVerificationValue(
              `${IOS_HANDOFF_PREFIX}${codeHash}`,
            );
          if (!consumed) {
            throw new APIError("BAD_REQUEST", {
              code: "INVALID_HANDOFF",
              message: "Sign-in code expired or already used.",
            });
          }
          let rawPayload: unknown;
          try {
            rawPayload = JSON.parse(consumed.value);
          } catch {
            throw new APIError("BAD_REQUEST", {
              code: "INVALID_HANDOFF",
              message: "Sign-in code is invalid.",
            });
          }
          const parsed = storedHandoffSchema.safeParse(rawPayload);
          if (!parsed.success) {
            throw new APIError("BAD_REQUEST", {
              code: "INVALID_HANDOFF",
              message: "Sign-in code is invalid.",
            });
          }
          const expected = await pkceS256Challenge(ctx.body.verifier);
          if (!constantTimeEqual(expected, parsed.data.challenge)) {
            throw new APIError("BAD_REQUEST", {
              code: "INVALID_HANDOFF",
              message: "Sign-in verification failed.",
            });
          }
          const session = await ctx.context.internalAdapter.findSession(
            parsed.data.sessionToken,
          );
          if (!session || session.session.expiresAt <= new Date()) {
            throw new APIError("BAD_REQUEST", {
              code: "INVALID_HANDOFF",
              message: "Session expired.",
            });
          }
          if (!(await options.isAdmitted(session.user.id))) {
            throw new APIError("FORBIDDEN", {
              code: "READER_REFUSED",
              message: "This account can't open the reader.",
            });
          }
          await setSessionCookie(ctx, session);
          return ctx.json({ ok: true });
        },
      ),
    },
  };
}
