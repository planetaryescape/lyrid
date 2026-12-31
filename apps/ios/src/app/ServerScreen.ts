import { Native } from "@effect/ui-native";
import { AppState, Button, SafeArea } from "@effect/ui-native/kit";
import { Redacted, Schema } from "effect";
import { Command, Router, UiSchema } from "effect/ui";
import { DEFAULT_SERVER_ORIGIN } from "../discovery/ServerOrigin";
import {
  CheckServer,
  selectionResultFields,
  selectionFailureText,
} from "./ServerSelection";

const Status = UiSchema.TaggedEnum({
  Idle: {},
  Checking: {},
  Cancelled: {},
  ...selectionResultFields,
});
const Message = UiSchema.TaggedEnum({
  AddressChanged: { address: Schema.Redacted(Schema.String) },
  Hosted: {},
  Check: {},
  Cancel: {},
  Active: {},
  Leave: {},
  ...selectionResultFields,
});

export const ServerScreen = Native.component({
  name: "ServerScreen",
  model: Schema.Struct({
    address: Schema.Redacted(Schema.String),
    status: Status,
  }),
  message: Message,
}).make({
  init: () => ({
    address: Redacted.make(DEFAULT_SERVER_ORIGIN),
    status: Status.Idle(),
  }),
  update: {
    AddressChanged: ($, { address }) =>
      $.evolve({ address, status: Status.Idle() }).run(
        Command.interrupt(CheckServer),
      ),
    Hosted: ($) =>
      $.evolve({
        address: Redacted.make(DEFAULT_SERVER_ORIGIN),
        status: Status.Idle(),
      }).run(Command.interrupt(CheckServer)),
    Check: ($) =>
      $.evolve({ status: Status.Checking() }).run(
        CheckServer.make({ address: $.model.address }),
      ),
    Cancel: ($) => {
      if ($.model.status._tag !== "Checking") return $;
      return $.evolve({ status: Status.Cancelled() }).run(
        Command.interrupt(CheckServer),
      );
    },
    Leave: ($) =>
      $.run(Command.interrupt(CheckServer)).run(
        Router.Back.make().pipe(Command.asNoop),
      ),
    Ready: ($, { server }) => $.evolve({ status: Status.Ready({ server }) }),
    Failed: ($, { reason }) => $.evolve({ status: Status.Failed({ reason }) }),
    Active: ($) => $,
  },
  subscriptions: () => [
    AppState.onChange((state) =>
      state === "active" ? Message.Active() : Message.Cancel(),
    ),
  ],
  view: (h, model) =>
    SafeArea(h)
      .style({ flex: 1, backgroundColor: "#f6f3ec" })
      .children(
        h.scroll.prop("automaticallyAdjustKeyboardInsets", true).children(
          h.view.style({ padding: 28, gap: 24 }).children(
            h.text
              .prop("accessibilityRole", "header")
              .style({ color: "#252b22", fontSize: 32 })
              .children("Choose a server"),
            h.text.children(
              "Check the hosted server or enter your own. No sign-in details are needed. Nothing connects until you check.",
            ),
            h.input
              .prop("testID", "server-address")
              .prop("accessibilityLabel", "Server address")
              .prop("value", Redacted.value(model.address))
              .prop("placeholder", "https://reader.example.com")
              .prop("keyboardType", "url")
              .prop("autoCapitalize", "none")
              .prop("autoCorrect", false)
              .prop("maxLength", 2048)
              .style({
                padding: 14,
                borderWidth: 1,
                borderColor: "#5e6659",
                borderRadius: 8,
                color: "#252b22",
                fontSize: 18,
              })
              .on("input", ({ value }) =>
                Message.AddressChanged({ address: Redacted.make(value) }),
              ),
            Button(h, {
              props: { label: "Use hosted server", bezel: "plain" },
              onActivate: Message.Hosted(),
            }).prop("testID", "use-hosted-server"),
            h.text
              .prop("testID", "server-status")
              .prop("accessibilityLiveRegion", "polite")
              .children(
                Status.match(model.status, {
                  Idle: () =>
                    "Ready to check. You can keep using the app offline.",
                  Checking: () => "Checking server…",
                  Cancelled: () => "Check cancelled. You can retry when ready.",
                  Failed: ({ reason }) => selectionFailureText[reason],
                  Ready: ({ server }) =>
                    `Server ready: ${Redacted.value(server).serverOrigin}. Sign-in is not available in this development slice.`,
                }),
              ),
            Button(h, {
              props: {
                label:
                  model.status._tag === "Failed" ? "Retry" : "Check server",
                disabled: model.status._tag === "Checking",
              },
              onActivate: Message.Check(),
            }).prop("testID", "check-server"),
            Button(h, {
              props: {
                label: "Cancel check",
                disabled: model.status._tag !== "Checking",
              },
              onActivate: Message.Cancel(),
            }).prop("testID", "cancel-server-check"),
            Button(h, {
              props: { label: "Back to runtime", bezel: "plain" },
              onActivate: Message.Leave(),
            }).prop("testID", "back-from-server"),
          ),
        ),
      ),
});
