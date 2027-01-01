import { Effect, Match, Option, Schema } from "effect";
import type { PersistedServerOrigin } from "../discovery/PersistedServerOrigin";
import { DEFAULT_SERVER_ORIGIN } from "../discovery/ServerOrigin";
import { decodeLibrarySnapshot } from "../story/StoryCodec";
import { NonNegativeInt } from "../story/SwiftPrimitives";
import { remoteReaderId } from "./AccountKey";
import { type LibraryStoreSnapshot, StoreRevision } from "./LibraryPersistence";
import { hasPendingSync, holdsUnsentWords } from "./UnsentChanges";

export const ServerUnsentSummary = Schema.Struct({
  revision: StoreRevision,
  storyCount: NonNegativeInt,
});
export interface ServerUnsentSummary extends Schema.Schema.Type<
  typeof ServerUnsentSummary
> {}

export class ServerUnsentSummaryUnknown extends Schema.TaggedError<
  ServerUnsentSummaryUnknown,
  { readonly brand: unique symbol }
>()("Library.ServerUnsentSummaryUnknown", {
  reason: Schema.Literals([
    "invalid_snapshot",
    "unsupported_snapshot",
    "unresolved_ownership",
  ]),
}) {}

export const summarizeServerUnsent = Effect.fnUntraced(function* (
  snapshot: LibraryStoreSnapshot,
  affectedOrigin: PersistedServerOrigin,
): Effect.fn.Return<ServerUnsentSummary, ServerUnsentSummaryUnknown> {
  const revision = yield* Schema.decodeEffect(StoreRevision)(
    snapshot.revision,
  ).pipe(
    Effect.mapError(
      () => new ServerUnsentSummaryUnknown({ reason: "invalid_snapshot" }),
    ),
  );
  const stories = yield* decodeLibrarySnapshot(snapshot).pipe(
    Effect.mapError((error) =>
      Match.value(error).pipe(
        Match.tagsExhaustive({
          StoryCodecError: () =>
            new ServerUnsentSummaryUnknown({ reason: "invalid_snapshot" }),
          UnsupportedLibraryRevision: () =>
            new ServerUnsentSummaryUnknown({ reason: "unsupported_snapshot" }),
        }),
      ),
    ),
  );
  if (snapshot._tag === "legacyJson") {
    const legacyIds = new Set<string>();
    for (const story of stories) {
      const id = story.id.toLowerCase();
      if (legacyIds.has(id)) {
        return yield* new ServerUnsentSummaryUnknown({
          reason: "invalid_snapshot",
        });
      }
      legacyIds.add(id);
    }
  }
  let storyCount = 0;
  for (const story of stories) {
    if (
      story.accountID === "" ||
      (story.accountID === undefined &&
        (story.remoteID !== undefined || story.sync !== undefined))
    ) {
      return yield* new ServerUnsentSummaryUnknown({
        reason: "unresolved_ownership",
      });
    }
    if (story.accountID === undefined) continue;
    if (!hasPendingSync(story) && !holdsUnsentWords(story)) continue;
    if (Option.isNone(remoteReaderId(DEFAULT_SERVER_ORIGIN, story.accountID))) {
      return yield* new ServerUnsentSummaryUnknown({
        reason: "unresolved_ownership",
      });
    }
    if (affectedOrigin === DEFAULT_SERVER_ORIGIN) {
      storyCount += 1;
    }
  }
  return { revision, storyCount };
});
