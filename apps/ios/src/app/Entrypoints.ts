import { Native, NativeRouter } from "@effect/ui-native";
import { Linking } from "@effect/ui-native/kit";
import { Effect, Option, Queue, Schema, Stream } from "effect";
import { Command, Router, Subscription } from "effect/ui";
import { AccountApi } from "../account/AccountApi";
import { findOffers, type Offer } from "../features/desk/deskData";
import { DocumentUpload } from "../library/DocumentUpload";
import { ReadingLibrary } from "../library/ReadingLibrary";
import { StoryId } from "../story/SwiftPrimitives";
import { securedUrl, parseDeepLink, DeepLink } from "./DeepLinks";
import { GuestReadingHost } from "./GuestReadingHost";
import { AppRoute } from "./Routes";
import { startSpotlight } from "./Spotlight";

const ENTRY_MODULE = "LyridEntrypoints";
const ENTRY_EVENT = "lyridEntry";
const PREFIXES = ["lyrid-effect://"];

export const Entry = Schema.Union([
  Schema.TaggedStruct("Link", { link: DeepLink }),
  Schema.TaggedStruct("Document", {}),
]);
export type Entry = typeof Entry.Type;

const NativeEntry = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("url"), url: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("document") }),
]);
type NativeEntry = typeof NativeEntry.Type;

const NativeInitialReply = Schema.Struct({
  entries: Schema.Array(NativeEntry),
});

const decodeNativeEntry = Schema.decodeUnknownOption(NativeEntry);
const decodeNativeInitial = Schema.decodeUnknownOption(NativeInitialReply);

interface EntryModule {
  readonly initial: () => Promise<unknown>;
  readonly addListener?: (event: string) => void;
  readonly removeListeners?: (count: number) => void;
}

function isEntryModule(value: unknown): value is EntryModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "initial" in value &&
    typeof value.initial === "function"
  );
}

function routed(url: string): boolean {
  const path = Option.getOrUndefined(NativeRouter.pathOf(PREFIXES, url));
  return path !== undefined && Option.isSome(AppRoute.resolve(path));
}

function entryFromURL(url: string): Option.Option<Entry> {
  if (routed(url)) return Option.none();
  const link = parseDeepLink(url);
  return link === null
    ? Option.none()
    : Option.some<Entry>({ _tag: "Link", link });
}

function entryFromNative(entry: NativeEntry): Option.Option<Entry> {
  if (entry.kind === "document") {
    return Option.some<Entry>({ _tag: "Document" });
  }
  return entryFromURL(entry.url);
}

const readInitial = Effect.gen(function* () {
  const link = yield* Linking.initialURL.pipe(
    Effect.orElseSucceed(() => Option.none<string>()),
  );
  const urls: Array<Entry> = [];
  if (Option.isSome(link)) {
    const entry = entryFromURL(link.value);
    if (Option.isSome(entry)) urls.push(entry.value);
  }
  const device = yield* Native.Device;
  yield* startSpotlight(device);
  const native: unknown =
    device.os === "ios" ? device.module(ENTRY_MODULE) : undefined;
  if (isEntryModule(native)) {
    const raw = yield* Effect.tryPromise({
      try: () => native.initial(),
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));
    const reply = decodeNativeInitial(raw);
    if (Option.isSome(reply)) {
      for (const item of reply.value.entries) {
        const entry = entryFromNative(item);
        if (Option.isSome(entry)) urls.push(entry.value);
      }
    }
  }
  return urls;
});

const nativeEntries = Stream.callback<NativeEntry>((queue) =>
  Native.Device.use((device) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        if (device.os !== "ios") return () => {};
        const raw: unknown = device.module(ENTRY_MODULE);
        const entryModule = isEntryModule(raw) ? raw : undefined;
        entryModule?.addListener?.(ENTRY_EVENT);
        const off = device.on(ENTRY_EVENT, (payload: unknown) => {
          const decoded = decodeNativeEntry(payload);
          if (Option.isSome(decoded)) Queue.offerUnsafe(queue, decoded.value);
        });
        return () => {
          off();
          entryModule?.removeListeners?.(1);
        };
      }),
      (cleanup) => Effect.sync(cleanup),
    ),
  ),
);

const warmEntries = Stream.merge(
  Linking.urls.pipe(Stream.map((url): NativeEntry => ({ kind: "url", url }))),
  nativeEntries,
).pipe(
  Stream.flatMap((raw) => {
    const entry = entryFromNative(raw);
    return Option.isSome(entry) ? Stream.succeed(entry.value) : Stream.empty;
  }),
);

const entries = Stream.concat(
  Stream.fromEffect(readInitial).pipe(Stream.flatMap(Stream.fromIterable)),
  warmEntries,
);

export function entrySubscription<Msg>(
  map: (entry: Entry) => Msg,
): Subscription.Subscription<Msg> {
  return Subscription.make("app-entrypoints", entries.pipe(Stream.map(map)));
}

const runtimeRoute = (minutes?: 5 | 10 | 20 | 30) =>
  minutes === undefined
    ? AppRoute.Runtime()
    : AppRoute.Runtime({ search: { minutes } });

const articleFromOffer = (offer: Offer) =>
  offer.articleId === null
    ? null
    : AppRoute.Article({
        params: { articleId: offer.articleId },
        ...(offer.unit === undefined ? {} : { search: { unit: offer.unit } }),
      });

const articleFromLink = (
  link: Extract<DeepLink, { readonly _tag: "Article" }>,
) => {
  const search = {
    ...(link.unit === undefined ? {} : { unit: link.unit }),
    ...(link.paragraph === undefined ? {} : { paragraph: link.paragraph }),
    ...(link.quote === undefined ? {} : { quote: link.quote }),
    ...(link.note === undefined ? {} : { note: link.note }),
    ...(link.answer === undefined ? {} : { answer: link.answer }),
  };
  return AppRoute.Article({
    params: { articleId: link.articleId },
    ...(Object.keys(search).length === 0 ? {} : { search }),
  });
};

type RouteValue = typeof AppRoute.Type;

export class ApplyEntry extends Command.Service<ApplyEntry>()(
  "App.applyEntry",
  {
    args: { entry: Entry },
    success: Schema.Void,
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const router = yield* Router.Router;
      const api = yield* AccountApi;
      const library = yield* ReadingLibrary;
      const guest = yield* GuestReadingHost;
      const uploads = yield* DocumentUpload;

      const currentRoute = Router.currentRoute(AppRoute).pipe(
        Effect.provideService(Router.Router, router),
      );

      const backToRoot = Effect.gen(function* () {
        for (
          let remaining = router.location().index;
          remaining > 0;
          remaining -= 1
        ) {
          yield* router.back;
        }
      });

      const resetTo = (route: RouteValue) =>
        backToRoot.pipe(Effect.andThen(router.replace(route)));

      const onDesk = (route: RouteValue) =>
        Effect.gen(function* () {
          yield* backToRoot;
          const current = yield* currentRoute;
          if (current._tag !== "Runtime") {
            yield* router.replace(AppRoute.Runtime());
          }
          yield* router.push(route);
        });

      const openGuest = (storyId: StoryId) =>
        Effect.gen(function* () {
          yield* backToRoot;
          yield* guest.select(storyId);
          const current = yield* currentRoute;
          if (current._tag !== "GuestLibrary") {
            yield* router.replace(AppRoute.GuestLibrary());
          }
          yield* router.push(AppRoute.GuestReader());
        });

      const currentArticle = currentRoute.pipe(
        Effect.map((route) => {
          switch (route._tag) {
            case "Article":
            case "ArticleAsk":
            case "ArticleMargin":
            case "ArticleReflect":
            case "ArticleShare":
            case "ArticleListen":
              return route.params.articleId;
            case "Runtime":
            case "Build":
            case "Server":
            case "SignIn":
            case "GuestLibrary":
            case "GuestReader":
            case "Shelves":
            case "Downloads":
            case "AddLink":
            case "Ask":
            case "Notes":
            case "Note":
            case "Ideas":
            case "Bible":
            case "StudyHelp":
            case "ReadingRoom":
            case "Dictionary":
            case "Display":
            case "Sources":
            case "Settings":
              return null;
          }
        }),
      );

      const resumeOffer = findOffers({
        time: null,
        topic: "",
        scope: "articles",
      }).pipe(
        Effect.provideService(AccountApi, api),
        Effect.orElseSucceed((): ReadonlyArray<Offer> => []),
        Effect.map((offers) => offers[0] ?? null),
      );

      const apply = (link: DeepLink) =>
        Effect.gen(function* () {
          switch (link._tag) {
            case "Resume": {
              const offer = yield* resumeOffer;
              const route = offer === null ? null : articleFromOffer(offer);
              if (route === null) yield* resetTo(runtimeRoute());
              else yield* onDesk(route);
              return;
            }
            case "Listen": {
              const id =
                link.articleId ??
                (yield* currentArticle) ??
                (yield* resumeOffer.pipe(
                  Effect.map((offer) => offer?.articleId ?? null),
                ));
              if (id === null) yield* resetTo(runtimeRoute());
              else
                yield* onDesk(
                  AppRoute.ArticleListen({ params: { articleId: id } }),
                );
              return;
            }
            case "Desk":
              yield* resetTo(runtimeRoute(link.minutes));
              return;
            case "Pdf": {
              const status = yield* api.start;
              if (status === "no_server") {
                yield* resetTo(AppRoute.Server());
                return;
              }
              if (status === "signed_out") {
                yield* resetTo(AppRoute.SignIn());
                return;
              }
              yield* resetTo(runtimeRoute());
              yield* uploads.choose;
              return;
            }
            case "Saved": {
              const target = securedUrl(link.url);
              const snapshot = yield* library.list.pipe(
                Effect.orElseSucceed(() => null),
              );
              const story = snapshot?.stories.find(
                (item) =>
                  item.url !== undefined && securedUrl(item.url) === target,
              );
              if (story === undefined) yield* resetTo(runtimeRoute());
              else yield* openGuest(story.id);
              return;
            }
            case "Article": {
              const snapshot = yield* library.list.pipe(
                Effect.orElseSucceed(() => null),
              );
              const local = snapshot?.stories.find(
                (story) =>
                  story.id.toLowerCase() === link.articleId.toLowerCase(),
              );
              if (local === undefined) yield* onDesk(articleFromLink(link));
              else yield* openGuest(local.id);
              return;
            }
          }
        });

      return ({ entry }: { readonly entry: Entry }) =>
        (entry._tag === "Document"
          ? resetTo(runtimeRoute()).pipe(Effect.andThen(uploads.choose))
          : apply(entry.link)
        ).pipe(Effect.ignoreCause);
    }),
  );
}
