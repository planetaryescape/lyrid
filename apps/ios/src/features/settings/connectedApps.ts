import type { Native } from "@effect/ui-native";
import { Effect, Layer, Redacted, Schema } from "effect";
import { Command } from "effect/ui";
import { AccountApi } from "../../account/AccountApi";
import { loading, problem, text } from "../../ui/pieces";
import { theme } from "../../ui/theme";
import { type } from "../../ui/type";
import { cell, inputCell, pressCell, section } from "./rows";
import { formatDay } from "./settingsUi";
import { AppToken, Message } from "./sourcesModel";

const CreatedToken = Schema.Struct({
  id: Schema.String,
  token: Schema.String,
});

export class LoadTokens extends Command.Service<LoadTokens>()(
  "Sources.loadTokens",
  {
    args: { account: Schema.NullOr(Schema.String) },
    success: Schema.Union([
      Message.cases.TokensLoaded,
      Message.cases.TokensFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ account }) =>
          api.query("apiTokens:list", {}, Schema.Array(AppToken)).pipe(
            Effect.match({
              onSuccess: (tokens) => Message.TokensLoaded({ account, tokens }),
              onFailure: ({ message }) =>
                Message.TokensFailed({ account, message }),
            }),
          ),
    ),
  );
}

export class CreateAppToken extends Command.Service<CreateAppToken>()(
  "Sources.createToken",
  {
    args: { name: Schema.String },
    success: Schema.Union([
      Message.cases.TokenCreated,
      Message.cases.TokenCreateFailed,
    ]),
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ name }) =>
          Effect.gen(function* () {
            const account = yield* api.account;
            const created = yield* api.action(
              "apiTokens:create",
              { name },
              CreatedToken,
            );
            const tokens = yield* api
              .query("apiTokens:list", {}, Schema.Array(AppToken))
              .pipe(Effect.orElseSucceed(() => null));
            return Message.TokenCreated({
              account,
              id: created.id,
              token: Redacted.make(created.token),
              tokens,
            });
          }).pipe(
            Effect.catch(({ message }) =>
              Effect.succeed(Message.TokenCreateFailed({ message })),
            ),
          ),
    ),
  );
}

export class RevokeAppToken extends Command.Service<RevokeAppToken>()(
  "Sources.revokeToken",
  {
    args: { tokenId: Schema.String },
    success: Schema.Union([
      Message.cases.TokenRevoked,
      Message.cases.TokenRevokeFailed,
    ]),
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ tokenId }) =>
          api.mutation("apiTokens:revoke", { tokenId }, Schema.Null).pipe(
            Effect.match({
              onSuccess: () => Message.TokenRevoked({ tokenId }),
              onFailure: ({ message }) =>
                Message.TokenRevokeFailed({ message }),
            }),
          ),
    ),
  );
}

export const tokenLayers = Layer.mergeAll(
  LoadTokens.layer,
  CreateAppToken.layer,
  RevokeAppToken.layer,
);

export interface TokensModel {
  readonly tokens: ReadonlyArray<typeof AppToken.Type> | null;
  readonly tokensFailure: string | null;
  readonly tokenName: string;
  readonly tokenBusy: boolean;
  readonly tokenProblem: string | null;
  readonly createdToken: {
    readonly id: string;
    readonly token: Redacted.Redacted<string>;
  } | null;
}

export function connectedApps(
  h: Native.H<typeof Message.Type>,
  model: TokensModel,
) {
  const tokens = model.tokens ?? [];
  return [
    model.createdToken !== null &&
      section(
        h,
        {
          id: "created",
          header: "Copy this now",
          footer: "This token isn’t shown again.",
        },
        [
          cell(h).children(
            text(h, Redacted.value(model.createdToken.token), {
              fontFamily: "Menlo",
              fontSize: 15,
            }).prop("selectable", true),
          ),
          pressCell(h, {
            id: "token-done",
            title: "Done",
            onPress: Message.DismissCreatedToken(),
          }),
        ],
      ),
    section(
      h,
      {
        id: "create",
        footer:
          "A token lets another app add articles to your library and read your highlights on them. It can’t read anything else or change your account.",
      },
      [
        inputCell(h, {
          label: "App name",
          placeholder: "App name, for example mail on my laptop",
          value: model.tokenName,
          editable: !model.tokenBusy,
          onInput: (value) => Message.TokenNameChanged({ value }),
        }),
        pressCell(h, {
          id: "create-token",
          title: model.tokenBusy ? "Creating…" : "Create token",
          disabled: model.tokenBusy || model.tokenName.trim().length === 0,
          onPress: Message.CreateToken(),
        }),
        model.tokenProblem !== null &&
          cell(h).children(problem(h, model.tokenProblem)),
      ],
    ),
    model.tokensFailure !== null &&
      problem(h, model.tokensFailure, { onPress: Message.RetryTokens() }),
    model.tokens === null &&
      model.tokensFailure === null &&
      loading(h, "Loading…"),
    tokens.length > 0 &&
      section(
        h,
        { id: "tokens", header: "Your tokens" },
        tokens.map((token) => {
          const used =
            token.lastUsedAt !== null
              ? `last used ${formatDay(token.lastUsedAt)}`
              : "not used yet";
          return h.view
            .key(token.id)
            .style({ flexDirection: "row", alignItems: "center", gap: 12 })
            .children(
              cell(h)
                .style({ flex: 1, gap: 4 })
                .children(
                  text(h, token.name),
                  text(
                    h,
                    `Ending ${token.last4} · created ${formatDay(token.createdAt)} · ${used}`,
                    type.footnote,
                    theme.pencil,
                  ),
                ),
              pressCell(h, {
                id: `revoke-${token.id}`,
                title: "Revoke",
                disabled: model.tokenBusy,
                onPress: Message.AskRevokeToken({ tokenId: token.id }),
              }),
            );
        }),
      ),
  ];
}
