import { Context, Effect, SubscriptionRef } from "effect";
import { currentTheme } from "../../ui/theme";
import {
  DEFAULT_READING_APPEARANCE,
  type ReadingAppearance,
} from "./ReadingAppearance";

/** The reader's appearance, kept for as long as the app runs. */
export const ReadingAppearanceSession = Context.Reference<
  SubscriptionRef.SubscriptionRef<ReadingAppearance>
>("@lyrid/ios/ReadingAppearanceSession", {
  defaultValue: () =>
    Effect.runSync(
      SubscriptionRef.make({
        ...DEFAULT_READING_APPEARANCE,
        theme: currentTheme(),
      }),
    ),
});
