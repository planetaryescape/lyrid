import { Native } from "@effect/ui-native";
import { Effect, Layer, Schedule, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { AccountApi } from "../../account/AccountApi";
import { AppRoute } from "../../app/Routes";
import { documentImport, PickedDocument } from "../../intake/DocumentImport";
import { alert, button, caption } from "../kit";

const resultFields = {
  Picked: { document: PickedDocument },
  Cancelled: {},
  Started: { importId: Schema.String, format: PickedDocument.fields.format },
  Reading: { step: Schema.String },
  Ready: { articleId: Schema.String, title: Schema.String },
  Failed: { message: Schema.String },
};
const Result = UiSchema.TaggedEnum(resultFields);

const Receipt = Schema.Struct({
  ok: Schema.Boolean,
  importId: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.String),
});

const Latest = Schema.NullOr(
  Schema.Struct({
    _id: Schema.String,
    status: Schema.Literals(["reading", "ready", "failed"]),
    step: Schema.String,
    units: Schema.optionalKey(Schema.Finite),
    articleId: Schema.optionalKey(Schema.String),
    title: Schema.optionalKey(Schema.String),
    failure: Schema.optionalKey(Schema.String),
  }),
);

const failed = ({ message }: { readonly message: string }) =>
  Effect.succeed(Result.Failed({ message }));

const notFinished = "The upload did not finish. Try again.";
const tooSlow = "This file took too long to read. Try again.";

function explain(
  failure: string | undefined,
  format: (typeof PickedDocument.Type)["format"],
) {
  const noun = format === "epub" ? "book" : "PDF";
  switch (failure) {
    case undefined:
    case "protected":
      return `This ${noun} is protected, so Lyrid cannot read it.`;
    case "not_epub":
      return "This file is not a valid EPUB.";
    case "scanned":
      return "This PDF is a scan with no text Lyrid can read.";
    case "too_long":
      return `This ${noun} is larger or more complex than Lyrid can read.`;
    case "too_slow":
      return tooSlow;
    case "empty":
      return `Lyrid found no text in this ${noun}.`;
    default:
      return `Lyrid could not open this ${noun}. The file may be damaged.`;
  }
}

function readingStep(
  step: string | undefined,
  units: number | undefined,
  format: (typeof PickedDocument.Type)["format"],
): string {
  const book = format === "epub";
  if (step === "sections") {
    return book ? "Finding the chapters" : "Finding the sections";
  }
  if (step === "point") {
    return units === undefined
      ? "Preparing it for reading"
      : `Preparing ${units} reading parts`;
  }
  return book ? "Reading the chapters" : "Reading the pages";
}

class PickDocument extends Command.Service<PickDocument>()("Import.pick", {
  args: {},
  success: Schema.Union([
    Result.cases.Picked,
    Result.cases.Cancelled,
    Result.cases.Failed,
  ]),
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      documentImport,
      (files) => () =>
        files.pick.pipe(
          Effect.map((reply) =>
            reply.kind === "cancelled"
              ? Result.Cancelled()
              : Result.Picked({ document: reply }),
          ),
          Effect.catch(failed),
        ),
    ),
  );
}

class SendDocument extends Command.Service<SendDocument>()("Import.send", {
  args: { document: PickedDocument },
  success: Schema.Union([Result.cases.Started, Result.cases.Failed]),
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AccountApi;
      const files = yield* documentImport;
      return ({ document }) =>
        Effect.gen(function* () {
          const { token, name, format, size, sha256 } = document;
          const address = yield* api.mutation(
            "documentImports:generateUploadUrl",
            { sha256, size, format },
            Schema.String,
          );
          const storageId = yield* files.upload(token, address);
          const receipt = yield* api.mutation(
            "documentImports:start",
            { storageId, fileName: name, format },
            Receipt,
          );
          return receipt.ok && receipt.importId !== undefined
            ? Result.Started({ importId: receipt.importId, format })
            : Result.Failed({ message: receipt.error ?? notFinished });
        }).pipe(
          Effect.catch(failed),
          Effect.ensuring(files.discard(document.token)),
        );
    }),
  );
}

class CheckImport extends Command.Service<CheckImport>()("Import.check", {
  args: { importId: Schema.String, format: PickedDocument.fields.format },
  success: Schema.Union([
    Result.cases.Reading,
    Result.cases.Ready,
    Result.cases.Failed,
  ]),
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ importId, format }) =>
          Effect.gen(function* () {
            yield* Effect.sleep("2 seconds");
            const latest = yield* api
              .query("documentImports:latest", {}, Latest)
              .pipe(
                Effect.retry({
                  times: 7,
                  schedule: Schedule.spaced("2 seconds"),
                }),
              );
            if (latest === null || latest._id !== importId) {
              return Result.Failed({
                message:
                  "Another import started. Find this file in your Library when it is ready.",
              });
            }
            if (latest.status === "reading") {
              return Result.Reading({
                step: readingStep(latest.step, latest.units, format),
              });
            }
            const dismiss = api
              .mutation("documentImports:dismiss", { importId }, Schema.Unknown)
              .pipe(Effect.ignore);
            if (latest.status === "failed") {
              return Result.Failed({
                message: explain(latest.failure, format),
              });
            }
            if (latest.articleId === undefined) {
              return Result.Failed({ message: explain(undefined, format) });
            }
            yield* dismiss;
            return Result.Ready({
              articleId: latest.articleId,
              title: latest.title ?? "Your file",
            });
          }).pipe(Effect.catch(failed)),
    ),
  );
}

const Message = UiSchema.TaggedEnum({
  Choose: {},
  Open: { articleId: Schema.String },
  ...resultFields,
});

const Stage = UiSchema.TaggedEnum({
  Idle: {},
  Choosing: {},
  Sending: { name: Schema.String },
  Preparing: {
    importId: Schema.String,
    format: PickedDocument.fields.format,
    step: Schema.String,
    checks: Schema.Finite,
  },
  Done: { articleId: Schema.String, title: Schema.String },
  Problem: { message: Schema.String },
});

const ImportView = Native.component({
  name: "ImportFileButton",
  props: Schema.Struct({}),
  model: Schema.Struct({ stage: Stage }),
  message: Message,
  restore: false,
}).make({
  init: () => ({ stage: Stage.Idle() }),
  update: {
    Choose: ($) =>
      ["Choosing", "Sending", "Preparing"].includes($.model.stage._tag)
        ? $
        : $.evolve({ stage: Stage.Choosing() }).run(PickDocument.make({})),
    Cancelled: ($) => $.evolve({ stage: Stage.Idle() }),
    Picked: ($, { document }) =>
      $.evolve({ stage: Stage.Sending({ name: document.name }) }).run(
        SendDocument.make({ document }),
      ),
    Started: ($, { importId, format }) =>
      $.evolve({
        stage: Stage.Preparing({
          importId,
          format,
          step: "Preparing it for reading",
          checks: 0,
        }),
      }).run(CheckImport.make({ importId, format })),
    Reading: ($, { step }) => {
      const { stage } = $.model;
      if (stage._tag !== "Preparing") return $;
      if (stage.checks >= 400) {
        return $.evolve({ stage: Stage.Problem({ message: tooSlow }) });
      }
      return $.evolve({
        stage: Stage.Preparing({
          importId: stage.importId,
          format: stage.format,
          step,
          checks: stage.checks + 1,
        }),
      }).run(
        CheckImport.make({ importId: stage.importId, format: stage.format }),
      );
    },
    Ready: ($, { articleId, title }) =>
      $.evolve({ stage: Stage.Done({ articleId, title }) }),
    Failed: ($, { message }) => $.evolve({ stage: Stage.Problem({ message }) }),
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
        {
          disabled: ["Choosing", "Sending", "Preparing"].includes(stage._tag),
        },
      ),
      stage._tag === "Idle" &&
        caption(h, "The file and its name are uploaded to your account."),
    ),
});

export const ImportFileButton = Component.provide(
  ImportView,
  Layer.mergeAll(PickDocument.layer, SendDocument.layer, CheckImport.layer),
);
