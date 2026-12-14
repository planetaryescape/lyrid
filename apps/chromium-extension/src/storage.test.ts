import { expect, test } from "bun:test";
import { Effect, Redacted } from "effect";
import fixture from "../fixtures/state-v1.json";
import { decodeState, encodeState } from "./storage";

test("the pre-Effect v1 storage contract round trips without rebinding, retry resets or token inspection", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const state = yield* decodeState(fixture);
      expect(state.config?.token).toSatisfy(Redacted.isRedacted);
      expect(JSON.stringify(state)).not.toContain(fixture.config.token);
      expect(String(state.config?.token)).not.toContain(fixture.config.token);
      const encoded: unknown = yield* encodeState(state);
      expect(encoded).toEqual(fixture);
    }),
  );
});
