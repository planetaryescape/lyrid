import { Config, Effect, Layer, Logger, Match, Schema } from "effect";
import { FetchDiscoveryTransportLive } from "../../src/discovery/DiscoveryTransport";
import { parseMobileServerConfig } from "../../src/discovery/MobileServerConfig";
import {
  makeServerDiscoveryLayer,
  ServerDiscovery,
} from "../../src/discovery/ServerDiscovery";
import { parseServerOrigin } from "../../src/discovery/ServerOrigin";

const ContractInput = Schema.fromJsonString(
  Schema.Array(
    Schema.Union([
      Schema.Struct({
        mode: Schema.Literal("discover"),
        serverOrigin: Schema.NonEmptyString,
      }),
      Schema.Struct({
        mode: Schema.Literal("parse"),
        serverOrigin: Schema.NonEmptyString,
        payload: Schema.Unknown,
      }),
    ]),
  ),
);

const runCheck = Effect.fnUntraced(function* (
  input: (typeof ContractInput.Type)[number],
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

const main = Effect.gen(function* () {
  const inputs = yield* Config.schema(ContractInput, "IOS_CONTRACT_INPUT");
  return yield* Effect.forEach(inputs, runCheck);
});

const liveLayer = Layer.mergeAll(
  makeServerDiscoveryLayer({ maxRetries: 0 }).pipe(
    Layer.provide(FetchDiscoveryTransportLive),
  ),
  Logger.layer([]),
);

const results = await Effect.runPromise(main.pipe(Effect.provide(liveLayer)));
process.stdout.write(`${JSON.stringify(results)}\n`);
