import { Effect, Layer } from "effect";
import { Locator } from "effect/ui/testing";
import { AccountApi } from "../src/account/AccountApi";

const button = (label: string) =>
  Locator.make(`button "${label}"`, (root) =>
    Locator.elements(root).filter((node) => node.props?.label === label),
  );

export const openServer = button("Connect your account");
export const openDownloads = button("On this device");
export const desk = Locator.text("Your desk");

export const noServerAccountLayer = Layer.succeed(AccountApi, {
  start: Effect.succeed("no_server" as const),
  signOut: Effect.die("Unexpected sign out"),
  origin: Effect.die("Unexpected origin request"),
  query: () => Effect.die("Unexpected query"),
  mutation: () => Effect.die("Unexpected mutation"),
  action: () => Effect.die("Unexpected action"),
});
