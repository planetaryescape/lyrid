import { Context, type Effect, type Redacted, Schema } from "effect";

export class PermissionUnavailable extends Schema.TaggedError<PermissionUnavailable>()(
  "Capture.PermissionUnavailable",
  {},
) {}
export class IdentityUnavailable extends Schema.TaggedError<IdentityUnavailable>()(
  "Capture.IdentityUnavailable",
  {},
) {}

export class ReaderPermission extends Context.Service<
  ReaderPermission,
  {
    readonly contains: (
      origin: string,
    ) => Effect.Effect<boolean, PermissionUnavailable>;
  }
>()("@marginalia/capture/ReaderPermission") {}

export class CaptureIdentity extends Context.Service<
  CaptureIdentity,
  {
    readonly next: () => Effect.Effect<string, IdentityUnavailable>;
    readonly binding: (
      origin: string,
      token: Redacted.Redacted<string>,
    ) => Effect.Effect<string, IdentityUnavailable>;
  }
>()("@marginalia/capture/Identity") {}
