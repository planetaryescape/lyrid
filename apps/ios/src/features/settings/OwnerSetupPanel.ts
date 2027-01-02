import { Native } from "@effect/ui-native";
import { Linking } from "@effect/ui-native/kit";
import { Effect, Layer, Schema } from "effect";
import { Command, Component, Router } from "effect/ui";
import { AccountApi } from "../../account/AccountApi";
import { AppRoute } from "../../app/Routes";
import {
  filledButton,
  loading,
  problem,
  quietButton,
  text,
  textButton,
} from "../../ui/pieces";
import { theme } from "../../ui/theme";
import { serif, type } from "../../ui/type";
import { ChooseFile } from "../library/ImportFileButton";

export const SetupStep = Schema.Literals([
  "not-owner",
  "available",
  "security",
  "library",
  "complete",
]);

const Next = Schema.Literals(["Sources", "AddLink", "File", "Stay"]);
const Move = Schema.Literals(["begin", "reviewSecurity", "finish"]);

const Message = Schema.Union([
  Schema.TaggedStruct("Loaded", {
    step: SetupStep,
    next: Schema.NullOr(Next),
  }),
  Schema.TaggedStruct("Failed", {
    move: Schema.NullOr(Move),
    message: Schema.String,
  }),
  Schema.TaggedStruct("Retry", {}),
  Schema.TaggedStruct("Advance", { move: Move, next: Next }),
  Schema.TaggedStruct("Browser", { url: Schema.String }),
  Schema.TaggedStruct("Chosen", {}),
]);

const fallbacks = {
  begin: "Couldn’t open setup. Try again. Your existing account is unchanged.",
  reviewSecurity: "Couldn’t save this step. Your account is safe. Try again.",
  finish: "Couldn’t finish setup. Your progress is saved. Try again.",
};

const status = (api: typeof AccountApi.Service) =>
  api.query("ownerSetup:status", {}, Schema.Struct({ step: SetupStep }));

class LoadSetup extends Command.Service<LoadSetup>()("OwnerSetup.load", {
  success: Message,
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) => () =>
        status(api).pipe(
          Effect.match({
            onSuccess: ({ step }) => ({
              _tag: "Loaded" as const,
              step,
              next: null,
            }),
            onFailure: () => ({
              _tag: "Failed" as const,
              move: null,
              message: "Couldn’t open owner setup.",
            }),
          }),
        ),
    ),
  );
}

class MoveSetup extends Command.Service<MoveSetup>()("OwnerSetup.move", {
  args: { move: Move, next: Next },
  success: Message,
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ move, next }) =>
          api.mutation(`ownerSetup:${move}`, {}, Schema.Null).pipe(
            Effect.andThen(status(api)),
            Effect.match({
              onSuccess: ({ step }) => ({
                _tag: "Loaded" as const,
                step,
                next,
              }),
              onFailure: (error) => ({
                _tag: "Failed" as const,
                move,
                message:
                  error.reason === "refused" ? error.message : fallbacks[move],
              }),
            }),
          ),
    ),
  );
}

const SetupView = Native.component({
  name: "OwnerSetupPanel",
  props: Schema.Struct({ origin: Schema.String }),
  model: Schema.Struct({
    step: Schema.NullOr(SetupStep),
    failure: Schema.NullOr(Schema.String),
    problem: Schema.NullOr(Schema.String),
    busy: Schema.Boolean,
  }),
  message: Message,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      step: null,
      failure: null,
      problem: null,
      busy: false,
    }).run(LoadSetup.make({})),
  update: {
    Loaded: ($, { step, next }) => {
      const loaded = $.evolve({ step, busy: false, failure: null });
      if (next === null || next === "Stay") return loaded;
      if (next === "File") {
        return loaded
          .run(ChooseFile.make({}).pipe(Command.asNoop))
          .run(Router.push(AppRoute, AppRoute.Runtime()).pipe(Command.asNoop));
      }
      return loaded.run(
        Router.push(
          AppRoute,
          next === "Sources"
            ? AppRoute.Sources()
            : AppRoute.AddLink({ search: {} }),
        ).pipe(Command.asNoop),
      );
    },
    Failed: ($, { move, message }) =>
      move === null
        ? $.evolve({ failure: message, busy: false })
        : $.evolve({ problem: message, busy: false }),
    Retry: ($) => $.evolve({ failure: null }).run(LoadSetup.make({})),
    Advance: ($, { move, next }) =>
      $.model.busy
        ? $
        : $.evolve({ busy: true, problem: null }).run(
            MoveSetup.make({ move, next }),
          ),
    Browser: ($, { url }) =>
      $.run(Linking.Open.make({ url }).pipe(Command.asNoop)),
    Chosen: ($) => $,
  },
  view: (h, model) => {
    const heading = (words: string, step?: string) =>
      h.view
        .style({ gap: 8 })
        .children(
          step !== undefined && text(h, step, type.footnote, theme.muted),
          text(h, words, { fontFamily: serif, fontSize: 28 }).prop(
            "role",
            "heading",
          ),
        );
    const words = (line: string) => text(h, line, type.subheadline, theme.soft);
    const advance = (
      move: typeof Move.Type,
      next: typeof Next.Type = "Stay",
    ) => ({ _tag: "Advance" as const, move, next });
    const disabled = model.busy;
    const body = () => {
      switch (model.step) {
        case null:
          return [
            model.failure === null
              ? loading(h, "Opening owner setup…")
              : problem(h, model.failure, { onPress: { _tag: "Retry" } }),
          ];
        case "not-owner":
          return [
            heading("This setup is for the reader owner"),
            words(
              "Your account already has its own library. You don’t need to claim this reader.",
            ),
          ];
        case "available":
          return [
            heading("Finish making this reader yours"),
            words(
              "Your owner account already exists. Review your sign-in options and choose how to start your library. Nothing here resets your account or existing reading.",
            ),
            filledButton(h, {
              label: "Continue setup",
              disabled,
              onPress: advance("begin"),
            }),
          ];
        case "security":
          return [
            heading("Make the next visit easier", "Step 2 of 3 · Signing in"),
            words(
              "Keep your password in your password manager. You can also add a passkey in Safari and use it to sign in on this device.",
            ),
            quietButton(h, {
              label: "Add a passkey in the browser",
              onPress: {
                _tag: "Browser",
                url: `${h.props.origin}/account`,
              },
            }),
            filledButton(h, {
              label: "Continue",
              disabled,
              onPress: advance("reviewSecurity"),
            }),
          ];
        case "library":
          return [
            heading("Bring something to read", "Step 3 of 3 · Your library"),
            words(
              "Start with a library you already have, a link, or a PDF or EPUB. You can read without connecting reading services. Integrations can wait.",
            ),
            filledButton(h, {
              label: "Import from Readwise Reader",
              disabled,
              onPress: advance("finish", "Sources"),
            }),
            quietButton(h, {
              label: "Add an article",
              disabled,
              onPress: advance("finish", "AddLink"),
            }),
            quietButton(h, {
              label: "Add a PDF or EPUB",
              disabled,
              onPress: advance("finish", "File"),
            }),
            textButton(h, {
              label: "Start empty",
              disabled,
              onPress: advance("finish"),
            }),
            words(
              "Already have a library here? These choices won’t replace it.",
            ),
          ];
        case "complete":
          return [
            heading("Your reader is ready"),
            words(
              "You’re the owner. Add reading whenever you like, and see who has an account from Readers in Settings. Connecting reading services is optional.",
            ),
          ];
      }
    };
    return h.view
      .style({ gap: 16 })
      .children(...body(), model.problem !== null && problem(h, model.problem));
  },
});

export const OwnerSetupPanel = Component.provide(
  SetupView,
  Layer.mergeAll(LoadSetup.layer, MoveSetup.layer, ChooseFile.layer),
);
