import { Native } from "@effect/ui-native";
import { Effect, Stream } from "effect";
import { Command, Subscription, UiSchema } from "effect/ui";
import { DocumentUpload, UploadStage } from "../../library/DocumentUpload";
import { loading, problem, text, textButton } from "../../ui/pieces";
import { theme } from "../../ui/theme";
import { type } from "../../ui/type";

const Message = UiSchema.TaggedEnum({ Chosen: {} });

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
