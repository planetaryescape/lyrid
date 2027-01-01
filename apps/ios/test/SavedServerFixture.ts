import { Effect, Layer } from "effect";
import {
  RetrySavedServer,
  SavedServerHostLive,
} from "../src/app/SavedServerHost";
import { SelectedServerStore } from "../src/discovery/NativeSelectedServerStore";

export const savedServerLayer = (
  read: SelectedServerStore["Service"]["read"],
) =>
  RetrySavedServer.layer.pipe(
    Layer.provideMerge(SavedServerHostLive),
    Layer.provide(
      Layer.succeed(SelectedServerStore, {
        read,
        write: () => Effect.die("Unexpected saved server write"),
        clear: Effect.die("Unexpected saved server clear"),
      }),
    ),
  );

export const emptySavedServerLayer = savedServerLayer(Effect.succeedNone);
