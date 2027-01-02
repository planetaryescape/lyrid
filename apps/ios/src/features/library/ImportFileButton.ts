import { Native } from "@effect/ui-native";
import { Effect, Schema, Stream } from "effect";
import { Command, Component, Router, Subscription, UiSchema } from "effect/ui";
import { AppRoute } from "../../app/Routes";
import { DocumentUpload, UploadStage } from "../../library/DocumentUpload";
import { loading, problem, text, textButton } from "../../ui/pieces";
import { theme } from "../../ui/theme";
import { type } from "../../ui/type";

const Message = UiSchema.TaggedEnum({
  Choose: {},
  Chosen: {},
  Observed: { stage: UploadStage },
  Open: { articleId: Schema.String },
});

export class ChooseFile extends Command.Service<ChooseFile>()("Import.choose", {
  success: Message.cases.Chosen,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      DocumentUpload,
      (uploads) => () => Effect.as(uploads.choose, Message.Chosen()),
    ),
  );
}

export const watchUpload = <Msg>(toMessage: (stage: UploadStage) => Msg) =>
  Subscription.make(
    "import-file",
    Stream.unwrap(
      Effect.map(DocumentUpload, (uploads) => uploads.changes),
    ).pipe(Stream.map(toMessage)),
  );

export const uploading = (stage: UploadStage) =>
  ["Choosing", "Sending", "Preparing"].includes(stage._tag);

export function uploadStatus<M>(
  h: Native.H<M>,
  stage: UploadStage,
  onOpen: (articleId: string) => NoInfer<M>,
) {
  return (
    stage._tag !== "Idle" &&
    stage._tag !== "Choosing" &&
    h.view
      .style({ gap: 4 })
      .children(
        stage._tag === "Problem" && problem(h, stage.message),
        stage._tag === "Sending" &&
          loading(h, `Sending ${stage.name} to your account…`),
        stage._tag === "Preparing" && loading(h, `${stage.step}…`),
        stage._tag === "Done" &&
          text(
            h,
            `${stage.title} is ready to read.`,
            type.footnote,
            theme.muted,
          ),
        stage._tag === "Done" &&
          textButton(h, { label: "Open it", onPress: onOpen(stage.articleId) }),
      )
  );
}

const ImportView = Native.component({
  name: "ImportFileButton",
  props: Schema.Struct({}),
  model: Schema.Struct({ stage: UploadStage }),
  message: Message,
  restore: false,
}).make({
  init: () => ({ stage: UploadStage.Idle() }),
  subscriptions: () => [watchUpload((stage) => Message.Observed({ stage }))],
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
      uploadStatus(h, stage, (articleId) => Message.Open({ articleId })),
      textButton(h, {
        label:
          stage._tag === "Problem"
            ? "Try again with a file"
            : "Open PDF or EPUB",
        onPress: Message.Choose(),
        disabled: uploading(stage),
      }),
    ),
});

export const ImportFileButton = Component.provide(ImportView, ChooseFile.layer);
