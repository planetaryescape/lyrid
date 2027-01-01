import { Effect, Match, Random, Redacted, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { ReadingLibrary } from "../library/ReadingLibrary";
import { StoryId } from "../story/SwiftPrimitives";
import { GuestTextDraft, GuestTextPreparation } from "./GuestTextPreparation";

export const AddTextEvents = UiSchema.TaggedEnum({
  Closed: {},
});

export const addTextProblemText = {
  empty: "There’s no text to add. Paste or type the article first.",
  unavailable:
    "Lyrid couldn’t save this article. Your text is still here. Try again.",
  disk_full:
    "This device is out of storage space. Your text is still here. Free up space and try again.",
  corrupt:
    "Lyrid couldn’t save this article. It may be too large for the library on this device. Your text is still here.",
  unsupported_revision:
    "A newer version of Lyrid saved these downloads. Update Lyrid to add articles. Your text is still here.",
  stale_commit:
    "Your downloads changed while saving. Your text is still here. Try again.",
};

export const AddTextProblem = Schema.Literals([
  "empty",
  "unavailable",
  "disk_full",
  "corrupt",
  "unsupported_revision",
  "stale_commit",
]);

export const saveGuestTextResultFields = {
  Saved: {},
  NotSaved: {
    storyId: Schema.Redacted(StoryId),
    problem: AddTextProblem,
  },
};

const SaveGuestTextResult = UiSchema.TaggedEnum(saveGuestTextResultFields);

const newStoryId = Effect.map(Random.Random, (random) =>
  StoryId.make(
    "xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx"
      .replaceAll("x", () =>
        Math.floor(random.nextDoubleUnsafe() * 16).toString(16),
      )
      .toUpperCase(),
  ),
);

export class SaveGuestText extends Command.Service<SaveGuestText>()(
  "Library.saveGuestText",
  {
    args: {
      storyId: Schema.NullOr(Schema.Redacted(StoryId)),
      draft: Schema.Redacted(GuestTextDraft),
    },
    success: SaveGuestTextResult,
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const library = yield* ReadingLibrary;
      const preparation = yield* GuestTextPreparation;
      return Effect.fn("SaveGuestText.save")(function* ({ storyId, draft }) {
        const id =
          storyId === null ? yield* newStoryId : Redacted.value(storyId);
        return yield* preparation.prepare(draft).pipe(
          Effect.flatMap((prepared) =>
            library.add(id, Redacted.value(prepared)),
          ),
          // The ID is new to this draft, so a stored row means an earlier try landed.
          Effect.catchTag("Library.StoryExists", () => Effect.void),
          Effect.as(SaveGuestTextResult.Saved()),
          Effect.catch((error) =>
            Effect.succeed(
              SaveGuestTextResult.NotSaved({
                storyId: Redacted.make(id),
                problem: Match.value(error).pipe(
                  Match.tagsExhaustive({
                    GuestTextPreparationError: ({ reason }) =>
                      reason === "empty" ? "empty" : "unavailable",
                    "Library.PersistenceError": ({ reason }) => reason,
                  }),
                ),
              }),
            ),
          ),
        );
      });
    }),
  );
}
