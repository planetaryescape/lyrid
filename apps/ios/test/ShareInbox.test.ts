import type { Native } from "@effect/ui-native";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { AccountScope, sessionHandleFor } from "../src/auth/AuthModels";
import { parseMobileServerConfig } from "../src/discovery/MobileServerConfig";
import { parseServerOrigin } from "../src/discovery/ServerOrigin";
import {
  clearShareAccount,
  drainShareInbox,
  setShareAccount,
} from "../src/intake/ShareInbox";

const server = Effect.runSync(
  Effect.gen(function* () {
    const origin = yield* parseServerOrigin("https://reader.example.test");
    return yield* parseMobileServerConfig(origin, {
      version: 1,
      authBaseUrl: `${origin}/api/auth`,
      convexUrl: "https://convex.example.test.cloud",
      convexSiteUrl: "https://convex.example.test.site",
      capabilities: {
        password: true,
        passkey: true,
        twoFactor: true,
        browserPasskeySignIn: true,
        convexJwt: true,
        mobileProtocolVersions: [1],
      },
    });
  }),
);

const scope = Schema.decodeSync(AccountScope)({
  serverOrigin: server.serverOrigin,
  sessionHandle: sessionHandleFor(server),
  authUserId: "user-1",
  readerId: "reader-1",
  sessionId: "session-1",
  isOwner: false,
  epoch: 1,
});

function makeBridge(options?: { readonly fail?: boolean }) {
  const calls: Array<{ name: string; args: ReadonlyArray<unknown> }> = [];
  const device: Native.Device = {
    os: "ios",
    on: () => () => {},
    blur: () => {},
    color: (value) => value,
    module: (name) => {
      if (name !== "LyridShareInbox") return undefined;
      return {
        getAccount: async () => ({ version: 1, kind: "none" }),
        setAccount: async (snapshot: unknown) => {
          calls.push({ name: "setAccount", args: [snapshot] });
          if (options?.fail) throw new Error("unavailable");
          return { version: 1, kind: "ok" };
        },
        clearAccount: async (
          serverOrigin: string,
          authUserId: string,
          readerId: string,
        ) => {
          calls.push({
            name: "clearAccount",
            args: [serverOrigin, authUserId, readerId],
          });
          return { version: 1, kind: "ok" };
        },
        drain: async () => {
          calls.push({ name: "drain", args: [] });
          return {
            version: 1,
            reports: [
              {
                itemId: "item-1",
                kind: "link",
                outcome: "saved",
                articleId: "article-1",
              },
            ],
            pending: 0,
          };
        },
      };
    },
  };
  return { device, calls };
}

describe("ShareInbox", () => {
  it.effect("mirrors the active account snapshot and clears it", () =>
    Effect.gen(function* () {
      const { device, calls } = makeBridge();
      yield* setShareAccount(device, server, scope);
      yield* clearShareAccount(device, {
        serverOrigin: server.serverOrigin,
        authUserId: "user-1",
        readerId: "reader-1",
      });
      expect(calls).toEqual([
        {
          name: "setAccount",
          args: [
            {
              version: 1,
              serverOrigin: server.serverOrigin,
              authBaseUrl: server.authBaseUrl,
              convexUrl: server.convexUrl,
              convexSiteUrl: server.convexSiteUrl,
              sessionHandle: scope.sessionHandle,
              authUserId: "user-1",
              readerId: "reader-1",
              sessionId: "session-1",
              isOwner: false,
              isDefaultServer: false,
              capabilities: server.capabilities,
            },
          ],
        },
        {
          name: "clearAccount",
          args: [server.serverOrigin, "user-1", "reader-1"],
        },
      ]);
    }),
  );

  it.effect("ignores bridge failures and decodes drain reports", () =>
    Effect.gen(function* () {
      const failing = makeBridge({ fail: true });
      yield* setShareAccount(failing.device, server, scope);
      const reports = yield* drainShareInbox(failing.device);
      expect(reports).toEqual([
        {
          itemId: "item-1",
          kind: "link",
          outcome: "saved",
          articleId: "article-1",
        },
      ]);
    }),
  );
});
