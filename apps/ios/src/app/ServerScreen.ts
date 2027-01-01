import { Native } from "@effect/ui-native";
import { AppState, Button, SafeArea } from "@effect/ui-native/kit";
import { Redacted, Schema } from "effect";
import { Command, Router, UiSchema } from "effect/ui";
import { DiscoveredServer } from "../discovery/MobileServerConfig";
import { DEFAULT_SERVER_ORIGIN } from "../discovery/ServerOrigin";
import { ActiveAccountSummary, watchActiveAccount } from "./AccountSessionHost";
import { AppRoute } from "./Routes";
import { SavedServerState, watchSavedServer } from "./SavedServerHost";
import { SavedServerNotice } from "./SavedServerNotice";
import {
  CheckServer,
  SelectServer,
  selectionFailureText,
  selectionResultFields,
  ServerActivationFailureReason,
  serverActivationFailureText,
  serverActivationResultFields,
} from "./ServerSelection";

const Status = UiSchema.TaggedEnum({
  Idle: {},
  Checking: {},
  Cancelled: {},
  ...selectionResultFields,
  Activating: { server: Schema.Redacted(DiscoveredServer) },
  ActivationFailed: {
    server: Schema.Redacted(DiscoveredServer),
    reason: ServerActivationFailureReason,
  },
});

const Message = UiSchema.TaggedEnum({
  SavedServerObserved: { state: SavedServerState },
  ActiveAccountObserved: { account: Schema.NullOr(ActiveAccountSummary) },
  AddressChanged: { address: Schema.Redacted(Schema.String) },
  Hosted: {},
  Check: {},
  ContinueToSignIn: {},
  OpenCurrentSignIn: {},
  Cancel: {},
  Active: {},
  Leave: {},
  ...selectionResultFields,
  ...serverActivationResultFields,
});

export const ServerScreen = Native.component({
  name: "ServerScreen",
  props: Schema.Struct({ canGoBack: Schema.optionalKey(Schema.Boolean) }),
  model: Schema.Struct({
    address: Schema.Redacted(Schema.String),
    draftChanged: Schema.Boolean,
    savedServer: SavedServerState,
    status: Status,
    activeAccount: Schema.NullOr(ActiveAccountSummary),
  }),
  message: Message,
}).make({
  init: () => ({
    address: Redacted.make(""),
    draftChanged: false,
    savedServer: SavedServerState.Loading(),
    status: Status.Idle(),
    activeAccount: null,
  }),
  update: {
    SavedServerObserved: ($, { state }) => {
      if ($.model.draftChanged) return $.evolve({ savedServer: state });
      const address = SavedServerState.match(state, {
        Saved: ({ origin }) => origin,
        Missing: () => Redacted.make(DEFAULT_SERVER_ORIGIN),
        Loading: () => $.model.address,
        ReadFailed: () => $.model.address,
      });
      return $.evolve({ savedServer: state, address });
    },
    ActiveAccountObserved: ($, { account }) =>
      $.evolve({ activeAccount: account }),
    AddressChanged: ($, { address }) =>
      $.evolve({ address, draftChanged: true, status: Status.Idle() })
        .run(Command.interrupt(CheckServer))
        .run(Command.interrupt(SelectServer)),
    Hosted: ($) =>
      $.evolve({
        address: Redacted.make(DEFAULT_SERVER_ORIGIN),
        draftChanged: true,
        status: Status.Idle(),
      })
        .run(Command.interrupt(CheckServer))
        .run(Command.interrupt(SelectServer)),
    Check: ($) =>
      $.evolve({ status: Status.Checking(), draftChanged: true })
        .run(Command.interrupt(SelectServer))
        .run(CheckServer.make({ address: $.model.address })),
    ContinueToSignIn: ($) =>
      Status.match($.model.status, {
        Ready: ({ server }) =>
          $.evolve({ status: Status.Activating({ server }) }).run(
            SelectServer.make({ server }),
          ),
        ActivationFailed: ({ server }) =>
          $.evolve({ status: Status.Activating({ server }) }).run(
            SelectServer.make({ server }),
          ),
        Idle: () => $,
        Checking: () => $,
        Cancelled: () => $,
        Failed: () => $,
        Activating: () => $,
      }),
    OpenCurrentSignIn: ($) => {
      if (
        $.model.activeAccount === null ||
        $.model.status._tag === "Checking" ||
        $.model.status._tag === "Activating"
      ) {
        return $;
      }
      return $.run(
        Router.push(AppRoute, AppRoute.SignIn()).pipe(Command.asNoop),
      );
    },
    Cancel: ($) =>
      Status.match($.model.status, {
        Checking: () =>
          $.evolve({ status: Status.Cancelled() }).run(
            Command.interrupt(CheckServer),
          ),
        Activating: ({ server }) =>
          $.evolve({ status: Status.Ready({ server }) }).run(
            Command.interrupt(SelectServer),
          ),
        Idle: () => $,
        Cancelled: () => $,
        Ready: () => $,
        Failed: () => $,
        ActivationFailed: () => $,
      }),
    Leave: ($) =>
      Status.match($.model.status, {
        Checking: () => $.evolve({ status: Status.Cancelled() }),
        Activating: ({ server }) =>
          $.evolve({ status: Status.Ready({ server }) }),
        Idle: () => $,
        Cancelled: () => $,
        Ready: () => $,
        Failed: () => $,
        ActivationFailed: () => $,
      })
        .run(Command.interrupt(CheckServer))
        .run(Command.interrupt(SelectServer))
        .run(
          ($.props.canGoBack === false
            ? Router.replace(AppRoute, AppRoute.Runtime())
            : Router.Back.make()
          ).pipe(Command.asNoop),
        ),
    Ready: ($, { server }) =>
      $.model.status._tag === "Checking"
        ? $.evolve({ status: Status.Ready({ server }) })
        : $,
    Failed: ($, { reason }) =>
      $.model.status._tag === "Checking"
        ? $.evolve({ status: Status.Failed({ reason }) })
        : $,
    Activated: ($, { account }) => {
      if ($.model.status._tag !== "Activating") return $;
      return $.evolve({
        status: Status.Ready({ server: $.model.status.server }),
        activeAccount: account,
      }).run(Router.replace(AppRoute, AppRoute.SignIn()).pipe(Command.asNoop));
    },
    ActivationFailed: ($, { reason }) => {
      if ($.model.status._tag !== "Activating") return $;
      return $.evolve({
        status: Status.ActivationFailed({
          server: $.model.status.server,
          reason,
        }),
      });
    },
    Active: ($) => $,
  },
  subscriptions: () => [
    watchSavedServer("server-saved-origin", (state) =>
      Message.SavedServerObserved({ state }),
    ),
    watchActiveAccount("server-active-account", (account) =>
      Message.ActiveAccountObserved({ account }),
    ),
    AppState.onChange((state) =>
      state === "active" ? Message.Active() : Message.Cancel(),
    ),
  ],
  view: (h, model) => {
    const isBusy =
      model.status._tag === "Checking" || model.status._tag === "Activating";
    const isAlert =
      model.status._tag === "Failed" ||
      model.status._tag === "ActivationFailed";
    const canContinueToSignIn =
      model.status._tag === "Ready" ||
      model.status._tag === "Activating" ||
      model.status._tag === "ActivationFailed";

    return SafeArea(h)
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
            SavedServerNotice(h, {
              key: "saved-server",
              props: { state: model.savedServer },
            }),
            h.input
              .prop("testID", "server-address")
              .prop("accessibilityLabel", "Server address")
              .prop("value", Redacted.value(model.address))
              .prop("placeholder", "https://reader.example.com")
              .prop("keyboardType", "url")
              .prop("autoCapitalize", "none")
              .prop("autoCorrect", false)
              .prop("editable", !isBusy)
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
              props: {
                label: "Use hosted server",
                bezel: "plain",
                disabled: isBusy,
              },
              onActivate: Message.Hosted(),
            }).prop("testID", "use-hosted-server"),
            h.text
              .prop("testID", "server-status")
              .prop("role", isAlert ? "alert" : "status")
              .prop("accessibilityLiveRegion", "polite")
              .children(
                Status.match(model.status, {
                  Idle: () =>
                    "Ready to check. You can keep using the app offline.",
                  Checking: () => "Checking server…",
                  Cancelled: () => "Check cancelled. You can retry when ready.",
                  Failed: ({ reason }) => selectionFailureText[reason],
                  Ready: ({ server }) =>
                    `Server ready: ${Redacted.value(server).serverOrigin}.`,
                  Activating: ({ server }) =>
                    `Opening sign-in for ${Redacted.value(server).serverOrigin}…`,
                  ActivationFailed: ({ reason }) =>
                    serverActivationFailureText[reason],
                }),
              ),
            Button(h, {
              props: {
                label:
                  model.status._tag === "Failed" ? "Retry" : "Check server",
                disabled: isBusy,
              },
              onActivate: Message.Check(),
            }).prop("testID", "check-server"),
            canContinueToSignIn &&
              Button(h, {
                props: {
                  label:
                    model.status._tag === "Activating"
                      ? "Opening sign-in…"
                      : "Continue to sign in",
                  disabled: model.status._tag === "Activating",
                },
                onActivate: Message.ContinueToSignIn(),
              }).prop("testID", "continue-to-sign-in"),
            model.activeAccount !== null &&
              !canContinueToSignIn &&
              h.view.style({ gap: 12 }).children(
                h.text
                  .prop("testID", "active-server")
                  .style({ color: "#5e6659", fontSize: 14 })
                  .children(
                    `Current server: ${Redacted.value(model.activeAccount.serverOrigin)}`,
                  ),
                Button(h, {
                  props: {
                    label: "Open sign-in",
                    bezel: "plain",
                    disabled: isBusy,
                  },
                  onActivate: Message.OpenCurrentSignIn(),
                }).prop("testID", "open-current-sign-in"),
              ),
            Button(h, {
              props: {
                label:
                  model.status._tag === "Activating"
                    ? "Cancel"
                    : "Cancel check",
                disabled: !isBusy,
              },
              onActivate: Message.Cancel(),
            }).prop("testID", "cancel-server-check"),
            Button(h, {
              props: { label: "Back to runtime", bezel: "plain" },
              onActivate: Message.Leave(),
            }).prop("testID", "back-from-server"),
          ),
        ),
      );
  },
});
