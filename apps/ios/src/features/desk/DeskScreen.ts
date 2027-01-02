import { Native } from "@effect/ui-native";
import { Effect, Layer, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { AccountApi, AccountStatus } from "../../account/AccountApi";
import { AppRoute } from "../../app/Routes";
import { Downloads } from "../../downloads/Downloads";
import { UploadStage } from "../../library/DocumentUpload";
import {
  ChooseFile,
  uploading,
  uploadStatus,
  watchUpload,
} from "../library/ImportFileButton";
import { type BarItem, type MenuItem, nativeButtons } from "../../ui/native";
import {
  filledButton,
  hairline,
  loading,
  problem,
  quietButton,
  screenScroll,
  searchField,
  text,
  title,
  topBar,
  edgeScreen,
} from "../../ui/pieces";
import { theme } from "../../ui/theme";
import { type } from "../../ui/type";
import {
  downloadedOffers,
  findOffers,
  Import,
  Minutes,
  Offer,
  Preferences,
  Revisit,
  Scope,
  scopeLabels,
} from "./deskData";
import {
  importCard,
  linkCard,
  offerCard,
  revisitCard,
  timeChoices,
} from "./deskViews";

const isScope = Schema.is(Scope);

const Message = UiSchema.TaggedEnum({
  Started: { status: AccountStatus },
  Found: { offers: Schema.Array(Offer) },
  FindFailed: { message: Schema.String },
  ImportLoaded: { item: Schema.NullOr(Import) },
  ImportSaved: {},
  ImportDismissed: {},
  ImportFailed: { message: Schema.String },
  PreferencesLoaded: { enabled: Schema.Boolean, scope: Scope },
  ScopeFailed: { previous: Scope },
  SavedLoaded: { articleId: Schema.String, saved: Schema.Boolean },
  SaveFailed: { message: Schema.String },
  PassageOpened: { articleId: Schema.String },
  OpenFailed: { message: Schema.String },
  TimeChosen: { minutes: Minutes },
  MinuteInvoked: { minutes: Minutes },
  AnyLength: {},
  QueryChanged: { query: Schema.String },
  Another: {},
  Previous: {},
  Read: {},
  ToggleSave: {},
  ReadImport: {},
  SaveImport: {},
  DismissImport: {},
  MenuChosen: { item: Schema.String },
  Uploaded: { stage: UploadStage },
  Chosen: {},
  OpenUpload: { articleId: Schema.String },
  DownloadsFound: { offers: Schema.Array(Offer), locked: Schema.Boolean },
  Unlock: {},
  RevisitLoaded: { revisit: Schema.NullOr(Revisit) },
  ReadRevisit: {},
  SnoozeRevisit: {},
  Reviewed: { articleId: Schema.NullOr(Schema.String) },
  ReadLink: {},
  KeepLink: {},
  LinkKept: { articleId: Schema.String, read: Schema.Boolean },
  LinkNeedsText: { articleId: Schema.String },
  AddText: {},
  LinkFailed: { message: Schema.String },
  Synced: { notice: Schema.String },
  Retry: {},
  Resumed: {},
  Done: {},
});

class Start extends Command.Service<Start>()("Desk.start", {
  success: Message.cases.Started,
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) => () =>
        Effect.map(api.start, (status) => Message.Started({ status })),
    ),
  );
}

class Find extends Command.Service<Find>()("Desk.find", {
  args: { time: Schema.NullOr(Minutes), topic: Schema.String, scope: Scope },
  success: Schema.Union([Message.cases.Found, Message.cases.FindFailed]),
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) => (request) =>
        Effect.sleep(request.topic === "" ? 0 : 250).pipe(
          Effect.andThen(findOffers(request)),
          Effect.provideService(AccountApi, api),
          Effect.match({
            onSuccess: (offers) => Message.Found({ offers }),
            onFailure: ({ message }) => Message.FindFailed({ message }),
          }),
        ),
    ),
  );
}

class LoadImport extends Command.Service<LoadImport>()("Desk.import", {
  success: Message.cases.ImportLoaded,
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) => () =>
        api.query("documentImports:latest", {}, Schema.NullOr(Import)).pipe(
          Effect.orElseSucceed(() => null),
          Effect.map((item) => Message.ImportLoaded({ item })),
        ),
    ),
  );
}

class SaveImport extends Command.Service<SaveImport>()("Desk.saveImport", {
  args: { articleId: Schema.String },
  success: Schema.Union([
    Message.cases.ImportSaved,
    Message.cases.ImportFailed,
  ]),
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ articleId }) =>
          api
            .mutation("savedArticles:save", { articleId }, Schema.Unknown)
            .pipe(
              Effect.match({
                onSuccess: () => Message.ImportSaved(),
                onFailure: ({ message }) => Message.ImportFailed({ message }),
              }),
            ),
    ),
  );
}

class DismissImport extends Command.Service<DismissImport>()("Desk.dismiss", {
  args: { importId: Schema.String },
  success: Schema.Union([
    Message.cases.ImportDismissed,
    Message.cases.ImportFailed,
  ]),
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ importId }) =>
          api
            .mutation("documentImports:dismiss", { importId }, Schema.Unknown)
            .pipe(
              Effect.match({
                onSuccess: () => Message.ImportDismissed(),
                onFailure: ({ message }) => Message.ImportFailed({ message }),
              }),
            ),
    ),
  );
}

class LoadPreferences extends Command.Service<LoadPreferences>()(
  "Desk.preferences",
  {
    success: Message.cases.PreferencesLoaded,
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) => () =>
        api.query("bible:preferences", {}, Preferences).pipe(
          Effect.orElseSucceed(() => ({ enabled: false, scope: "articles" })),
          Effect.map(({ enabled, scope }) =>
            Message.PreferencesLoaded({
              enabled,
              scope: enabled && isScope(scope) ? scope : "articles",
            }),
          ),
        ),
    ),
  );
}

class SaveScope extends Command.Service<SaveScope>()("Desk.scope", {
  args: { scope: Scope, previous: Scope },
  success: Schema.Union([Message.cases.Done, Message.cases.ScopeFailed]),
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ scope, previous }) =>
          api.mutation("bible:setPreferences", { scope }, Schema.Unknown).pipe(
            Effect.match({
              onSuccess: () => Message.Done(),
              onFailure: () => Message.ScopeFailed({ previous }),
            }),
          ),
    ),
  );
}

class CheckSaved extends Command.Service<CheckSaved>()("Desk.isSaved", {
  args: { articleId: Schema.String },
  success: Schema.Union([Message.cases.SavedLoaded, Message.cases.Done]),
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ articleId }) =>
          api
            .query("savedArticles:isSaved", { articleId }, Schema.Boolean)
            .pipe(
              Effect.match({
                onSuccess: (saved) => Message.SavedLoaded({ articleId, saved }),
                onFailure: () => Message.Done(),
              }),
            ),
    ),
  );
}

class Save extends Command.Service<Save>()("Desk.save", {
  args: { articleId: Schema.String, saved: Schema.Boolean },
  success: Schema.Union([Message.cases.SavedLoaded, Message.cases.SaveFailed]),
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ articleId, saved }) =>
          api
            .mutation(
              saved ? "savedArticles:save" : "savedArticles:unsave",
              { articleId },
              Schema.Unknown,
            )
            .pipe(
              Effect.match({
                onSuccess: () => Message.SavedLoaded({ articleId, saved }),
                onFailure: ({ message }) => Message.SaveFailed({ message }),
              }),
            ),
    ),
  );
}

class OpenPassage extends Command.Service<OpenPassage>()("Desk.passage", {
  args: { reference: Schema.String },
  success: Schema.Union([
    Message.cases.PassageOpened,
    Message.cases.OpenFailed,
  ]),
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ reference }) =>
          api
            .action("actions/bible:openReading", { reference }, Schema.String)
            .pipe(
              Effect.match({
                onSuccess: (articleId) => Message.PassageOpened({ articleId }),
                onFailure: ({ message }) => Message.OpenFailed({ message }),
              }),
            ),
    ),
  );
}

const onDevice = Effect.catchCause(() =>
  Effect.succeed(Message.DownloadsFound({ offers: [], locked: false })),
);

class FindDownloads extends Command.Service<FindDownloads>()("Desk.downloads", {
  args: {
    time: Schema.NullOr(Minutes),
    topic: Schema.String,
    scope: Scope,
    unlock: Schema.Boolean,
  },
  success: Message.cases.DownloadsFound,
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Downloads,
      (downloads) =>
        ({ time, topic, scope, unlock }) =>
          Effect.gen(function* () {
            if (unlock) yield* Effect.ignore(downloads.unlock);
            const found = yield* downloadedOffers({ time, topic, scope });
            return Message.DownloadsFound(found);
          }).pipe(Effect.provideService(Downloads, downloads), onDevice),
    ),
  );
}

class LoadRevisit extends Command.Service<LoadRevisit>()("Desk.revisit", {
  success: Message.cases.RevisitLoaded,
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) => () =>
        api
          .query("lovedArticles:getDueForReview", {}, Schema.Array(Revisit))
          .pipe(
            Effect.map((due) => due[0] ?? null),
            Effect.orElseSucceed(() => null),
            Effect.map((revisit) => Message.RevisitLoaded({ revisit })),
          ),
    ),
  );
}

class Review extends Command.Service<Review>()("Desk.review", {
  args: { articleId: Schema.String, read: Schema.Boolean },
  success: Schema.Union([Message.cases.Reviewed, Message.cases.OpenFailed]),
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ articleId, read }) =>
          api
            .mutation(
              read ? "lovedArticles:advanceReview" : "lovedArticles:snooze",
              { articleId },
              Schema.Unknown,
            )
            .pipe(
              Effect.match({
                onSuccess: () =>
                  Message.Reviewed({ articleId: read ? articleId : null }),
                onFailure: ({ message }) => Message.OpenFailed({ message }),
              }),
            ),
    ),
  );
}

const Added = Schema.Struct({
  articleId: Schema.String,
  needsText: Schema.optionalKey(Schema.Boolean),
});

class AddPasted extends Command.Service<AddPasted>()("Desk.link", {
  args: { url: Schema.String, read: Schema.Boolean },
  success: Schema.Union([
    Message.cases.LinkKept,
    Message.cases.LinkNeedsText,
    Message.cases.LinkFailed,
  ]),
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ url, read }) =>
          Effect.gen(function* () {
            const { articleId, needsText } = yield* api.action(
              "actions/addArticleByUrl:add",
              { url },
              Added,
            );
            if (needsText === true) return Message.LinkNeedsText({ articleId });
            if (!read) {
              yield* api.mutation(
                "savedArticles:save",
                { articleId },
                Schema.Unknown,
              );
            }
            return Message.LinkKept({ articleId, read });
          }).pipe(
            Effect.catch(({ message }) =>
              Effect.succeed(Message.LinkFailed({ message })),
            ),
          ),
    ),
  );
}

const UNCHECKED = "Lyrid couldn’t check the notes on this device.";

class SyncChanges extends Command.Service<SyncChanges>()("Desk.sync", {
  success: Message.cases.Synced,
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Downloads,
      (downloads) => () =>
        Effect.gen(function* () {
          const listing = yield* downloads.listing;
          if (listing._tag === "Locked")
            return Message.Synced({ notice: UNCHECKED });
          const waiting =
            listing._tag === "Ready" &&
            listing.items.some((item) => item.unsent);
          return Message.Synced({
            notice: waiting
              ? "Some notes are only on this device. Open their article to send them."
              : "Everything is synced.",
          });
        }).pipe(
          Effect.catchCause(() =>
            Effect.succeed(Message.Synced({ notice: UNCHECKED })),
          ),
        ),
    ),
  );
}

const Model = Schema.Struct({
  status: Schema.NullOr(AccountStatus),
  time: Schema.NullOr(Minutes),
  query: Schema.String,
  scope: Scope,
  sources: Schema.Boolean,
  offers: Schema.Array(Offer),
  index: Schema.Int,
  finding: Schema.Boolean,
  findProblem: Schema.NullOr(Schema.String),
  actionProblem: Schema.NullOr(Schema.String),
  opening: Schema.Boolean,
  saved: Schema.Record(Schema.String, Schema.Boolean),
  saving: Schema.Boolean,
  incoming: Schema.NullOr(Import),
  incomingSaved: Schema.Boolean,
  incomingBusy: Schema.Boolean,
  locked: Schema.Boolean,
  revisit: Schema.NullOr(Revisit),
  reviewing: Schema.Boolean,
  linkBusy: Schema.Boolean,
  linkProblem: Schema.NullOr(Schema.String),
  needsTextFor: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String),
  upload: UploadStage,
  quiet: Schema.Boolean,
});
type Model = typeof Model.Type;

const initialModel: Model = {
  status: null,
  time: null,
  query: "",
  scope: "articles",
  sources: false,
  offers: [],
  index: 0,
  finding: false,
  findProblem: null,
  actionProblem: null,
  opening: false,
  saved: {},
  saving: false,
  incoming: null,
  incomingSaved: false,
  incomingBusy: false,
  locked: false,
  revisit: null,
  reviewing: false,
  linkBusy: false,
  linkProblem: null,
  needsTextFor: null,
  notice: null,
  upload: UploadStage.Idle(),
  quiet: false,
};

const search = (model: Model, changes: Partial<Model>) => {
  const next = { ...model, ...changes };
  return {
    changes: {
      ...changes,
      offers: [],
      index: 0,
      finding: true,
      findProblem: null,
      actionProblem: null,
      opening: false,
      revisit: null,
      reviewing: false,
      linkProblem: null,
      needsTextFor: null,
      notice: null,
    },
    command: Find.make({
      time: next.time,
      topic: next.query.trim(),
      scope: next.scope,
    }),
  };
};

const routes = {
  room: AppRoute.ReadingRoom(),
  bible: AppRoute.Bible(),
  sources: AppRoute.Sources(),
  dictionary: AppRoute.Dictionary(),
  settings: AppRoute.Settings(),
  downloads: AppRoute.Downloads(),
  device: AppRoute.GuestLibrary(),
  ask: AppRoute.Ask(),
  signIn: AppRoute.SignIn(),
  server: AppRoute.Server(),
  add: AppRoute.AddLink({ search: {} }),
};
const isRoute = (item: string): item is keyof typeof routes =>
  Object.hasOwn(routes, item);

const go = (route: Parameters<typeof Router.push<typeof AppRoute>>[1]) =>
  Router.push(AppRoute, route).pipe(Command.asNoop);

const article = (articleId: string, unit?: number) =>
  go(
    AppRoute.Article({
      params: { articleId },
      ...(unit === undefined ? {} : { search: { unit } }),
    }),
  );

function accountMenu(status: AccountStatus | null): ReadonlyArray<MenuItem> {
  const account: ReadonlyArray<MenuItem> =
    status === "signed_in"
      ? [
          { id: "room", title: "Reading room", symbol: "chart.bar" },
          { id: "bible", title: "Bible", symbol: "book.closed" },
          { id: "sources", title: "Sources", symbol: "newspaper" },
          {
            id: "sync",
            title: "Sync changes",
            symbol: "arrow.triangle.2.circlepath",
          },
          { id: "ask", title: "Ask your library", symbol: "text.bubble" },
        ]
      : [
          status === "no_server"
            ? {
                id: "server",
                title: "Connect your account",
                symbol: "person.crop.circle",
              }
            : { id: "signIn", title: "Sign in", symbol: "person.crop.circle" },
        ];
  return [
    ...account,
    {
      id: "dictionary",
      title: "Device dictionary",
      symbol: "character.book.closed",
    },
    { id: "settings", title: "Settings", symbol: "gearshape" },
    { id: "downloads", title: "Downloads", symbol: "arrow.down.circle" },
    { id: "device", title: "On this device", symbol: "iphone" },
  ];
}

const addMenu: BarItem = {
  id: "add-menu",
  symbol: "plus",
  label: "Add",
  menu: [
    {
      items: [
        { id: "pdf", title: "Open PDF or EPUB", symbol: "doc.richtext" },
        { id: "add", title: "Add link or text", symbol: "plus" },
      ],
    },
  ],
};

const today = () =>
  new Date().toLocaleDateString(undefined, {
    weekday: "long",
    day: "numeric",
    month: "long",
  });

const local = (model: Model, changes: Partial<Model>, unlock = false) => {
  const next = { ...model, ...changes };
  return FindDownloads.make({
    time: next.time,
    topic: isLink(next.query) ? "" : next.query.trim(),
    scope: next.scope,
    unlock,
  });
};

const isLink = (query: string) => /^https?:\/\/\S+$/i.test(query.trim());

const DeskView = Native.component({
  name: "DeskView",
  props: Schema.Struct({
    active: Schema.Boolean,
    minutes: Schema.optionalKey(Minutes),
  }),
  model: Model,
  message: Message,
  restore: false,
}).make({
  init: ($) =>
    $.set({ ...initialModel, time: $.props.minutes ?? null }).run(
      Start.make({}),
    ),
  onPropsChange: (props, previous) => {
    if (props.active && !previous.active) return Message.Resumed();
    if (props.minutes !== undefined && props.minutes !== previous.minutes) {
      return Message.MinuteInvoked({ minutes: props.minutes });
    }
    return undefined;
  },
  update: {
    Started: ($, { status }) => {
      if (status !== "signed_in") {
        const next = {
          ...initialModel,
          status,
          query: $.model.query,
          time: $.model.time,
          scope: $.model.scope,
        };
        return $.set(next).run(local(next, {}));
      }
      if ($.model.quiet && $.model.status === "signed_in") {
        const next = $.evolve({ status, quiet: false });
        return isLink($.model.query)
          ? next.run(LoadImport.make({}), LoadPreferences.make({}))
          : next.run(
              search($.model, { status }).command,
              LoadImport.make({}),
              LoadPreferences.make({}),
            );
      }
      const { changes, command } = search($.model, { status, quiet: false });
      return $.evolve(changes).run(
        command,
        LoadImport.make({}),
        LoadPreferences.make({}),
      );
    },
    Found: ($, { offers }) => {
      const first = offers[0]?.articleId;
      const found = $.evolve({ offers, index: 0, finding: false });
      const resting = $.model.time === null && $.model.query.trim() === "";
      if (first == null) {
        return resting && $.model.scope !== "bible"
          ? found.run(LoadRevisit.make({}))
          : found;
      }
      const checked = CheckSaved.make({ articleId: first });
      return resting && offers[0]?.role !== "resume"
        ? found.run(checked, LoadRevisit.make({}))
        : found.run(checked);
    },
    FindFailed: ($, { message }) =>
      $.evolve({ finding: false, findProblem: message }).run(
        local($.model, {}),
      ),
    DownloadsFound: ($, { offers, locked }) =>
      $.model.status === "signed_in" && $.model.findProblem === null
        ? $
        : $.evolve({ offers, locked, index: 0, finding: false }),
    Unlock: ($) => $.run(local($.model, {}, true)),
    RevisitLoaded: ($, { revisit }) => $.evolve({ revisit }),
    ReadRevisit: ($) =>
      $.model.revisit === null || $.model.reviewing
        ? $
        : $.evolve({ reviewing: true, actionProblem: null }).run(
            Review.make({ articleId: $.model.revisit.articleId, read: true }),
          ),
    SnoozeRevisit: ($) =>
      $.model.revisit === null || $.model.reviewing
        ? $
        : $.evolve({ reviewing: true, actionProblem: null }).run(
            Review.make({ articleId: $.model.revisit.articleId, read: false }),
          ),
    Reviewed: ($, { articleId }) => {
      const next = $.evolve({ revisit: null, reviewing: false });
      return articleId === null ? next : next.run(article(articleId));
    },
    ReadLink: ($) =>
      $.model.linkBusy
        ? $
        : $.evolve({
            linkBusy: true,
            linkProblem: null,
            needsTextFor: null,
          }).run(AddPasted.make({ url: $.model.query.trim(), read: true })),
    KeepLink: ($) =>
      $.model.linkBusy
        ? $
        : $.evolve({
            linkBusy: true,
            linkProblem: null,
            needsTextFor: null,
          }).run(AddPasted.make({ url: $.model.query.trim(), read: false })),
    LinkKept: ($, { articleId, read }) => {
      const { changes, command } = search($.model, { query: "" });
      const next = $.evolve({
        ...changes,
        linkBusy: false,
        notice: read ? null : "Saved to your account.",
      });
      return read ? next.run(command, article(articleId)) : next.run(command);
    },
    AddText: ($) =>
      $.model.needsTextFor === null
        ? $
        : $.run(
            go(
              AppRoute.AddLink({
                search: { articleId: $.model.needsTextFor },
              }),
            ),
          ),
    LinkNeedsText: ($, { articleId }) =>
      $.evolve({
        linkBusy: false,
        needsTextFor: articleId,
        linkProblem: "Lyrid couldn’t read that page.",
      }),
    LinkFailed: ($, { message }) =>
      $.evolve({ linkBusy: false, linkProblem: message }),
    Synced: ($, { notice }) => $.evolve({ notice }),
    ImportLoaded: ($, { item }) =>
      $.evolve({
        incoming: item,
        incomingSaved:
          item?._id === $.model.incoming?._id && $.model.incomingSaved,
        incomingBusy: false,
      }),
    ImportSaved: ($) => $.evolve({ incomingSaved: true, incomingBusy: false }),
    ImportDismissed: ($) => $.evolve({ incoming: null, incomingBusy: false }),
    ImportFailed: ($, { message }) =>
      $.evolve({ incomingBusy: false, actionProblem: message }),
    PreferencesLoaded: ($, { enabled, scope }) => {
      if (scope === $.model.scope) return $.evolve({ sources: enabled });
      const { changes, command } = search($.model, { sources: enabled, scope });
      return $.evolve(changes).run(command);
    },
    ScopeFailed: ($, { previous }) => {
      const { changes, command } = search($.model, { scope: previous });
      return $.evolve({
        ...changes,
        actionProblem:
          "Your account didn’t save this choice. Check your connection.",
      }).run(command);
    },
    SavedLoaded: ($, { articleId, saved }) =>
      $.evolve({
        saved: { ...$.model.saved, [articleId]: saved },
        saving: false,
      }),
    SaveFailed: ($, { message }) =>
      $.evolve({ saving: false, actionProblem: message }),
    PassageOpened: ($, { articleId }) =>
      $.evolve({ opening: false }).run(article(articleId)),
    OpenFailed: ($, { message }) =>
      $.evolve({ opening: false, reviewing: false, actionProblem: message }),
    TimeChosen: ($, { minutes }) => {
      const time = $.model.time === minutes ? null : minutes;
      if ($.model.status !== "signed_in") {
        return $.evolve({ time }).run(local($.model, { time }));
      }
      const { changes, command } = search($.model, { time });
      return $.evolve(changes).run(command);
    },
    MinuteInvoked: ($, { minutes }) => {
      if ($.model.time === minutes) return $;
      if ($.model.status !== "signed_in") {
        return $.evolve({ time: minutes }).run(
          local($.model, { time: minutes }),
        );
      }
      const { changes, command } = search($.model, { time: minutes });
      return $.evolve(changes).run(command);
    },
    AnyLength: ($) => {
      const { changes, command } = search($.model, { time: null });
      return $.evolve(changes).run(command);
    },
    QueryChanged: ($, { query }) => {
      const edited = {
        query,
        linkProblem: null,
        needsTextFor: null,
        notice: null,
      };
      if (isLink(query)) return $.evolve(edited);
      if ($.model.status !== "signed_in") {
        return $.evolve(edited).run(local($.model, { query }));
      }
      const { changes, command } = search($.model, { query });
      return $.evolve(changes).run(command);
    },
    Another: ($) => {
      const index = Math.min($.model.index + 1, $.model.offers.length);
      const id = $.model.offers[index]?.articleId;
      const moved = $.evolve({ index, actionProblem: null, opening: false });
      return id == null || $.model.status !== "signed_in"
        ? moved
        : moved.run(CheckSaved.make({ articleId: id }));
    },
    Previous: ($) =>
      $.evolve({
        index: Math.max(0, $.model.index - 1),
        actionProblem: null,
        opening: false,
      }),
    Read: ($) => {
      const offer = $.model.offers[$.model.index];
      if (offer === undefined || $.model.opening) return $;
      if (offer.articleId !== null)
        return $.run(article(offer.articleId, offer.unit));
      return offer.reference === null
        ? $
        : $.evolve({ opening: true, actionProblem: null }).run(
            OpenPassage.make({ reference: offer.reference }),
          );
    },
    ToggleSave: ($) => {
      const id = $.model.offers[$.model.index]?.articleId;
      if (id == null || $.model.saving) return $;
      return $.evolve({ saving: true, actionProblem: null }).run(
        Save.make({ articleId: id, saved: $.model.saved[id] !== true }),
      );
    },
    ReadImport: ($) => {
      const item = $.model.incoming;
      return item?.articleId === undefined
        ? $
        : $.evolve({ incomingBusy: true }).run(
            article(item.articleId),
            DismissImport.make({ importId: item._id }),
          );
    },
    SaveImport: ($) => {
      const id = $.model.incoming?.articleId;
      return id === undefined || $.model.incomingBusy
        ? $
        : $.evolve({ incomingBusy: true, actionProblem: null }).run(
            SaveImport.make({ articleId: id }),
          );
    },
    DismissImport: ($) => {
      const item = $.model.incoming;
      return item === null || $.model.incomingBusy
        ? $
        : $.evolve({ incomingBusy: true, actionProblem: null }).run(
            DismissImport.make({ importId: item._id }),
          );
    },
    Uploaded: ($, { stage }) => {
      const next = $.evolve({ upload: stage });
      return stage._tag === "Done" && $.model.status === "signed_in"
        ? next.run(LoadImport.make({}))
        : next;
    },
    Chosen: ($) => $,
    OpenUpload: ($, { articleId }) => $.run(article(articleId)),
    MenuChosen: ($, { item }) => {
      if (item === "pdf") {
        if ($.model.status !== "signed_in") {
          return $.run(
            go($.model.status === "no_server" ? routes.server : routes.signIn),
          );
        }
        return uploading($.model.upload) ? $ : $.run(ChooseFile.make({}));
      }
      if (item === "sync") {
        const { changes, command } = search($.model, {});
        return $.evolve(changes).run(command, SyncChanges.make({}));
      }
      if (isRoute(item)) return $.run(go(routes[item]));
      if (!isScope(item) || item === $.model.scope) return $;
      const { changes, command } = search($.model, { scope: item });
      return $.evolve(changes).run(
        command,
        SaveScope.make({ scope: item, previous: $.model.scope }),
      );
    },
    Resumed: ($) => $.evolve({ quiet: true }).run(Start.make({})),
    Retry: ($) => $.evolve({ quiet: false }).run(Start.make({})),
    Done: ($) => $,
  },
  subscriptions: () => [watchUpload((stage) => Message.Uploaded({ stage }))],
  view: (h, model) => {
    const signedIn = model.status === "signed_in";
    const offer = model.offers[model.index];
    const resting = model.time === null && model.query.trim() === "";
    const incoming = resting && signedIn ? model.incoming : null;
    const link = isLink(model.query);

    const card = (offer: Offer) =>
      offerCard(h, offer, {
        time: model.time,
        topic: model.query.trim(),
        opening: model.opening,
        saved:
          offer.articleId !== null && model.saved[offer.articleId] === true,
        saving: model.saving,
        hasPrevious: model.index > 0,
        canSave: signedIn,
        onRead: Message.Read(),
        onAnother: Message.Another(),
        onAnyLength: Message.AnyLength(),
        onSave: Message.ToggleSave(),
        onPrevious: Message.Previous(),
      });

    const slot = () => {
      if (model.status === null) return loading(h, "Opening your library…");
      if (link) {
        return linkCard(h, {
          url: model.query.trim(),
          signedIn,
          busy: model.linkBusy,
          problem: model.linkProblem,
          needsText: model.needsTextFor !== null,
          onRead: Message.ReadLink(),
          onKeep: Message.KeepLink(),
          onSignIn: Message.MenuChosen({
            item: model.status === "no_server" ? "server" : "signIn",
          }),
          onAddText: Message.AddText(),
        });
      }
      if (!signedIn && offer !== undefined) return card(offer);
      if (!signedIn) {
        const awayDetail = () => {
          if (model.status === "offline") {
            return "Your account needs a connection. Your downloads still work.";
          }
          return model.status === "signed_out"
            ? "Sign in to carry on. Your downloads are still on this device."
            : "Read on this device, or connect your account to sync your library.";
        };
        const awayTitle = () => {
          if (model.status === "offline") return "You’re offline.";
          return model.status === "signed_out"
            ? "You’re signed out."
            : "Start with a piece you’ve saved.";
        };
        return h.view.style({ gap: 10 }).children(
          title(h, awayTitle()),
          text(h, awayDetail(), type.subheadline, theme.pencil),
          model.locked &&
            filledButton(h, {
              label: "Unlock my downloads",
              onPress: Message.Unlock(),
            }),
          model.status === "offline" &&
            filledButton(h, { label: "Try again", onPress: Message.Retry() }),
          model.status === "signed_out" &&
            filledButton(h, {
              label: "Sign in",
              onPress: Message.MenuChosen({ item: "signIn" }),
            }),
          model.status === "no_server" &&
            filledButton(h, {
              label: "Connect your account",
              onPress: Message.MenuChosen({ item: "server" }),
            }),
          quietButton(h, {
            label:
              model.status === "no_server"
                ? "On this device"
                : "Downloaded articles",
            onPress: Message.MenuChosen({
              item: model.status === "no_server" ? "device" : "downloads",
            }),
          }),
        );
      }
      if (incoming !== null) {
        return importCard(h, incoming, {
          busy: model.incomingBusy,
          saved: model.incomingSaved,
          onRead: Message.ReadImport(),
          onSave: Message.SaveImport(),
          onDismiss: Message.DismissImport(),
          onChooseAnother: Message.MenuChosen({ item: "pdf" }),
        });
      }
      if (model.finding) return loading(h, "Finding an article…");
      if (model.findProblem !== null) {
        return h.view
          .style({ gap: 16 })
          .children(
            offer !== undefined && card(offer),
            problem(h, model.findProblem, { onPress: Message.Retry() }),
          );
      }
      if (
        model.revisit !== null &&
        resting &&
        model.index === 0 &&
        offer?.role !== "resume"
      ) {
        return revisitCard(h, model.revisit, {
          busy: model.reviewing,
          onRead: Message.ReadRevisit(),
          onSnooze: Message.SnoozeRevisit(),
        });
      }
      if (offer !== undefined) return card(offer);
      if (model.offers.length > 0) {
        return h.view
          .style({ gap: 16 })
          .children(
            title(h, "That is everything."),
            quietButton(h, { label: "Previous", onPress: Message.Previous() }),
          );
      }
      const emptyDetail = () => {
        if (model.query.trim() !== "")
          return "Try another topic or a longer time.";
        return model.time === null
          ? "Choose a time, and your account offers an article that fits."
          : "New articles arrive as your sources update.";
      };
      const emptyTitle = () => {
        if (model.query.trim() !== "") {
          return `Nothing here about “${model.query.trim()}”.`;
        }
        if (model.scope === "bible")
          return "Choose a time for a Bible passage.";
        return model.time === null
          ? "Nothing in progress."
          : "You have read everything waiting.";
      };
      return h.view
        .style({ gap: 10 })
        .children(
          title(h, emptyTitle()),
          text(h, emptyDetail(), type.subheadline, theme.pencil),
        );
    };

    return edgeScreen(h).children(
      topBar(h, {
        title: "Lyrid",
        leading: [
          {
            id: "account-menu",
            symbol: "person.crop.circle",
            label: "Account",
            menu: [{ items: accountMenu(model.status) }],
          },
        ],
        trailing: [addMenu],
        onSelect: (item) => Message.MenuChosen({ item }),
      }),
      screenScroll(h).children(
        text(h, today(), type.footnote, theme.muted).style({ marginBottom: 8 }),
        title(h, "How much time do you have?", type.question).style({
          marginBottom: 14,
        }),
        timeChoices(h, model.time, (minutes) =>
          Message.TimeChosen({ minutes }),
        ),
        h.view.style({ marginTop: 10 }).children(hairline(h)),
        h.view.style({ minHeight: 236, paddingVertical: 18, gap: 12 }).children(
          slot(),
          uploadStatus(h, model.upload, (articleId) =>
            Message.OpenUpload({ articleId }),
          ),
          model.actionProblem !== null && problem(h, model.actionProblem),
          model.notice !== null &&
            text(h, model.notice, type.subheadline, theme.pencil),
        ),
        searchField(h, {
          id: "desk-search",
          value: model.query,
          placeholder:
            model.scope === "bible"
              ? "A topic or Bible passage"
              : "A topic, or paste a link",
          onInput: (query) => Message.QueryChanged({ query }),
          onClear: Message.QueryChanged({ query: "" }),
        }),
        signedIn &&
          model.sources &&
          h.view.style({ alignItems: "flex-start", marginTop: 4 }).children(
            nativeButtons(h, {
              id: "look-in",
              look: "text",
              prefix: "Look in",
              items: [
                {
                  id: "look-in",
                  title: scopeLabels[model.scope],
                  label: "Look in",
                  menu: [
                    {
                      items: Scope.literals.map((scope) => ({
                        id: scope,
                        title: scopeLabels[scope],
                        checked: scope === model.scope,
                      })),
                    },
                  ],
                },
              ],
              onSelect: (item) => Message.MenuChosen({ item }),
            }),
          ),
      ),
    );
  },
});

/** The signed-in home screen. Copy this file's shape for other features. */
export const DeskScreen = Component.provide(
  DeskView,
  Layer.mergeAll(
    Start.layer,
    ChooseFile.layer,

    Find.layer,
    LoadImport.layer,
    SaveImport.layer,
    DismissImport.layer,
    LoadPreferences.layer,
    FindDownloads.layer,
    LoadRevisit.layer,
    Review.layer,
    AddPasted.layer,
    SyncChanges.layer,
    SaveScope.layer,
    CheckSaved.layer,
    Save.layer,
    OpenPassage.layer,
  ),
);
