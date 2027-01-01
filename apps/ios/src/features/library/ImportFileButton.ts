import { Native } from "@effect/ui-native";
import { Effect, Schema, Stream } from "effect";
import { Command, Component, Router, Subscription, UiSchema } from "effect/ui";
import { AppRoute } from "../../app/Routes";
import { DocumentUpload, UploadStage } from "../../library/DocumentUpload";
import { alert, button, caption } from "../kit";

const Message = UiSchema.TaggedEnum({
  Choose: {},
  Chosen: {},
  Observed: { stage: UploadStage },
  Open: { articleId: Schema.String },
});

class ChooseFile extends Command.Service<ChooseFile>()("Import.choose", {
  success: Message.cases.Chosen,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      DocumentUpload,
      (uploads) => () => Effect.as(uploads.choose, Message.Chosen()),
    ),
  );
}

const watchUpload = Subscription.make(
  "import-file",
  Stream.unwrap(Effect.map(DocumentUpload, (uploads) => uploads.changes)).pipe(
    Stream.map((stage) => Message.Observed({ stage })),
  ),
);

const busy = ["Choosing", "Sending", "Preparing"];

const ImportView = Native.component({
  name: "ImportFileButton",
  props: Schema.Struct({}),
  model: Schema.Struct({ stage: UploadStage }),
  message: Message,
  restore: false,
}).make({
  init: () => ({ stage: UploadStage.Idle() }),
  subscriptions: () => [watchUpload],
  update: {
    Choose: ($) => $.run(ChooseFile.make({})),
    Chosen: ($) => $,
    Observed: ($, { stage }) => $.evolve({ stage }),
    Open: ($, { articleId }) =>
      $.run(
        Router.push(AppRoute, AppRoute.Article({ params: { articleId } })).pipe(
          Command.asNoop,
        ),
      ),
  },
  view: (h, { stage }) =>
    h.view.style({ gap: 10 }).children(
      stage._tag === "Problem" && alert(h, stage.message),
      stage._tag === "Sending" &&
        caption(h, `Sending ${stage.name} to your account…`),
      stage._tag === "Preparing" && caption(h, `${stage.step}…`),
      stage._tag === "Preparing" &&
        caption(
          h,
          "Your file is being prepared. It will appear in your Library when it is ready.",
        ),
      stage._tag === "Done" && caption(h, `${stage.title} is ready to read.`),
      stage._tag === "Done" &&
        button(h, "Open it", Message.Open({ articleId: stage.articleId }), {
          primary: true,
        }),
      button(
        h,
        stage._tag === "Problem"
          ? "Try again with a file"
          : "Import a PDF or EPUB",
        Message.Choose(),
        { disabled: busy.includes(stage._tag) },
      ),
      stage._tag === "Idle" &&
        caption(h, "The file and its name are uploaded to your account."),
    ),
});

export const ImportFileButton = Component.provide(ImportView, ChooseFile.layer);
