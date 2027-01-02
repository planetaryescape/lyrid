import { Effect, Layer, Stream } from "effect";
import { Locator } from "effect/ui/testing";
import { AccountApi } from "../src/account/AccountApi";
import { Downloads } from "../src/downloads/Downloads";
import { DocumentUpload, UploadStage } from "../src/library/DocumentUpload";

const labelled = (label: string) =>
  Locator.make(`button "${label}"`, (root) =>
    Locator.elements(root).filter(
      (node) => node.props?.accessibilityLabel === label,
    ),
  );

export const openServer = labelled("Connect your account");
export const accountMenu = Locator.make("account menu", (root) =>
  Locator.elements(root).filter((node) => node.props?.testID === "bar-leading"),
);
export const desk = Locator.text("How much time do you have?");

const unusedDownloadsLayer = Layer.succeed(Downloads, {
  shelf: Effect.die("Unexpected download list"),
  listing: Effect.die("Unexpected download listing"),
  status: Effect.die("Unexpected download status"),
  owner: Effect.die("Unexpected download owner"),
  forget: () => Effect.die("Unexpected download cleanup"),
  markDeleted: () => Effect.die("Unexpected deleted account"),
  unlock: Effect.die("Unexpected unlock"),
  read: () => Effect.die("Unexpected download read"),
  keep: () => Effect.die("Unexpected download"),
  remove: () => Effect.die("Unexpected download removal"),
  clear: Effect.die("Unexpected download clear"),
  turn: () => Effect.die("Unexpected download preference"),
  sync: () => Effect.die("Unexpected download sync"),
  drafts: () => Effect.die("Unexpected draft read"),
  keepDraft: () => Effect.die("Unexpected draft write"),
});

const idleUpload = Layer.succeed(DocumentUpload, {
  changes: Stream.make(UploadStage.Idle()),
  choose: Effect.die("Unexpected import"),
  cancel: Effect.void,
});

const noServerApi = Layer.succeed(AccountApi, {
  account: Effect.succeed(null),
  start: Effect.succeed("no_server" as const),
  signOut: Effect.die("Unexpected sign out"),
  origin: Effect.die("Unexpected origin request"),
  query: () => Effect.die("Unexpected query"),
  mutation: () => Effect.die("Unexpected mutation"),
  action: () => Effect.die("Unexpected action"),
});

export const noServerAccountLayer = Layer.mergeAll(
  noServerApi,
  idleUpload,
  unusedDownloadsLayer,
);
