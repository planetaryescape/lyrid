import { Native } from "@effect/ui-native";
import { Effect, Schema } from "effect";

export const DocumentFormat = Schema.Literals(["pdf", "epub"]);

export const PickedDocument = Schema.Struct({
  token: Schema.String,
  name: Schema.String,
  format: DocumentFormat,
  size: Schema.Finite,
  sha256: Schema.String,
});

const Failure = Schema.Struct({
  kind: Schema.Literal("error"),
  code: Schema.Literals([
    "unavailable",
    "unsupported",
    "unreadable",
    "empty",
    "too_large_pdf",
    "too_large_epub",
    "upload_failed",
  ]),
});

const PickReply = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("picked"),
    ...PickedDocument.fields,
  }),
  Schema.Struct({ kind: Schema.Literal("cancelled") }),
  Failure,
]);

const UploadReply = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("stored"),
    storageId: Schema.String,
  }),
  Failure,
]);

export class DocumentImportError extends Schema.TaggedError<
  DocumentImportError,
  { readonly brand: unique symbol }
>()("Intake.DocumentImportError", {
  message: Schema.String,
}) {}

const messages: Record<(typeof Failure.Type)["code"], string> = {
  unavailable: "Files cannot be chosen right now. Try again.",
  unsupported: "Choose a PDF or EPUB file.",
  unreadable: "That file could not be read.",
  empty: "That file is empty.",
  too_large_pdf: "That file is over 60 MB, which is more than Lyrid can read.",
  too_large_epub: "That file is over 32 MB, which is more than Lyrid can read.",
  upload_failed: "The upload did not finish. Try again.",
};

interface DocumentModule {
  readonly pick: () => Promise<unknown>;
  readonly upload: (token: string, address: string) => Promise<unknown>;
  readonly discard: (token: string) => Promise<unknown>;
}

function isDocumentModule(value: unknown): value is DocumentModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "pick" in value &&
    typeof value.pick === "function" &&
    "upload" in value &&
    typeof value.upload === "function" &&
    "discard" in value &&
    typeof value.discard === "function"
  );
}

export const documentImport = Effect.gen(function* () {
  const device = yield* Native.Device;
  const native: unknown =
    device.os === "ios" ? device.module("LyridDocumentImport") : undefined;

  const call = <A>(
    run: (module: DocumentModule) => Promise<unknown>,
    result: Schema.ConstraintDecoder<A>,
    fallback: keyof typeof messages,
  ) => {
    const failed = new DocumentImportError({ message: messages[fallback] });
    return Effect.suspend(() =>
      isDocumentModule(native)
        ? Effect.tryPromise({
            try: () => run(native),
            catch: () => failed,
          }).pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(result)),
            Effect.mapError(() => failed),
          )
        : Effect.fail(failed),
    );
  };

  const refused = (code: keyof typeof messages) =>
    Effect.fail(new DocumentImportError({ message: messages[code] }));

  return {
    pick: call((module) => module.pick(), PickReply, "unavailable").pipe(
      Effect.filterOrElse(
        (reply) => reply.kind !== "error",
        (reply) => refused(reply.code),
      ),
    ),
    upload: (token: string, address: string) =>
      call(
        (module) => module.upload(token, address),
        UploadReply,
        "upload_failed",
      ).pipe(
        Effect.flatMap((reply) =>
          reply.kind === "error"
            ? refused(reply.code)
            : Effect.succeed(reply.storageId),
        ),
      ),
    discard: (token: string) =>
      call(
        (module) => module.discard(token),
        Schema.Unknown,
        "unavailable",
      ).pipe(Effect.ignore),
  };
});
