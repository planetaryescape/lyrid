import { httpUrlSchema, strict } from "@marginalia/capture/contract";
import { CaptureDelivery } from "@marginalia/capture/delivery";
import { Effect, Layer, ManagedRuntime, Result, Schema } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { identityLayer, permissionLayer, storageLayer } from "./chromium";
import { Controller, execute } from "./controller";
import { extractionMessage, type Reply } from "./protocol";

const httpLayer = FetchHttpClient.layer.pipe(
  Layer.provide([
    Layer.succeed(FetchHttpClient.RequestInit, {
      redirect: "error",
      credentials: "omit",
      referrerPolicy: "no-referrer",
    }),
    Layer.succeed(HttpClient.TracerPropagationEnabled, false),
  ]),
);
const runtime = ManagedRuntime.make(
  Controller.layer.pipe(
    Layer.provide([
      storageLayer,
      permissionLayer,
      identityLayer,
      CaptureDelivery.layer.pipe(Layer.provide(httpLayer)),
    ]),
  ),
);

class PageUnavailable extends Schema.TaggedError<PageUnavailable>()(
  "Capture.PageUnavailable",
  {},
) {}

const captures = new Map<
  number,
  { url: string; resolve: (value: unknown) => void }
>();

const capture = Effect.gen(function* (): Effect.fn.Return<
  Reply,
  PageUnavailable,
  Controller
> {
  const status = yield* execute({ type: "status" });
  if (!status.ok || !status.view?.binding)
    return { ok: false, message: "Configure the reader and token first." };
  const tabs = yield* Effect.tryPromise({
    try: () => chrome.tabs.query({ active: true, currentWindow: true }),
    catch: () => new PageUnavailable(),
  });
  const tab = tabs[0];
  const url = Schema.decodeUnknownResult(httpUrlSchema)(tab?.url);
  if (!tab?.id || Result.isFailure(url)) {
    return {
      ok: false,
      message:
        "Open an HTTP(S) article first. Browser-internal pages cannot be captured.",
    };
  }
  const tabId = tab.id;
  if (captures.has(tabId))
    return { ok: false, message: "This tab is already being extracted." };
  const binding = status.view.binding;
  const extracted = yield* Effect.callback<unknown, PageUnavailable>(
    (resume) => {
      captures.set(tabId, {
        url: url.success,
        resolve: (value) =>
          resume(
            Effect.tryPromise({
              try: () => script,
              catch: () => new PageUnavailable(),
            }).pipe(Effect.as(value)),
          ),
      });
      const script = chrome.scripting.executeScript({
        target: { tabId },
        files: ["extract.js"],
      });
      script.catch(() => resume(Effect.fail(new PageUnavailable())));
    },
  ).pipe(
    Effect.timeout(15_000),
    Effect.ensuring(
      Effect.sync(() => {
        captures.delete(tabId);
      }),
    ),
    Effect.catchTag("TimeoutError", () =>
      Effect.succeed({ type: "extractionFailed" }),
    ),
  );
  const result = Schema.decodeUnknownResult(extractionMessage)(
    extracted,
    strict,
  );
  if (Result.isFailure(result) || result.success.type !== "extracted") {
    return {
      ok: false,
      message:
        "Could not extract readable article text. Nothing was queued. Try the article page rather than a feed, PDF or restricted page.",
    };
  }
  return yield* execute({
    type: "enqueue",
    page: result.success.page,
    binding,
  });
}).pipe(
  Effect.catchTag("Capture.PageUnavailable", () =>
    Effect.succeed<Reply>({
      ok: false,
      message: "This page could not be accessed. Nothing was queued.",
    }),
  ),
);

function run<A>(effect: Effect.Effect<A, never, Controller>) {
  return runtime.runPromise(effect);
}

chrome.runtime.onMessage.addListener((input: unknown, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;
  if (sender.tab && sender.url !== chrome.runtime.getURL("popup.html")) {
    const pending =
      sender.tab.id === undefined ? undefined : captures.get(sender.tab.id);
    const message = Schema.decodeUnknownResult(extractionMessage)(
      input,
      strict,
    );
    if (
      pending &&
      sender.frameId === 0 &&
      sender.url === pending.url &&
      Result.isSuccess(message) &&
      (message.success.type === "extractionFailed" ||
        message.success.page.url === pending.url)
    ) {
      pending.resolve(message.success);
      sendResponse({ ok: true });
    }
    return false;
  }
  if (sender.url !== chrome.runtime.getURL("popup.html")) return false;
  const action = Schema.decodeUnknownResult(
    Schema.Struct({ type: Schema.String }),
  )(input);
  if (Result.isFailure(action)) return false;
  run(action.success.type === "capture" ? capture : execute(input)).then(
    sendResponse,
    () =>
      sendResponse({
        ok: false,
        message:
          "Extension operation failed. Reopen to check the local outbox.",
      }),
  );
  return true;
});

const recover = Effect.gen(function* () {
  yield* Effect.tryPromise({
    try: () => chrome.alarms.create("outbox", { periodInMinutes: 1 }),
    catch: () => new PageUnavailable(),
  });
  return yield* execute({ type: "pump" });
}).pipe(
  Effect.catchTag("Capture.PageUnavailable", () =>
    Effect.succeed<Reply>({
      ok: false,
      message: "Recovery alarm could not be created.",
    }),
  ),
);

function wake() {
  run(recover).then(
    (reply) => {
      if (!reply.ok) console.warn("Capture recovery did not confirm success.");
    },
    () =>
      console.warn(
        "Capture recovery failed. Retained captures can be inspected in the popup.",
      ),
  );
}
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "outbox") wake();
});
chrome.runtime.onStartup.addListener(wake);
chrome.runtime.onInstalled.addListener(wake);
