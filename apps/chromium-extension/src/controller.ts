import {
  articleSchema,
  type HighlightReceipt,
  type LinkReceipt,
  type PdfStart,
  type PdfStatus,
  parseReaderOrigin,
  type SavedPage,
  strict,
} from "@marginalia/capture/contract";
import { CaptureDelivery } from "@marginalia/capture/delivery";
import {
  beginAttempt,
  eligible,
  enqueue,
  finishAttempt,
  type Item,
  MAX_ITEMS,
} from "@marginalia/capture/outbox";
import { Clock, Context, Effect, Layer, Schema, Semaphore } from "effect";
import {
  CaptureIdentity,
  type IdentityUnavailable,
  type PermissionUnavailable,
  ReaderPermission,
} from "./authority";
import { type Command, commandSchema, type Reply } from "./protocol";
import {
  CaptureStorage,
  type StorageUnavailable,
  type StorageUnreadable,
  tokenSchema,
} from "./storage";
import { view } from "./view";

class CommandRefused extends Schema.TaggedError<CommandRefused>()(
  "Capture.CommandRefused",
  { message: Schema.String },
) {}

type CommandError =
  | CommandRefused
  | StorageUnavailable
  | StorageUnreadable
  | IdentityUnavailable
  | PermissionUnavailable;

function appendSavedReceipt(
  items: readonly Item[],
  entry: Extract<Item, { kind: "saved" }>,
): { items: Item[]; retained: boolean } {
  const withoutSame = items.filter(
    (item) => !(item.kind === "saved" && item.externalId === entry.externalId),
  );
  if (withoutSame.length < MAX_ITEMS)
    return { items: [...withoutSame, entry], retained: true };
  const dropIndex = withoutSame.findIndex((item) => item.kind === "saved");
  if (dropIndex < 0) return { items: [...withoutSame], retained: false };
  return {
    items: [
      ...withoutSame.slice(0, dropIndex),
      ...withoutSame.slice(dropIndex + 1),
      entry,
    ],
    retained: true,
  };
}

export class Controller extends Context.Service<
  Controller,
  {
    readonly execute: (command: Command) => Effect.Effect<Reply, CommandError>;
  }
>()("@marginalia/capture/Controller") {
  static readonly layer = Layer.effect(
    Controller,
    Effect.gen(function* () {
      const storage = yield* CaptureStorage;
      const permission = yield* ReaderPermission;
      const identity = yield* CaptureIdentity;
      const delivery = yield* CaptureDelivery;
      const serial = yield* Semaphore.make(1);

      const execute = Effect.fn("Capture.execute")(function* (
        command: Command,
      ): Effect.fn.Return<Reply, CommandError> {
        let state = yield* storage.read();
        if (
          state.config &&
          state.config.binding !==
            (yield* identity.binding(state.config.origin, state.config.token))
        ) {
          return yield* new CommandRefused({
            message:
              "Stored credentials do not match their capture binding. No captures were changed.",
          });
        }
        let ok = true;
        let message = "";
        let saved: SavedPage | null | undefined;
        let undone: "removed" | "kept" | "failed" | undefined;
        let highlight: HighlightReceipt | undefined;
        let link: LinkReceipt | undefined;
        let uploadUrl: string | undefined;
        let pdfStart: PdfStart | undefined;
        let pdfStatus: PdfStatus | undefined;
        let itemId: string | undefined;
        let reason: string | undefined;
        let dirty = false;

        switch (command.type) {
          case "status":
            break;
          case "configure": {
            const origin = parseReaderOrigin(command.origin);
            if (
              !origin ||
              !Schema.is(Schema.Redacted(tokenSchema))(command.token)
            ) {
              return yield* new CommandRefused({
                message:
                  "Use an HTTPS reader origin and a personal mrg_ token. No paths or credentials in the URL.",
              });
            }
            if (!(yield* permission.contains(origin))) {
              return yield* new CommandRefused({
                message: "Allow access to this reader origin first.",
              });
            }
            const binding = yield* identity.binding(origin, command.token);
            state = {
              ...state,
              config: { origin, token: command.token, binding },
              authBlocked: false,
              blockedUntil: 0,
            };
            dirty = true;
            message =
              "Settings saved. Older captures remain bound to their original credentials.";
            break;
          }
          case "enqueue": {
            if (!state.config || state.config.binding !== command.binding) {
              return yield* new CommandRefused({
                message:
                  "Settings changed during extraction. Capture again for the intended reader.",
              });
            }
            const id = yield* identity.next();
            const article = yield* Schema.decodeUnknownEffect(articleSchema)(
              {
                ...command.page,
                externalId: `marginalia:chromium:${id}`,
              },
              strict,
            ).pipe(
              Effect.mapError(
                () =>
                  new CommandRefused({
                    message:
                      "Extracted article exceeds the 2 MB request limit.",
                  }),
              ),
            );
            const next = enqueue(state.items, article, command.binding);
            if (!next.ok) {
              return yield* new CommandRefused({
                message:
                  "Outbox full (20 items or 6 MB). Remove items before capturing again. This page was not queued.",
              });
            }
            state = { ...state, items: next.items };
            dirty = true;
            itemId = article.externalId;
            message = "Queued locally. Not yet saved to the reader.";
            break;
          }
          case "lookup": {
            const config = state.config;
            if (!config) {
              return yield* new CommandRefused({
                message: "Connect Marginalia to check your library.",
              });
            }
            if (!(yield* permission.contains(config.origin))) {
              return yield* new CommandRefused({
                message: "Allow access to this reader first.",
              });
            }
            const result = yield* delivery.lookup(config, command.url);
            if (result.kind === "auth") {
              state = { ...state, authBlocked: true };
              dirty = true;
              message =
                "Marginalia refused the saved token. Sign in again from the extension's settings.";
            } else if (result.kind === "failed") {
              message = "The reader could not be reached.";
            } else {
              saved = result.kind === "found" ? result.page : null;
            }
            break;
          }
          case "highlight": {
            const config = state.config;
            if (!config) {
              return yield* new CommandRefused({
                message: "Connect Marginalia to highlight passages.",
              });
            }
            if (
              command.binding !== undefined &&
              config.binding !== command.binding
            ) {
              return yield* new CommandRefused({
                message:
                  "Reader settings changed during capture. Highlight again for the current reader.",
              });
            }
            if (!(yield* permission.contains(config.origin))) {
              return yield* new CommandRefused({
                message: "Allow access to this reader first.",
              });
            }
            const keyId = yield* identity.next();
            const result = yield* delivery.highlight(
              config,
              command.articleId,
              {
                text: command.text,
                kind: "highlight",
                ...(command.prefix ? { prefix: command.prefix } : {}),
                ...(command.suffix ? { suffix: command.suffix } : {}),
                clientKey: `marginalia:chromium:${keyId}`,
              },
            );
            if (result.kind === "auth") {
              state = { ...state, authBlocked: true };
              dirty = true;
              ok = false;
              reason = "auth";
              message =
                "Marginalia refused the saved token. Sign in again from the extension's settings.";
            } else if (result.kind === "passage_not_found") {
              ok = false;
              reason = "passage_not_found";
              message = result.message;
            } else if (result.kind === "not_found") {
              ok = false;
              reason = "not_found";
              message = "That article is no longer in your library.";
            } else if (result.kind === "failed") {
              ok = false;
              reason = "failed";
              message = result.message;
            } else {
              highlight = result.receipt;
              message = "Highlight saved.";
            }
            break;
          }
          case "undoHighlight": {
            const config = state.config;
            if (!config) {
              message = "Connect Marginalia first.";
              undone = "failed";
              break;
            }
            if (
              command.binding !== undefined &&
              config.binding !== command.binding
            ) {
              message =
                "This highlight belongs to different reader settings, so it can't be undone here.";
              undone = "kept";
              break;
            }
            if (!(yield* permission.contains(config.origin))) {
              message = "Allow access to this reader first.";
              undone = "failed";
              break;
            }
            const result = yield* delivery.undoHighlight(
              config,
              command.articleId,
              command.highlightId,
            );
            if (result === "deleted" || result === "missing") {
              message = "Highlight removed.";
              undone = "removed";
            } else if (result === "auth") {
              state = { ...state, authBlocked: true };
              dirty = true;
              message =
                "Marginalia refused the saved token. Sign in again, then undo.";
              undone = "failed";
            } else {
              message =
                "Couldn't reach the reader. The highlight is still there.";
              undone = "failed";
            }
            break;
          }
          case "saveLink": {
            const config = state.config;
            if (!config) {
              return yield* new CommandRefused({
                message: "Connect Marginalia to save links.",
              });
            }
            if (
              command.binding !== undefined &&
              config.binding !== command.binding
            ) {
              return yield* new CommandRefused({
                message:
                  "Reader settings changed during capture. Save the link again for the current reader.",
              });
            }
            if (!(yield* permission.contains(config.origin))) {
              return yield* new CommandRefused({
                message: "Allow access to this reader first.",
              });
            }
            const id = yield* identity.next();
            const externalId = `marginalia:chromium:${id}`;
            const result = yield* delivery.saveLink(
              config,
              externalId,
              command.url,
            );
            if (result.kind === "auth") {
              state = { ...state, authBlocked: true };
              dirty = true;
              ok = false;
              reason = "auth";
              message =
                "Marginalia refused the saved token. Sign in again from the extension's settings.";
            } else if (result.kind === "invalid") {
              ok = false;
              reason = "invalid";
              message = result.message;
            } else if (result.kind === "failed") {
              ok = false;
              reason = "failed";
              message = result.message;
            } else {
              link = result.receipt;
              if (result.receipt.created) {
                const updated = appendSavedReceipt(state.items, {
                  kind: "saved",
                  externalId,
                  title: result.receipt.title,
                  binding: config.binding,
                  receipt: {
                    articleId: result.receipt.articleId,
                    readUrl: result.receipt.readUrl,
                    created: true,
                  },
                });
                state = { ...state, items: updated.items };
                dirty = updated.retained;
                if (updated.retained) itemId = externalId;
              }
              message = result.receipt.needsText
                ? "Link saved without text."
                : "Link saved.";
            }
            break;
          }
          case "pdfUploadUrl": {
            const config = state.config;
            if (!config) {
              return yield* new CommandRefused({
                message: "Connect Marginalia to save PDFs.",
              });
            }
            if (
              command.binding !== undefined &&
              config.binding !== command.binding
            ) {
              return yield* new CommandRefused({
                message:
                  "Reader settings changed during capture. Save the PDF again for the current reader.",
              });
            }
            if (!(yield* permission.contains(config.origin))) {
              return yield* new CommandRefused({
                message: "Allow access to this reader first.",
              });
            }
            const result = yield* delivery.pdfUploadUrl(
              config,
              command.sha256,
              command.size,
            );
            if (result.kind === "auth") {
              state = { ...state, authBlocked: true };
              dirty = true;
              ok = false;
              reason = "auth";
              message =
                "Marginalia refused the saved token. Sign in again from the extension's settings.";
            } else if (result.kind === "too_large" || result.kind === "rate") {
              ok = false;
              reason = result.kind;
              message = result.message;
            } else if (result.kind === "failed") {
              ok = false;
              reason = "failed";
              message = result.message;
            } else {
              uploadUrl = result.uploadUrl;
            }
            break;
          }
          case "startPdf": {
            const config = state.config;
            if (!config) {
              return yield* new CommandRefused({
                message: "Connect Marginalia to save PDFs.",
              });
            }
            if (
              command.binding !== undefined &&
              config.binding !== command.binding
            ) {
              return yield* new CommandRefused({
                message:
                  "Reader settings changed during capture. Save the PDF again for the current reader.",
              });
            }
            if (!(yield* permission.contains(config.origin))) {
              return yield* new CommandRefused({
                message: "Allow access to this reader first.",
              });
            }
            const id = yield* identity.next();
            const externalId = `marginalia:chromium:${id}`;
            const result = yield* delivery.startPdf(config, {
              externalId,
              storageId: command.storageId,
              fileName: command.fileName,
              ...(command.url ? { url: command.url } : {}),
            });
            if (result.kind === "auth") {
              state = { ...state, authBlocked: true };
              dirty = true;
              ok = false;
              reason = "auth";
              message =
                "Marginalia refused the saved token. Sign in again from the extension's settings.";
            } else if (result.kind === "failed") {
              ok = false;
              reason = "failed";
              message = result.message;
            } else {
              pdfStart = result.result;
              itemId = externalId;
            }
            break;
          }
          case "pdfStatus": {
            const config = state.config;
            if (!config) {
              return yield* new CommandRefused({
                message: "Connect Marginalia to check PDF imports.",
              });
            }
            if (
              command.binding !== undefined &&
              config.binding !== command.binding
            ) {
              return yield* new CommandRefused({
                message:
                  "Reader settings changed during capture. Check this PDF in your original reader.",
              });
            }
            if (!(yield* permission.contains(config.origin))) {
              return yield* new CommandRefused({
                message: "Allow access to this reader first.",
              });
            }
            const result = yield* delivery.pdfStatus(config, command.importId);
            if (result.kind === "auth") {
              state = { ...state, authBlocked: true };
              dirty = true;
              ok = false;
              reason = "auth";
              message =
                "Marginalia refused the saved token. Sign in again from the extension's settings.";
            } else if (result.kind === "missing") {
              ok = false;
              reason = "missing";
              message = "That PDF import could not be found.";
            } else if (result.kind === "failed") {
              ok = false;
              reason = "failed";
              message = "The reader could not be reached.";
            } else {
              pdfStatus = result.status;
              if (
                result.status.status === "ready" &&
                result.status.created !== false &&
                result.status.articleId &&
                result.status.readUrl &&
                command.externalId
              ) {
                const updated = appendSavedReceipt(state.items, {
                  kind: "saved",
                  externalId: command.externalId,
                  title: result.status.title ?? "PDF",
                  binding: config.binding,
                  receipt: {
                    articleId: result.status.articleId,
                    readUrl: result.status.readUrl,
                    created: true,
                  },
                });
                state = { ...state, items: updated.items };
                dirty = updated.retained;
                if (updated.retained) itemId = command.externalId;
              }
            }
            break;
          }
          case "undo": {
            const config = state.config;
            const item = state.items.find(
              (value) =>
                (value.kind === "pending"
                  ? value.article.externalId
                  : value.externalId) === command.id,
            );
            if (!item) {
              message = "Nothing to undo.";
              undone = "removed";
              break;
            }
            if (!config || item.binding !== config.binding) {
              message =
                "This save belongs to different reader settings, so it can't be undone here.";
              undone = "kept";
              break;
            }
            if (item.kind === "pending") {
              const remove = () => {
                state = {
                  ...state,
                  items: state.items.filter((value) => value !== item),
                };
                dirty = true;
              };
              if (!item.article.url) {
                remove();
                message = "Removed from the queue. It had no web address.";
                undone = "removed";
                break;
              }
              const found = yield* delivery.lookup(config, item.article.url);
              if (found.kind === "none") {
                remove();
                message =
                  "Removed from the queue. It never reached your library.";
                undone = "removed";
                break;
              }
              if (found.kind === "auth") {
                state = { ...state, authBlocked: true };
                dirty = true;
                message =
                  "Marginalia refused the saved token. Sign in again, then undo.";
                undone = "failed";
                break;
              }
              if (found.kind === "failed") {
                message =
                  "Couldn't check your library. The queued save is still here.";
                undone = "failed";
                break;
              }
              const result = yield* delivery.undo(config, found.page.articleId);
              if (result === "deleted" || result === "missing") {
                remove();
                message = "Removed from your library.";
                undone = "removed";
              } else if (result === "has_notes") {
                message =
                  "You've written on this article, so it stays in your library.";
                undone = "kept";
              } else if (result === "auth") {
                state = { ...state, authBlocked: true };
                dirty = true;
                message =
                  "Marginalia refused the saved token. Sign in again, then undo.";
                undone = "failed";
              } else {
                message =
                  "Couldn't reach the reader. The article may still be there.";
                undone = "failed";
              }
              break;
            }
            const result = yield* delivery.undo(config, item.receipt.articleId);
            if (result === "deleted" || result === "missing") {
              state = {
                ...state,
                items: state.items.filter((value) => value !== item),
              };
              dirty = true;
              message = "Removed from your library.";
              undone = "removed";
            } else if (result === "has_notes") {
              message =
                "You've written on this article, so it stays in your library.";
              undone = "kept";
            } else if (result === "auth") {
              state = { ...state, authBlocked: true };
              dirty = true;
              message =
                "Marginalia refused the saved token. Sign in again, then undo.";
              undone = "failed";
            } else {
              message =
                "Couldn't reach the reader. The article is still there.";
              undone = "failed";
            }
            break;
          }
          case "retry": {
            state = {
              ...state,
              items: state.items.map((item) => {
                if (
                  item.kind !== "pending" ||
                  item.article.externalId !== command.id ||
                  item.binding !== state.config?.binding
                )
                  return item;
                return { ...item, attempts: 0, problem: "none", nextAt: 0 };
              }),
            };
            dirty = true;
            message = "Retry requested with the original payload and identity.";
            break;
          }
          case "remove":
            state = {
              ...state,
              items: state.items.filter(
                (item) =>
                  (item.kind === "pending"
                    ? item.article.externalId
                    : item.externalId) !== command.id,
              ),
            };
            dirty = true;
            message =
              "Local item removed. This does not delete a server article.";
            break;
          case "clear":
            state = { ...state, items: [] };
            dirty = true;
            message = "Local captures cleared. Server articles are unchanged.";
            break;
          case "disconnect":
            state = { ...state, config: null, authBlocked: false };
            dirty = true;
            message =
              "Token removed. Pending captures remain local and cannot send without the original credentials.";
            break;
          case "pump": {
            const config = state.config;
            const now = yield* Clock.currentTimeMillis;
            if (!config || state.authBlocked || state.blockedUntil > now) break;
            if (!(yield* permission.contains(config.origin))) break;
            const index = state.items.findIndex(
              (item) =>
                eligible(item, config.binding, now) &&
                (command.id === undefined ||
                  (item.kind === "pending" &&
                    item.article.externalId === command.id)),
            );
            const item = state.items[index];
            if (!item || item.kind !== "pending") break;
            const attempt = beginAttempt(item, now);
            state = {
              ...state,
              items: state.items.map((value, i) =>
                i === index ? attempt : value,
              ),
            };
            yield* storage.write(state).pipe(Effect.uninterruptible);
            const result = yield* delivery.send(
              attempt,
              config,
              yield* Clock.currentTimeMillis,
            );
            state = {
              ...state,
              items: state.items.map((value, i) =>
                i === index ? finishAttempt(attempt, result) : value,
              ),
            };
            if (result.kind === "blocked" && result.problem === "auth")
              state = { ...state, authBlocked: true };
            if (result.kind === "retry" && result.problem === "rate")
              state = { ...state, blockedUntil: result.nextAt };
            dirty = true;
            break;
          }
        }
        if (dirty) yield* storage.write(state).pipe(Effect.uninterruptible);
        return {
          ok,
          message,
          view: view(state),
          ...(saved !== undefined ? { saved } : {}),
          ...(undone !== undefined ? { undo: undone } : {}),
          ...(highlight !== undefined ? { highlight } : {}),
          ...(link !== undefined ? { link } : {}),
          ...(uploadUrl !== undefined ? { uploadUrl } : {}),
          ...(pdfStart !== undefined ? { pdfStart } : {}),
          ...(pdfStatus !== undefined ? { pdfStatus } : {}),
          ...(itemId !== undefined ? { itemId } : {}),
          ...(reason !== undefined ? { reason } : {}),
        };
      }, serial.withPermit);

      return Controller.of({ execute });
    }),
  );
}

export const execute = Effect.fn("Capture.command")(
  function* (
    input: unknown,
  ): Effect.fn.Return<Reply, CommandError, Controller> {
    const command = yield* Schema.decodeUnknownEffect(commandSchema)(
      input,
      strict,
    ).pipe(
      Effect.mapError(
        () => new CommandRefused({ message: "Invalid extension command." }),
      ),
    );
    const controller = yield* Controller;
    return yield* controller.execute(command);
  },
  Effect.catchTags({
    "Capture.CommandRefused": (error) =>
      Effect.succeed<Reply>({ ok: false, message: error.message }),
    "Capture.StorageUnreadable": () =>
      Effect.succeed<Reply>({
        ok: false,
        message:
          "Local storage is unreadable. No captures were changed. Export or inspect extension storage before resetting it.",
      }),
    "Capture.StorageUnavailable": () => operationFailed,
    "Capture.PermissionUnavailable": () => operationFailed,
    "Capture.IdentityUnavailable": () => operationFailed,
  }),
);

const operationFailed = Effect.succeed<Reply>({
  ok: false,
  message:
    "Extension storage or permission operation failed. No success was confirmed. Reopen to inspect retained captures.",
});
