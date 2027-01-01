import {
  Context,
  Effect,
  FiberHandle,
  Layer,
  Schedule,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect";
import { UiSchema } from "effect/ui";
import { AccountApi } from "../account/AccountApi";
import { documentImport, PickedDocument } from "../intake/DocumentImport";

export const UploadStage = UiSchema.TaggedEnum({
  Idle: {},
  Choosing: {},
  Sending: { name: Schema.String },
  Preparing: { step: Schema.String },
  Done: { articleId: Schema.String, title: Schema.String },
  Problem: { message: Schema.String },
});
export type UploadStage = typeof UploadStage.Type;

export class DocumentUpload extends Context.Service<
  DocumentUpload,
  {
    readonly changes: Stream.Stream<UploadStage>;
    readonly choose: Effect.Effect<void>;
    readonly cancel: Effect.Effect<void>;
  }
>()("@lyrid/ios/DocumentUpload") {}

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

type Format = (typeof PickedDocument.Type)["format"];

const notFinished = "The upload did not finish. Try again.";
const tooSlow = "This file took too long to read. Try again.";

function explain(failure: string | undefined, format: Format) {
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
  step: string,
  units: number | undefined,
  format: Format,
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

export const DocumentUploadLive = Layer.effect(
  DocumentUpload,
  Effect.gen(function* () {
    const api = yield* AccountApi;
    const files = yield* documentImport;
    const running = yield* FiberHandle.make<void, never>();
    const stage = yield* SubscriptionRef.make<UploadStage>(UploadStage.Idle());
    const show = (next: UploadStage) => SubscriptionRef.set(stage, next);
    const problem = (message: string) => show(UploadStage.Problem({ message }));

    const follow = Effect.fnUntraced(function* (
      importId: string,
      format: Format,
    ) {
      for (let check = 0; check <= 400; check++) {
        yield* Effect.sleep("2 seconds");
        const latest = yield* api
          .query("documentImports:latest", {}, Latest)
          .pipe(
            Effect.retry({ times: 7, schedule: Schedule.spaced("2 seconds") }),
          );
        if (latest === null || latest._id !== importId) {
          return yield* problem(
            "Another import started. Find this file in your Library when it is ready.",
          );
        }
        if (latest.status === "reading") {
          yield* show(
            UploadStage.Preparing({
              step: readingStep(latest.step, latest.units, format),
            }),
          );
          continue;
        }
        if (latest.status === "failed") {
          return yield* problem(explain(latest.failure, format));
        }
        if (latest.articleId === undefined) {
          return yield* problem(explain(undefined, format));
        }
        yield* api
          .mutation("documentImports:dismiss", { importId }, Schema.Unknown)
          .pipe(Effect.ignore);
        return yield* show(
          UploadStage.Done({
            articleId: latest.articleId,
            title: latest.title ?? "Your file",
          }),
        );
      }
      return yield* problem(tooSlow);
    });

    const upload = Effect.gen(function* () {
      yield* show(UploadStage.Choosing());
      const picked = yield* files.pick;
      if (picked.kind === "cancelled") return yield* show(UploadStage.Idle());
      const { token, name, format, size, sha256 } = picked;
      const importId = yield* Effect.gen(function* () {
        yield* show(UploadStage.Sending({ name }));
        const owner = yield* api.account;
        const address = yield* api.mutation(
          "documentImports:generateUploadUrl",
          { sha256, size, format },
          Schema.String,
        );
        const storageId = yield* files.upload(token, address);
        if ((yield* api.account) !== owner) {
          return yield* Effect.interrupt;
        }
        const receipt = yield* api.mutation(
          "documentImports:start",
          { storageId, fileName: name, format },
          Receipt,
        );
        if (receipt.ok && receipt.importId !== undefined) {
          return receipt.importId;
        }
        yield* problem(receipt.error ?? notFinished);
        return null;
      }).pipe(Effect.ensuring(files.discard(token)));
      if (importId === null) return;
      yield* show(UploadStage.Preparing({ step: "Preparing it for reading" }));
      yield* follow(importId, format);
    }).pipe(Effect.catch(({ message }) => problem(message)));

    return DocumentUpload.of({
      changes: SubscriptionRef.changes(stage),
      choose: FiberHandle.run(running, upload, { onlyIfMissing: true }).pipe(
        Effect.asVoid,
      ),
      cancel: FiberHandle.clear(running).pipe(
        Effect.andThen(show(UploadStage.Idle())),
      ),
    });
  }),
);
