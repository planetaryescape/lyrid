import { Native } from "@effect/ui-native";
import { Alert } from "@effect/ui-native/kit";
import { Effect, Layer, Result, Schema } from "effect";
import { Command, Component } from "effect/ui";
import { AccountApi } from "../../account/AccountApi";
import { loading, problem, text, textButton } from "../../ui/pieces";
import { theme } from "../../ui/theme";
import { type } from "../../ui/type";
import { footnote, section } from "./rows";
import { firstText } from "../../firstText";

const Person = Schema.Struct({
  _id: Schema.String,
  email: Schema.String,
  name: Schema.optionalKey(Schema.String),
  status: Schema.String,
  deleting: Schema.Boolean,
  createdAt: Schema.Finite,
});

const Message = Schema.Union([
  Schema.TaggedStruct("Loaded", { people: Schema.Array(Person) }),
  Schema.TaggedStruct("LoadFailed", {
    message: Schema.String,
    forbidden: Schema.Boolean,
  }),
  Schema.TaggedStruct("Retry", {}),
  Schema.TaggedStruct("Enable", { readerId: Schema.String }),
  Schema.TaggedStruct("AskDisable", {
    readerId: Schema.String,
    email: Schema.String,
  }),
  Schema.TaggedStruct("DisableAnswered", {
    readerId: Schema.String,
    confirmed: Schema.Boolean,
  }),
  Schema.TaggedStruct("Changed", { problem: Schema.NullOr(Schema.String) }),
]);

const loadFailed = (error: { reason: string }) => ({
  _tag: "LoadFailed" as const,
  forbidden: error.reason === "refused",
  message:
    error.reason === "refused"
      ? "Only the owner can manage readers."
      : "Couldn’t load your readers.",
});

class LoadReaders extends Command.Service<LoadReaders>()("Readers.load", {
  success: Message,
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) => () =>
        api.query("readers:list", {}, Schema.Array(Person)).pipe(
          Effect.match({
            onSuccess: (people) => ({ _tag: "Loaded" as const, people }),
            onFailure: loadFailed,
          }),
        ),
    ),
  );
}

class AllowReader extends Command.Service<AllowReader>()("Readers.allow", {
  args: { readerId: Schema.String, allowed: Schema.Boolean },
  success: Message,
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ readerId, allowed }) =>
          api
            .mutation(
              "readers:setStatus",
              { readerId, status: allowed ? "active" : "disabled" },
              Schema.Null,
            )
            .pipe(
              Effect.match({
                onSuccess: () => ({ _tag: "Changed" as const, problem: null }),
                onFailure: (error) => ({
                  _tag: "Changed" as const,
                  problem:
                    error.reason === "refused"
                      ? error.message
                      : "Couldn’t change this reader’s access. Try again.",
                }),
              }),
            ),
    ),
  );
}

const day = (time: number) =>
  new Date(time).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });

function readerState(deleting: boolean, active: boolean): string {
  if (deleting) return "Deleting their account";
  return active ? "Active" : "Disabled";
}

const ReadersView = Native.component({
  name: "ReadersPanel",
  props: Schema.Struct({}),
  model: Schema.Struct({
    people: Schema.NullOr(Schema.Array(Person)),
    failure: Schema.NullOr(Schema.String),
    forbidden: Schema.Boolean,
    problem: Schema.NullOr(Schema.String),
    busy: Schema.Boolean,
  }),
  message: Message,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      people: null,
      failure: null,
      forbidden: false,
      problem: null,
      busy: false,
    }).run(LoadReaders.make({})),
  update: {
    Loaded: ($, { people }) =>
      $.evolve({ people, failure: null, forbidden: false, busy: false }),
    LoadFailed: ($, { message, forbidden }) =>
      $.evolve({ failure: message, forbidden, busy: false }),
    Retry: ($) =>
      $.evolve({ failure: null, forbidden: false, busy: true }).run(
        LoadReaders.make({}),
      ),
    Enable: ($, { readerId }) =>
      $.model.busy
        ? $
        : $.evolve({ busy: true, problem: null }).run(
            AllowReader.make({ readerId, allowed: true }),
          ),
    AskDisable: ($, { readerId, email }) =>
      $.run(
        Alert.Alert.make({
          title: `Disable ${email}?`,
          message: "They’re signed out everywhere until you enable them again.",
          buttons: [
            { id: "cancel", text: "Cancel", style: "cancel" },
            { id: "confirm", text: "Disable", style: "destructive" },
          ],
        }).pipe(
          Command.map((pressed) => ({
            _tag: "DisableAnswered" as const,
            readerId,
            confirmed: Result.getOrUndefined(pressed) === "confirm",
          })),
        ),
      ),
    DisableAnswered: ($, { readerId, confirmed }) =>
      !confirmed || $.model.busy
        ? $
        : $.evolve({ busy: true, problem: null }).run(
            AllowReader.make({ readerId, allowed: false }),
          ),
    Changed: ($, message) =>
      $.evolve({ problem: message.problem }).run(LoadReaders.make({})),
  },
  view: (h, model) =>
    h.view.style({ gap: 36 }).children(
      model.problem !== null && problem(h, model.problem),
      model.failure !== null &&
        problem(
          h,
          model.failure,
          model.forbidden ? undefined : { onPress: { _tag: "Retry" } },
        ),
      model.people === null && model.failure === null && loading(h, "Loading…"),
      model.people !== null &&
        section(
          h,
          {
            id: "readers",
            header: "Readers",
            footer:
              "Anyone can create an account from the sign-in screen. Disable an account to sign it out everywhere.",
          },
          model.people.length === 0
            ? [
                h.view
                  .style({ paddingVertical: 14 })
                  .children(
                    text(h, "Only you so far.", type.body, theme.muted),
                  ),
              ]
            : model.people.map((person) => {
                const active = person.status === "active";
                const name = firstText(person.name?.trim(), person.email);
                const state = readerState(person.deleting === true, active);
                return h.view
                  .key(person._id)
                  .style({
                    paddingVertical: 10,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 12,
                  })
                  .children(
                    h.view.style({ flex: 1, gap: 2 }).children(
                      text(h, name, type.body),
                      name !== person.email &&
                        footnote(h, person.email).style({
                          paddingHorizontal: 0,
                        }),
                      text(
                        h,
                        `${state} · joined ${day(person.createdAt)}`,
                        type.footnote,
                        theme.muted,
                      ),
                    ),
                    !person.deleting &&
                      textButton(h, {
                        label: active ? "Disable" : "Enable",
                        disabled: model.busy,
                        onPress: active
                          ? {
                              _tag: "AskDisable",
                              readerId: person._id,
                              email: person.email,
                            }
                          : { _tag: "Enable", readerId: person._id },
                      }),
                  );
              }),
        ),
    ),
});

export const ReadersPanel = Component.provide(
  ReadersView,
  Layer.mergeAll(LoadReaders.layer, AllowReader.layer),
);
