import { Effect, Layer, Logger, Match } from "effect";
import { FetchDiscoveryTransportLive } from "../../src/discovery/DiscoveryTransport";
import { parseMobileServerConfig } from "../../src/discovery/MobileServerConfig";
import {
  makeServerDiscoveryLayer,
  ServerDiscovery,
} from "../../src/discovery/ServerDiscovery";
import { parseServerOrigin } from "../../src/discovery/ServerOrigin";

export type MobileConfigContractCheck =
  | { readonly mode: "discover"; readonly serverOrigin: string }
  | {
      readonly mode: "parse";
      readonly serverOrigin: string;
      readonly payload: unknown;
    };

const runCheck = Effect.fnUntraced(function* (
  input: MobileConfigContractCheck,
) {
  const serverOrigin = yield* parseServerOrigin(input.serverOrigin);
  const discovery = yield* ServerDiscovery;
  const effect =
    input.mode === "parse"
      ? parseMobileServerConfig(serverOrigin, input.payload)
      : discovery.discover(serverOrigin);
  return yield* effect.pipe(
    Effect.match({
      onSuccess: (value) => ({ ok: true as const, value }),
      onFailure: (error) => ({
        ok: false as const,
        error: Match.value(error).pipe(
          Match.tagsExhaustive({
            "Discovery.HttpStatusError": ({ _tag, status }) => ({
              _tag,
              status,
            }),
            "Discovery.RedirectRefused": ({ _tag, status }) => ({
              _tag,
              status,
            }),
            "Discovery.UnsupportedServer": ({ _tag, reason, status }) => ({
              _tag,
              reason,
              status,
            }),
            "Discovery.InvalidPayload": ({ _tag, reason }) => ({
              _tag,
              reason,
            }),
            "Discovery.TransportError": ({ _tag, reason }) => ({
              _tag,
              reason,
            }),
          }),
        ),
      }),
    }),
  );
});

const liveLayer = Layer.mergeAll(
  makeServerDiscoveryLayer({ maxRetries: 0 }).pipe(
    Layer.provide(FetchDiscoveryTransportLive),
  ),
  Logger.layer([]),
);

export function runMobileConfigContractChecks(
  inputs: ReadonlyArray<MobileConfigContractCheck>,
) {
  return Effect.runPromise(
    Effect.forEach(inputs, runCheck).pipe(Effect.provide(liveLayer)),
  );
}
