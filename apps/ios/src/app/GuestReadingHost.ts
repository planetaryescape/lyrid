import {
  Context,
  Effect,
  Layer,
  Redacted,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect";
import { Command, Subscription } from "effect/ui";
import { StoryId } from "../story/SwiftPrimitives";

export const GuestSelection = Schema.NullOr(Schema.Redacted(StoryId));
export type GuestSelection = typeof GuestSelection.Type;

export class GuestReadingHost extends Context.Service<
  GuestReadingHost,
  {
    readonly changes: Stream.Stream<GuestSelection>;
    readonly select: (storyId: StoryId) => Effect.Effect<void>;
  }
>()("@lyrid/ios/GuestReadingHost") {}

export const GuestReadingHostLive = Layer.effect(
  GuestReadingHost,
  Effect.gen(function* () {
    const selection = yield* SubscriptionRef.make<GuestSelection>(null);
    return GuestReadingHost.of({
      changes: SubscriptionRef.changes(selection),
      select: Effect.fn("GuestReadingHost.select")(function* (
        storyId: StoryId,
      ) {
        yield* SubscriptionRef.set(selection, Redacted.make(storyId));
      }),
    });
  }),
);

export class SelectGuestStory extends Command.Service<SelectGuestStory>()(
  "App.selectGuestStory",
  {
    args: { storyId: Schema.Redacted(StoryId) },
    success: Schema.Void,
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      GuestReadingHost,
      (host) =>
        ({ storyId }) =>
          host.select(Redacted.value(storyId)),
    ),
  );
}

export function watchGuestSelection<Msg>(
  key: string,
  map: (selection: GuestSelection) => Msg,
): Subscription.Subscription<Msg, GuestReadingHost> {
  return Subscription.make(
    key,
    Stream.unwrap(Effect.map(GuestReadingHost, (host) => host.changes)).pipe(
      Stream.map(map),
    ),
  );
}
