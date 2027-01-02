import { Native } from "@effect/ui-native";
import { Alert } from "@effect/ui-native/kit";
import { Effect, Layer, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { AccountApi } from "../../account/AccountApi";
import { Downloads } from "../../downloads/Downloads";
import {
  loading,
  problem,
  quietButton,
  text,
  textButton,
  title,
} from "../../ui/pieces";
import { serif, type } from "../../ui/type";
import { DeletionPreview, deletionFacts } from "./ArticleDeletionFacts";
import { panel } from "./ArticlePanel";

const DeletionMessage = UiSchema.TaggedEnum({
  Check: {},
  Checked: { preview: Schema.NullOr(DeletionPreview) },
  CheckFailed: {},
  Delete: {},
  Rechecked: { preview: Schema.NullOr(DeletionPreview) },
  Deleted: {},
  CopyLeft: {},
  DeleteFailed: { message: Schema.String },
  Keep: {},
});

export const DeletionEvents = UiSchema.TaggedEnum({
  Closed: {},
  Deleted: {},
});

const GONE = "This article is no longer in your library.";

const preview = (api: typeof AccountApi.Service, articleId: string) =>
  api.query(
    "articles:deletionPreview",
    { articleId },
    Schema.NullOr(DeletionPreview),
  );

class CheckDeletion extends Command.Service<CheckDeletion>()(
  "ArticleDeletion.check",
  {
    args: { articleId: Schema.String, again: Schema.Boolean },
    success: Schema.Union([
      DeletionMessage.cases.Checked,
      DeletionMessage.cases.Rechecked,
      DeletionMessage.cases.CheckFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ articleId, again }) =>
          preview(api, articleId).pipe(
            Effect.map((found) =>
              again
                ? DeletionMessage.Rechecked({ preview: found })
                : DeletionMessage.Checked({ preview: found }),
            ),
            Effect.orElseSucceed(() => DeletionMessage.CheckFailed()),
          ),
    ),
  );
}

class DeleteArticle extends Command.Service<DeleteArticle>()(
  "ArticleDeletion.delete",
  {
    args: { articleId: Schema.String },
    success: Schema.Union([
      DeletionMessage.cases.Deleted,
      DeletionMessage.cases.CopyLeft,
      DeletionMessage.cases.DeleteFailed,
    ]),
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      Effect.all([AccountApi, Downloads]),
      ([api, downloads]) =>
        ({ articleId }) =>
          api.mutation("articles:remove", { articleId }, Schema.Unknown).pipe(
            Effect.andThen(
              downloads.remove(articleId, true).pipe(
                Effect.match({
                  onSuccess: () => DeletionMessage.Deleted(),
                  onFailure: () => DeletionMessage.CopyLeft(),
                }),
              ),
            ),
            Effect.match({
              onSuccess: (done) => done,
              onFailure: ({ message }) =>
                DeletionMessage.DeleteFailed({ message }),
            }),
          ),
    ),
  );
}

const Model = Schema.Struct({
  preview: Schema.NullOr(DeletionPreview),
  failed: Schema.NullOr(Schema.String),
  deleting: Schema.Boolean,
  notice: Schema.NullOr(Schema.String),
});

const View = Native.component({
  name: "ArticleDeletion",
  model: Model,
  message: DeletionMessage,
  props: Schema.Struct({
    articleId: Schema.String,
    title: Schema.String,
    kind: Schema.Literals(["article", "book"]),
    unsent: Schema.Finite,
  }),
  events: DeletionEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      preview: null,
      failed: null,
      deleting: false,
      notice: null,
    }).run(CheckDeletion.make({ articleId: $.props.articleId, again: false })),
  update: {
    Check: ($) =>
      $.evolve({ failed: null }).run(
        CheckDeletion.make({ articleId: $.props.articleId, again: false }),
      ),
    Checked: ($, { preview }) =>
      preview === null
        ? $.evolve({ preview: null, failed: GONE })
        : $.evolve({ preview }),
    CheckFailed: ($) =>
      $.evolve({
        deleting: false,
        failed: "Couldn’t check what you saved in it. Try again.",
      }),
    Delete: ($) =>
      $.model.deleting
        ? $
        : $.evolve({ deleting: true, notice: null }).run(
            CheckDeletion.make({ articleId: $.props.articleId, again: true }),
          ),
    Rechecked: ($, { preview }) => {
      if (preview === null)
        return $.evolve({ deleting: false, preview: null, failed: GONE });
      if (JSON.stringify(preview) !== JSON.stringify($.model.preview))
        return $.evolve({
          deleting: false,
          preview,
          notice:
            "What you saved in it has changed. Read the new list before you delete it.",
        });
      return $.run(DeleteArticle.make({ articleId: $.props.articleId }));
    },
    Deleted: ($) => $.emit(DeletionEvents.Deleted()),
    CopyLeft: ($) =>
      $.run(
        Alert.Alert.make({
          title: "The copy on this device is still here",
          message:
            "It was deleted from your library, but this device could not remove its download. Remove it from Downloaded articles.",
          buttons: [{ id: "ok", text: "OK" }],
        }).pipe(Command.map(() => DeletionMessage.Deleted())),
      ),
    DeleteFailed: ($, { message }) =>
      $.evolve({ deleting: false, notice: message }),
    Keep: ($) => ($.model.deleting ? $ : $.emit(DeletionEvents.Closed())),
  },
  view: (h, model) => {
    const { kind } = h.props;
    return panel(h, {
      title: `Delete ${kind}`,
      close: "Keep",
      onClose: DeletionMessage.Keep(),
      children: [
        h.scroll
          .style({ flex: 1 })
          .prop("contentContainerStyle", { padding: 24, gap: 16 })
          .children(
            title(h, `Delete “${h.props.title}”?`, {
              ...type.title2,
              fontFamily: serif,
            }),
            model.preview !== null &&
              text(h, deletionFacts(model.preview, kind, h.props.unsent)),
            model.preview === null &&
              model.failed === null &&
              loading(h, "Checking what you saved in it…"),
            model.failed !== null && problem(h, model.failed),
            model.failed !== null &&
              textButton(h, {
                label: "Try again",
                onPress: DeletionMessage.Check(),
              }),
            model.preview !== null &&
              quietButton(h, {
                label: model.deleting ? "Deleting…" : `Delete ${kind}`,
                disabled: model.deleting,
                onPress: DeletionMessage.Delete(),
              }),
            model.notice !== null && problem(h, model.notice),
          ),
      ],
    });
  },
});

export const ArticleDeletion = Component.provide(
  View,
  Layer.mergeAll(CheckDeletion.layer, DeleteArticle.layer),
);
