import {
  Clock,
  Context,
  Effect,
  Layer,
  type Redacted,
  Schema,
  type Scope,
  Stream,
} from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import {
  type HighlightInput,
  type HighlightReceipt,
  highlightReceiptSchema,
  type LinkReceipt,
  linkReceiptSchema,
  type PageMark,
  type PdfStart,
  type PdfStatus,
  pageMarksSchema,
  pdfStartSchema,
  pdfStatusSchema,
  pdfUploadUrlSchema,
  receiptSchema,
  type SavedPage,
  safeReadUrl,
  savedLookupSchema,
  strict,
} from "./contract";
import type { Delivery, Pending } from "./outbox";
import { type MarkColor, readingMarkSchema } from "./reading";

const DELIVERY_TIMEOUT = 20_000;
const LINK_TIMEOUT = 35_000;
const READER_TIMEOUT = 10_000;

export type Lookup =
  | { readonly kind: "found"; readonly page: SavedPage }
  | { readonly kind: "none" }
  | { readonly kind: "auth" }
  | { readonly kind: "failed" };

export type Undone =
  | "deleted"
  | "has_notes"
  | "has_share_link"
  | "missing"
  | "auth"
  | "failed";

export type MarksResult =
  | { readonly kind: "loaded"; readonly marks: readonly PageMark[] }
  | { readonly kind: "failed" | "auth" | "not_found" };

export type HighlightResult =
  | { readonly kind: "created"; readonly receipt: HighlightReceipt }
  | { readonly kind: "not_found" }
  | { readonly kind: "passage_not_found"; readonly message: string }
  | { readonly kind: "auth" }
  | { readonly kind: "failed"; readonly message: string };

export type LinkSaveResult =
  | { readonly kind: "saved"; readonly receipt: LinkReceipt }
  | { readonly kind: "invalid"; readonly message: string }
  | { readonly kind: "auth" }
  | { readonly kind: "failed"; readonly message: string };

export type PdfUploadUrlResult =
  | { readonly kind: "ok"; readonly uploadUrl: string }
  | { readonly kind: "too_large"; readonly message: string }
  | { readonly kind: "rate"; readonly message: string }
  | { readonly kind: "auth" }
  | { readonly kind: "failed"; readonly message: string };

export type PdfStartResult =
  | { readonly kind: "started"; readonly result: PdfStart }
  | { readonly kind: "auth" }
  | { readonly kind: "failed"; readonly message: string };

export type PdfStatusResult =
  | { readonly kind: "ok"; readonly status: PdfStatus }
  | { readonly kind: "missing" }
  | { readonly kind: "auth" }
  | { readonly kind: "failed" };

export interface ReaderConfig {
  readonly origin: string;
  readonly token: Redacted.Redacted<string>;
}

class NetworkUnavailable extends Schema.TaggedError<NetworkUnavailable>()(
  "Capture.NetworkUnavailable",
  {},
) {}

class InvalidReceipt extends Schema.TaggedError<InvalidReceipt>()(
  "Capture.InvalidReceipt",
  {},
) {}

const errorBodySchema = Schema.Struct({
  code: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.String),
});

export class CaptureDelivery extends Context.Service<
  CaptureDelivery,
  {
    readonly send: (
      item: Pending,
      config: ReaderConfig,
      now: number,
    ) => Effect.Effect<Delivery>;
    readonly lookup: (
      config: ReaderConfig,
      url: string,
    ) => Effect.Effect<Lookup>;
    readonly undo: (
      config: ReaderConfig,
      articleId: string,
    ) => Effect.Effect<Undone>;
    readonly marks: (
      config: ReaderConfig,
      articleId: string,
    ) => Effect.Effect<MarksResult>;
    readonly highlight: (
      config: ReaderConfig,
      articleId: string,
      input: HighlightInput,
    ) => Effect.Effect<HighlightResult>;
    readonly changeMark: (
      config: ReaderConfig,
      articleId: string,
      markId: string,
      color?: MarkColor,
    ) => Effect.Effect<"changed" | "failed" | "auth">;
    readonly undoHighlight: (
      config: ReaderConfig,
      articleId: string,
      highlightId: string,
    ) => Effect.Effect<Undone>;
    readonly saveLink: (
      config: ReaderConfig,
      externalId: string,
      url: string,
    ) => Effect.Effect<LinkSaveResult>;
    readonly pdfUploadUrl: (
      config: ReaderConfig,
      sha256: string,
      size: number,
    ) => Effect.Effect<PdfUploadUrlResult>;
    readonly startPdf: (
      config: ReaderConfig,
      input: {
        externalId: string;
        storageId: string;
        fileName: string;
        url?: string;
      },
    ) => Effect.Effect<PdfStartResult>;
    readonly pdfStatus: (
      config: ReaderConfig,
      importId: string,
    ) => Effect.Effect<PdfStatusResult>;
  }
>()("@lyrid/capture/Delivery") {
  static readonly layer = Layer.effect(
    CaptureDelivery,
    Effect.gen(function* () {
      const client = (yield* HttpClient.HttpClient).pipe(HttpClient.withScope);

      const errorMessage = (
        response: HttpClientResponse.HttpClientResponse,
        fallback: string,
      ) =>
        HttpClientResponse.schemaBodyJson(errorBodySchema)(response).pipe(
          Effect.map((body) => body.error || fallback),
          Effect.catch(() => Effect.succeed(fallback)),
        );

      const lookup = Effect.fn("CaptureDelivery.lookup")(function* (
        config: ReaderConfig,
        url: string,
      ): Effect.fn.Return<Lookup> {
        const exchange = Effect.gen(function* (): Effect.fn.Return<
          Lookup,
          NetworkUnavailable | InvalidReceipt,
          Scope.Scope
        > {
          const request = HttpClientRequest.get(
            `${config.origin}/api/v1/saved?url=${encodeURIComponent(url)}`,
          ).pipe(HttpClientRequest.bearerToken(config.token));
          const response = yield* client
            .execute(request)
            .pipe(Effect.mapError(() => new NetworkUnavailable()));
          if (response.status === 401 || response.status === 403)
            return { kind: "auth" };
          if (response.status !== 200) return { kind: "failed" };
          const body = yield* HttpClientResponse.schemaBodyJson(
            savedLookupSchema,
            strict,
          )(response).pipe(Effect.mapError(() => new InvalidReceipt()));
          return body.saved ? { kind: "found", page: body } : { kind: "none" };
        });
        return yield* exchange.pipe(
          Effect.scoped,
          Effect.timeout(READER_TIMEOUT),
          Effect.catchTags({
            "Capture.InvalidReceipt": () =>
              Effect.succeed<Lookup>({ kind: "failed" }),
            "Capture.NetworkUnavailable": () =>
              Effect.succeed<Lookup>({ kind: "failed" }),
            TimeoutError: () => Effect.succeed<Lookup>({ kind: "failed" }),
          }),
        );
      });

      const undo = Effect.fn("CaptureDelivery.undo")(function* (
        config: ReaderConfig,
        articleId: string,
      ): Effect.fn.Return<Undone> {
        const exchange = Effect.gen(function* (): Effect.fn.Return<
          Undone,
          NetworkUnavailable,
          Scope.Scope
        > {
          const request = HttpClientRequest.make("DELETE")(
            `${config.origin}/api/v1/articles/${encodeURIComponent(articleId)}`,
          ).pipe(HttpClientRequest.bearerToken(config.token));
          const response = yield* client
            .execute(request)
            .pipe(Effect.mapError(() => new NetworkUnavailable()));
          if (response.status === 401 || response.status === 403) return "auth";
          if (response.status === 200) return "deleted";
          if (response.status === 409) {
            const refusal = yield* HttpClientResponse.schemaBodyJson(
              errorBodySchema,
            )(response).pipe(Effect.orElseSucceed(() => ({ code: undefined })));
            return refusal.code === "has_share_link"
              ? "has_share_link"
              : "has_notes";
          }
          if (response.status === 404) return "missing";
          return "failed";
        });
        return yield* exchange.pipe(
          Effect.scoped,
          Effect.timeout(READER_TIMEOUT),
          Effect.catchTags({
            "Capture.NetworkUnavailable": () =>
              Effect.succeed<Undone>("failed"),
            TimeoutError: () => Effect.succeed<Undone>("failed"),
          }),
        );
      });

      const marks = Effect.fn("CaptureDelivery.marks")(function* (
        config: ReaderConfig,
        articleId: string,
      ): Effect.fn.Return<MarksResult> {
        const exchange = Effect.gen(function* (): Effect.fn.Return<
          MarksResult,
          NetworkUnavailable | InvalidReceipt,
          Scope.Scope
        > {
          const request = HttpClientRequest.get(
            `${config.origin}/api/v1/articles/${encodeURIComponent(articleId)}/highlights?anchors=1`,
          ).pipe(HttpClientRequest.bearerToken(config.token));
          const response = yield* client
            .execute(request)
            .pipe(Effect.mapError(() => new NetworkUnavailable()));
          if (response.status === 401 || response.status === 403)
            return { kind: "auth" };
          if (response.status === 404) return { kind: "not_found" };
          if (response.status !== 200) return { kind: "failed" };
          const result = yield* HttpClientResponse.schemaBodyJson(
            pageMarksSchema,
            strict,
          )(response).pipe(Effect.mapError(() => new InvalidReceipt()));
          if (result.articleId !== articleId)
            return yield* new InvalidReceipt();
          return { kind: "loaded", marks: result.highlights };
        });
        return yield* exchange.pipe(
          Effect.scoped,
          Effect.timeout(READER_TIMEOUT),
          Effect.catch(() => Effect.succeed<MarksResult>({ kind: "failed" })),
        );
      });

      const highlight = Effect.fn("CaptureDelivery.highlight")(function* (
        config: ReaderConfig,
        articleId: string,
        input: HighlightInput,
      ): Effect.fn.Return<HighlightResult> {
        const exchange = Effect.gen(function* (): Effect.fn.Return<
          HighlightResult,
          NetworkUnavailable | InvalidReceipt,
          Scope.Scope
        > {
          const request = HttpClientRequest.post(
            `${config.origin}/api/v1/articles/${encodeURIComponent(articleId)}/${input.note === undefined ? "highlights" : "notes"}`,
          ).pipe(
            HttpClientRequest.bearerToken(config.token),
            HttpClientRequest.bodyText(
              JSON.stringify(input),
              "application/json",
            ),
          );
          const response = yield* client
            .execute(request)
            .pipe(Effect.mapError(() => new NetworkUnavailable()));
          if (response.status === 401 || response.status === 403)
            return { kind: "auth" };
          if (response.status === 404) return { kind: "not_found" };
          if (response.status === 422) {
            const message = yield* errorMessage(
              response,
              "That passage isn't in the saved article text.",
            );
            return { kind: "passage_not_found", message };
          }
          if (response.status !== 200 && response.status !== 201) {
            const message = yield* errorMessage(
              response,
              input.note
                ? "Couldn't save your note."
                : "Couldn't save that highlight.",
            );
            return { kind: "failed", message };
          }
          const receipt = yield* HttpClientResponse.schemaBodyJson(
            highlightReceiptSchema,
            strict,
          )(response).pipe(Effect.mapError(() => new InvalidReceipt()));
          if (
            !safeReadUrl(receipt, config.origin) ||
            receipt.articleId !== articleId ||
            receipt.text !== input.text.replace(/\s+/g, " ").trim() ||
            Boolean(input.note) !== Boolean(receipt.noteId) ||
            (input.highlightId && receipt.id !== input.highlightId)
          )
            return yield* new InvalidReceipt();
          return { kind: "created", receipt };
        });
        return yield* exchange.pipe(
          Effect.scoped,
          Effect.timeout(READER_TIMEOUT),
          Effect.catchTags({
            "Capture.InvalidReceipt": () =>
              Effect.succeed<HighlightResult>({
                kind: "failed",
                message: "Unexpected reply from Lyrid.",
              }),
            "Capture.NetworkUnavailable": () =>
              Effect.succeed<HighlightResult>({
                kind: "failed",
                message: "The reader could not be reached.",
              }),
            TimeoutError: () =>
              Effect.succeed<HighlightResult>({
                kind: "failed",
                message: "The reader timed out.",
              }),
          }),
        );
      });

      const changeMark = Effect.fn("CaptureDelivery.changeMark")(function* (
        config: ReaderConfig,
        articleId: string,
        markId: string,
        color?: MarkColor,
      ) {
        const exchange = Effect.gen(function* () {
          let request = HttpClientRequest.make(color ? "PATCH" : "DELETE")(
            `${config.origin}/api/v1/articles/${encodeURIComponent(articleId)}/reading-marks/${encodeURIComponent(markId)}`,
          ).pipe(HttpClientRequest.bearerToken(config.token));
          if (color)
            request = request.pipe(
              HttpClientRequest.bodyText(
                JSON.stringify({ color }),
                "application/json",
              ),
            );
          const response = yield* client.execute(request);
          if (response.status === 401 || response.status === 403)
            return "auth" as const;
          if (response.status !== 200) return "failed" as const;
          if (color) {
            const mark =
              yield* HttpClientResponse.schemaBodyJson(readingMarkSchema)(
                response,
              );
            if (mark.id !== markId || mark.color !== color)
              return "failed" as const;
          } else
            yield* HttpClientResponse.schemaBodyJson(
              Schema.Struct({ deleted: Schema.Literal(true) }),
            )(response);
          return "changed" as const;
        });
        return yield* exchange.pipe(
          Effect.scoped,
          Effect.timeout(READER_TIMEOUT),
          Effect.catch(() => Effect.succeed("failed" as const)),
        );
      });

      const undoHighlight = Effect.fn("CaptureDelivery.undoHighlight")(
        function* (
          config: ReaderConfig,
          articleId: string,
          highlightId: string,
        ): Effect.fn.Return<Undone> {
          const exchange = Effect.gen(function* (): Effect.fn.Return<
            Undone,
            NetworkUnavailable,
            Scope.Scope
          > {
            const request = HttpClientRequest.make("DELETE")(
              `${config.origin}/api/v1/articles/${encodeURIComponent(articleId)}/highlights/${encodeURIComponent(highlightId)}`,
            ).pipe(HttpClientRequest.bearerToken(config.token));
            const response = yield* client
              .execute(request)
              .pipe(Effect.mapError(() => new NetworkUnavailable()));
            if (response.status === 401 || response.status === 403)
              return "auth";
            if (response.status === 200) return "deleted";
            if (response.status === 404) return "missing";
            return "failed";
          });
          return yield* exchange.pipe(
            Effect.scoped,
            Effect.timeout(READER_TIMEOUT),
            Effect.catchTags({
              "Capture.NetworkUnavailable": () =>
                Effect.succeed<Undone>("failed"),
              TimeoutError: () => Effect.succeed<Undone>("failed"),
            }),
          );
        },
      );

      const saveLink = Effect.fn("CaptureDelivery.saveLink")(function* (
        config: ReaderConfig,
        externalId: string,
        url: string,
      ): Effect.fn.Return<LinkSaveResult> {
        const exchange = Effect.gen(function* (): Effect.fn.Return<
          LinkSaveResult,
          NetworkUnavailable | InvalidReceipt,
          Scope.Scope
        > {
          const request = HttpClientRequest.post(
            `${config.origin}/api/v1/links`,
          ).pipe(
            HttpClientRequest.bearerToken(config.token),
            HttpClientRequest.bodyText(
              JSON.stringify({ externalId, url }),
              "application/json",
            ),
          );
          const response = yield* client
            .execute(request)
            .pipe(Effect.mapError(() => new NetworkUnavailable()));
          if (response.status === 401 || response.status === 403)
            return { kind: "auth" };
          if (response.status === 400 || response.status === 413) {
            const message = yield* errorMessage(
              response,
              "This link can't be saved directly.",
            );
            return { kind: "invalid", message };
          }
          if (response.status !== 200 && response.status !== 201) {
            const message = yield* errorMessage(
              response,
              "Couldn't save that link.",
            );
            return { kind: "failed", message };
          }
          const receipt = yield* HttpClientResponse.schemaBodyJson(
            linkReceiptSchema,
            strict,
          )(response).pipe(Effect.mapError(() => new InvalidReceipt()));
          if (!safeReadUrl(receipt, config.origin))
            return yield* new InvalidReceipt();
          return { kind: "saved", receipt };
        });
        return yield* exchange.pipe(
          Effect.scoped,
          Effect.timeout(LINK_TIMEOUT),
          Effect.catchTags({
            "Capture.InvalidReceipt": () =>
              Effect.succeed<LinkSaveResult>({
                kind: "failed",
                message: "Unexpected reply from Lyrid.",
              }),
            "Capture.NetworkUnavailable": () =>
              Effect.succeed<LinkSaveResult>({
                kind: "failed",
                message: "The reader could not be reached.",
              }),
            TimeoutError: () =>
              Effect.succeed<LinkSaveResult>({
                kind: "failed",
                message: "The reader timed out reading that link.",
              }),
          }),
        );
      });

      const pdfUploadUrl = Effect.fn("CaptureDelivery.pdfUploadUrl")(function* (
        config: ReaderConfig,
        sha256: string,
        size: number,
      ): Effect.fn.Return<PdfUploadUrlResult> {
        const exchange = Effect.gen(function* (): Effect.fn.Return<
          PdfUploadUrlResult,
          NetworkUnavailable | InvalidReceipt,
          Scope.Scope
        > {
          const request = HttpClientRequest.post(
            `${config.origin}/api/v1/pdfs/upload-url`,
          ).pipe(
            HttpClientRequest.bearerToken(config.token),
            HttpClientRequest.bodyText(
              JSON.stringify({ sha256, size }),
              "application/json",
            ),
          );
          const response = yield* client
            .execute(request)
            .pipe(Effect.mapError(() => new NetworkUnavailable()));
          if (response.status === 401 || response.status === 403)
            return { kind: "auth" };
          if (response.status === 413) {
            const message = yield* errorMessage(
              response,
              "That PDF is over 60 MB, which is more than Lyrid can read.",
            );
            return { kind: "too_large", message };
          }
          if (response.status === 429) {
            const message = yield* errorMessage(
              response,
              "Too many PDF imports right now. Try again shortly.",
            );
            return { kind: "rate", message };
          }
          if (response.status !== 200) {
            const message = yield* errorMessage(
              response,
              "Couldn't start the PDF upload.",
            );
            return { kind: "failed", message };
          }
          const body = yield* HttpClientResponse.schemaBodyJson(
            pdfUploadUrlSchema,
            strict,
          )(response).pipe(Effect.mapError(() => new InvalidReceipt()));
          return { kind: "ok", uploadUrl: body.uploadUrl };
        });
        return yield* exchange.pipe(
          Effect.scoped,
          Effect.timeout(READER_TIMEOUT),
          Effect.catchTags({
            "Capture.InvalidReceipt": () =>
              Effect.succeed<PdfUploadUrlResult>({
                kind: "failed",
                message: "Unexpected upload reply from Lyrid.",
              }),
            "Capture.NetworkUnavailable": () =>
              Effect.succeed<PdfUploadUrlResult>({
                kind: "failed",
                message: "The reader could not be reached.",
              }),
            TimeoutError: () =>
              Effect.succeed<PdfUploadUrlResult>({
                kind: "failed",
                message: "The reader timed out.",
              }),
          }),
        );
      });

      const startPdf = Effect.fn("CaptureDelivery.startPdf")(function* (
        config: ReaderConfig,
        input: {
          externalId: string;
          storageId: string;
          fileName: string;
          url?: string;
        },
      ): Effect.fn.Return<PdfStartResult> {
        const exchange = Effect.gen(function* (): Effect.fn.Return<
          PdfStartResult,
          NetworkUnavailable | InvalidReceipt,
          Scope.Scope
        > {
          const request = HttpClientRequest.post(
            `${config.origin}/api/v1/pdfs`,
          ).pipe(
            HttpClientRequest.bearerToken(config.token),
            HttpClientRequest.bodyText(
              JSON.stringify(input),
              "application/json",
            ),
          );
          const response = yield* client
            .execute(request)
            .pipe(Effect.mapError(() => new NetworkUnavailable()));
          if (response.status === 401 || response.status === 403)
            return { kind: "auth" };
          if (response.status !== 200 && response.status !== 202) {
            const message = yield* errorMessage(
              response,
              "Couldn't import this PDF.",
            );
            return { kind: "failed", message };
          }
          const result = yield* HttpClientResponse.schemaBodyJson(
            pdfStartSchema,
            strict,
          )(response).pipe(Effect.mapError(() => new InvalidReceipt()));
          if (result.status === "ready" && !safeReadUrl(result, config.origin))
            return yield* new InvalidReceipt();
          return { kind: "started", result };
        });
        return yield* exchange.pipe(
          Effect.scoped,
          Effect.timeout(READER_TIMEOUT),
          Effect.catchTags({
            "Capture.InvalidReceipt": () =>
              Effect.succeed<PdfStartResult>({
                kind: "failed",
                message: "Unexpected reply from Lyrid.",
              }),
            "Capture.NetworkUnavailable": () =>
              Effect.succeed<PdfStartResult>({
                kind: "failed",
                message: "The reader could not be reached.",
              }),
            TimeoutError: () =>
              Effect.succeed<PdfStartResult>({
                kind: "failed",
                message: "The reader timed out.",
              }),
          }),
        );
      });

      const pdfStatus = Effect.fn("CaptureDelivery.pdfStatus")(function* (
        config: ReaderConfig,
        importId: string,
      ): Effect.fn.Return<PdfStatusResult> {
        const exchange = Effect.gen(function* (): Effect.fn.Return<
          PdfStatusResult,
          NetworkUnavailable | InvalidReceipt,
          Scope.Scope
        > {
          const request = HttpClientRequest.get(
            `${config.origin}/api/v1/pdfs/${encodeURIComponent(importId)}`,
          ).pipe(HttpClientRequest.bearerToken(config.token));
          const response = yield* client
            .execute(request)
            .pipe(Effect.mapError(() => new NetworkUnavailable()));
          if (response.status === 401 || response.status === 403)
            return { kind: "auth" };
          if (response.status === 404) return { kind: "missing" };
          if (response.status !== 200) return { kind: "failed" };
          const status = yield* HttpClientResponse.schemaBodyJson(
            pdfStatusSchema,
            strict,
          )(response).pipe(Effect.mapError(() => new InvalidReceipt()));
          if (
            status.articleId &&
            status.readUrl &&
            !safeReadUrl(
              { articleId: status.articleId, readUrl: status.readUrl },
              config.origin,
            )
          ) {
            return yield* new InvalidReceipt();
          }
          return { kind: "ok", status };
        });
        return yield* exchange.pipe(
          Effect.scoped,
          Effect.timeout(READER_TIMEOUT),
          Effect.catchTags({
            "Capture.InvalidReceipt": () =>
              Effect.succeed<PdfStatusResult>({ kind: "failed" }),
            "Capture.NetworkUnavailable": () =>
              Effect.succeed<PdfStatusResult>({ kind: "failed" }),
            TimeoutError: () =>
              Effect.succeed<PdfStatusResult>({ kind: "failed" }),
          }),
        );
      });

      const send = Effect.fn("CaptureDelivery.send")(function* (
        item: Pending,
        config: ReaderConfig,
        now: number,
      ): Effect.fn.Return<Delivery> {
        const nextAt =
          now + Math.min(3_600_000, 60_000 * 2 ** (item.attempts - 1));
        const request = HttpClientRequest.post(
          `${config.origin}/api/v1/articles`,
        ).pipe(
          HttpClientRequest.bearerToken(config.token),
          HttpClientRequest.bodyText(
            JSON.stringify(item.article),
            "application/json",
          ),
        );
        const exchange = Effect.gen(function* (): Effect.fn.Return<
          Delivery,
          NetworkUnavailable | InvalidReceipt,
          Scope.Scope
        > {
          const response = yield* client
            .execute(request)
            .pipe(Effect.mapError(() => new NetworkUnavailable()));
          if (response.status === 401 || response.status === 403)
            return { kind: "blocked", problem: "auth" };
          if (response.status === 429) {
            const received = yield* Clock.currentTimeMillis;
            const retry = response.headers["retry-after"] ?? "";
            const seconds = /^\d+$/.test(retry)
              ? Number(retry) * 1000
              : Number.NaN;
            const date = Date.parse(retry);
            let deadline = received + (nextAt - now);
            if (Number.isSafeInteger(seconds) && seconds >= 0) {
              if (!Number.isSafeInteger(received + seconds))
                return yield* new InvalidReceipt();
              deadline = Math.max(deadline, received + seconds);
            } else if (Number.isFinite(date)) {
              deadline = Math.max(deadline, date);
            }
            return { kind: "retry", problem: "rate", nextAt: deadline };
          }
          if (response.status === 408 || response.status >= 500)
            return { kind: "retry", problem: "network", nextAt };
          if (response.status !== 200 && response.status !== 201)
            return { kind: "blocked", problem: "rejected" };

          const bytes = new Uint8Array(8192);
          let size = 0;
          yield* response.stream.pipe(
            Stream.mapError((error) =>
              error.reason._tag === "EmptyBodyError"
                ? new InvalidReceipt()
                : new NetworkUnavailable(),
            ),
            Stream.runForEach((chunk) => {
              if (size + chunk.byteLength > bytes.byteLength)
                return Effect.fail(new InvalidReceipt());
              bytes.set(chunk, size);
              size += chunk.byteLength;
              return Effect.void;
            }),
          );
          const receipt = yield* Schema.decodeUnknownEffect(
            Schema.fromJsonString(receiptSchema),
          )(new TextDecoder().decode(bytes.subarray(0, size)), strict).pipe(
            Effect.mapError(() => new InvalidReceipt()),
          );
          if (!safeReadUrl(receipt, config.origin))
            return yield* new InvalidReceipt();
          return { kind: "saved", receipt };
        });
        return yield* exchange.pipe(
          Effect.scoped,
          Effect.timeout(DELIVERY_TIMEOUT),
          Effect.catchTags({
            "Capture.InvalidReceipt": () =>
              Effect.succeed<Delivery>({
                kind: "blocked",
                problem: "response",
              }),
            "Capture.NetworkUnavailable": () =>
              Effect.succeed<Delivery>({
                kind: "retry",
                problem: "network",
                nextAt,
              }),
            TimeoutError: () =>
              Effect.succeed<Delivery>({
                kind: "retry",
                problem: "network",
                nextAt,
              }),
          }),
        );
      });
      return CaptureDelivery.of({
        send,
        lookup,
        undo,
        marks,
        highlight,
        changeMark,
        undoHighlight,
        saveLink,
        pdfUploadUrl,
        startPdf,
        pdfStatus,
      });
    }),
  );
}
