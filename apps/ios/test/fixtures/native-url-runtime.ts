import "../../src/app/NativeBootstrap";
import { Effect } from "effect";
import { parseEnteredServerOrigin } from "../../src/discovery/ServerOrigin";

export const origin = (input: string) =>
  Effect.runSync(
    parseEnteredServerOrigin(input).pipe(
      Effect.match({ onSuccess: (value) => value, onFailure: () => null }),
    ),
  );
