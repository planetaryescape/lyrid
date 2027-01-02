import { Native } from "@effect/ui-native";
import { AppState } from "@effect/ui-native/kit";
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
import { nativeButtons } from "../ui/native";
import {
  cell,
  formScroll,
  pressCell,
  section,
} from "../features/settings/rows";
import { screen, text, title } from "../ui/pieces";
import { theme } from "../ui/theme";
import { type } from "../ui/type";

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

const leave = (props: {
  readonly canGoBack?: boolean;
  readonly toSignIn?: boolean;
}) => {
  if (props.toSignIn === true)
    return Router.replace(AppRoute, AppRoute.SignIn());
  return props.canGoBack === false
    ? Router.replace(AppRoute, AppRoute.Runtime())
    : Router.Back.make();
};

export const ServerScreen = Native.component({
  name: "ServerScreen",
  props: Schema.Struct({
    canGoBack: Schema.optionalKey(Schema.Boolean),
    toSignIn: Schema.optionalKey(Schema.Boolean),
  }),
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
        .run(leave($.props).pipe(Command.asNoop)),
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

    return screen(h).children(
      h.view
        .style({
          minHeight: 56,
          paddingHorizontal: 16,
          flexDirection: "row",
          alignItems: "center",
        })
        .children(
          h.view.style({ width: 88 }).children(
            nativeButtons(h, {
              id: "back-from-server",
              items: [{ id: "cancel", title: "Cancel", label: "Cancel" }],
              onPress: () => Message.Leave(),
            }),
          ),
          h.view
            .style({ flex: 1, alignItems: "center" })
            .children(title(h, "Choose a server", type.headline)),
          h.view.style({ width: 88 }),
        ),
      formScroll(h).children(
        SavedServerNotice(h, {
          key: "saved-server",
          props: { state: model.savedServer },
        }),
        section(
          h,
          {
            id: "address",
            header: "Reader address",
            footer:
              "Enter the web address of a Lyrid server you trust. Sign in with your account on that server. Each server keeps its own library.",
          },
          [
            h.view.children(
              h.input
                .prop("testID", "server-address")
                .prop("accessibilityLabel", "Server address")
                .prop("value", Redacted.value(model.address))
                .prop("placeholder", "https://read.example.org")
                .prop("placeholderTextColor", theme.muted)
                .prop("keyboardType", "url")
                .prop("autoCapitalize", "none")
                .prop("autoCorrect", false)
                .prop("editable", !isBusy)
                .prop("maxLength", 2048)
                .style({ minHeight: 52, color: theme.ink, fontSize: 17 })
                .on("input", ({ value }) =>
                  Message.AddressChanged({ address: Redacted.make(value) }),
                ),
            ),
            cell(h).children(
              text(
                h,
                Status.match(model.status, {
                  Idle: () =>
                    "You can keep reading on this device without a server.",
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
                type.subheadline,
                isAlert ? theme.loud : theme.muted,
              )
                .prop("testID", "server-status")
                .prop("role", isAlert ? "alert" : "status")
                .prop("accessibilityLiveRegion", "polite"),
            ),
            pressCell(h, {
              id: "check-server",
              testID: "check-server",
              title:
                model.status._tag === "Failed" ? "Retry" : "Use this server",
              disabled: isBusy,
              onPress: Message.Check(),
            }),
            canContinueToSignIn &&
              pressCell(h, {
                id: "continue-to-sign-in",
                testID: "continue-to-sign-in",
                title:
                  model.status._tag === "Activating"
                    ? "Opening sign-in…"
                    : "Continue to sign in",
                disabled: model.status._tag === "Activating",
                onPress: Message.ContinueToSignIn(),
              }),
            isBusy &&
              pressCell(h, {
                id: "cancel-server-check",
                testID: "cancel-server-check",
                title:
                  model.status._tag === "Activating"
                    ? "Cancel"
                    : "Cancel check",
                onPress: Message.Cancel(),
              }),
          ],
        ),
        section(h, { id: "hosted" }, [
          pressCell(h, {
            id: "use-hosted-server",
            testID: "use-hosted-server",
            title: `Use ${DEFAULT_SERVER_ORIGIN}`,
            disabled: isBusy,
            onPress: Message.Hosted(),
          }),
        ]),
        model.activeAccount !== null &&
          !canContinueToSignIn &&
          h.view.style({ gap: 8 }).children(
            text(
              h,
              `Current server: ${Redacted.value(model.activeAccount.serverOrigin)}`,
              { ...type.footnote, paddingHorizontal: 16 },
              theme.muted,
            ).prop("testID", "active-server"),
            section(h, { id: "current" }, [
              pressCell(h, {
                id: "open-current-sign-in",
                testID: "open-current-sign-in",
                title: "Open sign-in",
                disabled: isBusy,
                onPress: Message.OpenCurrentSignIn(),
              }),
            ]),
          ),
      ),
    );
  },
});
