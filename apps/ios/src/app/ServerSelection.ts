import { Effect, Match, Redacted, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { DiscoveredServer } from "../discovery/MobileServerConfig";
import { ServerDiscovery } from "../discovery/ServerDiscovery";
import { parseEnteredServerOrigin } from "../discovery/ServerOrigin";

export const selectionResultFields = {
  Ready: { server: Schema.Redacted(DiscoveredServer) },
  Failed: {
    reason: Schema.Literals([
      "address",
      "unsupported",
      "transport",
      "network",
      "timeout",
      "redirect",
      "response",
      "http",
    ]),
  },
};

export const SelectionResult = UiSchema.TaggedEnum(selectionResultFields);

export class CheckServer extends Command.Service<CheckServer>()(
  "App.checkServer",
  {
    args: { address: Schema.Redacted(Schema.String) },
    success: SelectionResult,
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const discovery = yield* ServerDiscovery;
      return ({ address }) =>
        parseEnteredServerOrigin(Redacted.value(address)).pipe(
          Effect.flatMap(discovery.discover),
          Effect.match({
            onSuccess: (server) =>
              SelectionResult.Ready({ server: Redacted.make(server) }),
            onFailure: (error) =>
              SelectionResult.Failed({
                reason: Match.value(error).pipe(
                  Match.tagsExhaustive({
                    "Discovery.InvalidServerOrigin": () => "address" as const,
                    "Discovery.UnsupportedServer": () => "unsupported" as const,
                    "Discovery.TransportError": ({ reason }) =>
                      reason === "unsupported_transport" ? "transport" : reason,
                    "Discovery.RedirectRefused": () => "redirect" as const,
                    "Discovery.InvalidPayload": () => "response" as const,
                    "Discovery.HttpStatusError": () => "http" as const,
                  }),
                ),
              }),
          }),
        );
    }),
  );
}

export const selectionFailureText: Readonly<
  Record<typeof SelectionResult.cases.Failed.Type.reason, string>
> = {
  address:
    "Enter a server address, without a path, password or query. Use HTTPS, or HTTP on localhost.",
  unsupported:
    "This server does not support this app's mobile protocol. Ask its owner to update it, then retry, or choose another server.",
  transport:
    "This build cannot check servers. Install an updated Lyrid Effect build, then retry.",
  network:
    "Could not reach the server. Check your connection or address and retry.",
  timeout:
    "The server took too long to respond. Check your connection and retry.",
  redirect:
    "The server redirected the check. Enter its final server address and retry.",
  response:
    "The server returned an invalid or unsafe mobile configuration. Ask its owner to check the configuration, then retry.",
  http: "The server could not complete the check. Try again later or choose another server.",
};
