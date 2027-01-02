import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { AccountApi } from "../../account/AccountApi";

export const addFields = {
  Added: { articleId: Schema.String },
  NeedsText: { articleId: Schema.String },
  NotAdded: { message: Schema.String, articleId: Schema.NullOr(Schema.String) },
};
export const AddResult = UiSchema.TaggedEnum(addFields);

const success = Schema.Union([
  AddResult.cases.Added,
  AddResult.cases.NeedsText,
  AddResult.cases.NotAdded,
]);

const Added = Schema.Struct({
  articleId: Schema.String,
  needsText: Schema.optionalKey(Schema.Boolean),
});

type Api = (typeof AccountApi)["Service"];

const keep = (api: Api, articleId: string) =>
  api.mutation("savedArticles:save", { articleId }, Schema.Unknown).pipe(
    Effect.match({
      onSuccess: () => AddResult.Added({ articleId }),
      onFailure: ({ message }) => AddResult.NotAdded({ message, articleId }),
    }),
  );

const notAdded = ({ message }: { readonly message: string }) =>
  Effect.succeed(AddResult.NotAdded({ message, articleId: null }));

export class SaveLink extends Command.Service<SaveLink>()("Add.link", {
  args: { url: Schema.String },
  success,
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ url }) =>
          Effect.gen(function* () {
            const { articleId, needsText } = yield* api.action(
              "actions/addArticleByUrl:add",
              { url },
              Added,
            );
            return needsText === true
              ? AddResult.NeedsText({ articleId })
              : yield* keep(api, articleId);
          }).pipe(Effect.catch(notAdded)),
    ),
  );
}

export class SaveText extends Command.Service<SaveText>()("Add.text", {
  args: {
    title: Schema.String,
    text: Schema.String,
    linkedId: Schema.NullOr(Schema.String),
    savedId: Schema.NullOr(Schema.String),
  },
  success,
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ title, text, linkedId, savedId }) =>
          Effect.gen(function* () {
            if (savedId !== null) return yield* keep(api, savedId);
            if (linkedId !== null) {
              yield* api.mutation(
                "articleExtraction:saveText",
                { articleId: linkedId, title, text },
                Schema.Unknown,
              );
              return yield* keep(api, linkedId);
            }
            const { articleId } = yield* api.action(
              "actions/addText:add",
              { title, text },
              Added,
            );
            return yield* keep(api, articleId);
          }).pipe(Effect.catch(notAdded)),
    ),
  );
}
