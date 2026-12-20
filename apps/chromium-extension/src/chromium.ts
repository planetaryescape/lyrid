import { Effect, Layer, Redacted } from "effect";
import {
  CaptureIdentity,
  IdentityUnavailable,
  PermissionUnavailable,
  ReaderPermission,
} from "./authority";
import { readerPermission } from "./reader-permission";
import {
  CaptureStorage,
  decodeState,
  encodeState,
  StorageUnavailable,
} from "./storage";

export const storageLayer = Layer.effect(
  CaptureStorage,
  Effect.gen(function* () {
    yield* Effect.tryPromise({
      try: () =>
        chrome.storage.local.setAccessLevel({
          accessLevel: "TRUSTED_CONTEXTS",
        }),
      catch: () => new StorageUnavailable({ operation: "read" }),
    });
    return CaptureStorage.of({
      read: Effect.fn("ChromiumStorage.read")(function* () {
        const raw = yield* Effect.tryPromise({
          try: async () => (await chrome.storage.local.get("outbox")).outbox,
          catch: () => new StorageUnavailable({ operation: "read" }),
        });
        return yield* decodeState(raw);
      }),
      write: Effect.fn("ChromiumStorage.write")(function* (state) {
        const encoded = yield* encodeState(state);
        yield* Effect.tryPromise({
          try: () => chrome.storage.local.set({ outbox: encoded }),
          catch: () => new StorageUnavailable({ operation: "write" }),
        });
      }),
    });
  }),
);

export const permissionLayer = Layer.succeed(
  ReaderPermission,
  ReaderPermission.of({
    contains: (origin) =>
      Effect.tryPromise({
        try: () =>
          chrome.permissions.contains({ origins: [readerPermission(origin)] }),
        catch: () => new PermissionUnavailable(),
      }),
  }),
);

export const identityLayer = Layer.succeed(
  CaptureIdentity,
  CaptureIdentity.of({
    next: () =>
      Effect.try({
        try: () => crypto.randomUUID(),
        catch: () => new IdentityUnavailable(),
      }),
    binding: (origin, token) =>
      Effect.tryPromise({
        try: async () => {
          const digest = await crypto.subtle.digest(
            "SHA-256",
            new TextEncoder().encode(`${origin}\n${Redacted.value(token)}`),
          );
          return Array.from(new Uint8Array(digest), (byte) =>
            byte.toString(16).padStart(2, "0"),
          ).join("");
        },
        catch: () => new IdentityUnavailable(),
      }),
  }),
);
