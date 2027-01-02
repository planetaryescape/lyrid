import { Effect, Option, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { AccountApi } from "../../account/AccountApi";
import { unsentFact } from "../article/ArticleDeletionFacts";
import { Downloads } from "../../downloads/Downloads";
import { Counts, fetchCounts, fetchRows, Request, Row } from "./shelfData";

export const Details = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  saved: Schema.Boolean,
  loved: Schema.Boolean,
  archived: Schema.Boolean,
  book: Schema.Boolean,
  finishedAt: Schema.NullOr(Schema.Finite),
});
export type Details = typeof Details.Type;

export const Action = Schema.Literals([
  "save",
  "unsave",
  "love",
  "unlove",
  "finish",
  "archive",
  "restore",
  "delete",
]);
export type Action = typeof Action.Type;

export const loadFields = {
  Loaded: {
    rows: Schema.Array(Row),
    cursor: Schema.NullOr(Schema.String),
    append: Schema.Boolean,
  },
  Failed: { message: Schema.String, append: Schema.Boolean },
};
export const LoadResult = UiSchema.TaggedEnum(loadFields);

export const panelFields = {
  Inspected: { details: Details },
  Previewed: { warning: Schema.String },
  Acted: { archivedAt: Schema.NullOr(Schema.Finite) },
  PanelFailed: { message: Schema.String },
};
export const PanelResult = UiSchema.TaggedEnum(panelFields);

export class LoadShelf extends Command.Service<LoadShelf>()("Shelves.load", {
  args: { request: Request },
  success: Schema.Union([LoadResult.cases.Loaded, LoadResult.cases.Failed]),
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(AccountApi, (api) => ({ request }) => {
      const append = request.cursor !== null;
      const wait =
        request.term !== "" && !append
          ? Effect.sleep("350 millis")
          : Effect.void;
      return wait.pipe(
        Effect.andThen(fetchRows(api, request)),
        Effect.match({
          onSuccess: ({ rows, cursor }) =>
            LoadResult.Loaded({ rows, cursor, append }),
          onFailure: ({ message }) => LoadResult.Failed({ message, append }),
        }),
      );
    }),
  );
}

export const countFields = { Counted: { counts: Counts } };
const CountResult = UiSchema.TaggedEnum(countFields);

export class LoadCounts extends Command.Service<LoadCounts>()(
  "Shelves.counts",
  { success: CountResult.cases.Counted, mode: "switch" },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) => () =>
        Effect.map(fetchCounts(api), (counts) =>
          CountResult.Counted({ counts }),
        ),
    ),
  );
}

const Bootstrap = Schema.NullOr(
  Schema.Struct({
    article: Schema.optionalKey(
      Schema.NullOr(
        Schema.Struct({
          finishedAt: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
          bookUnitCount: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
        }),
      ),
    ),
  }),
);

export class InspectRow extends Command.Service<InspectRow>()(
  "Shelves.inspect",
  {
    args: { id: Schema.String, title: Schema.String },
    success: Schema.Union([
      PanelResult.cases.Inspected,
      PanelResult.cases.PanelFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(AccountApi, (api) => ({ id, title }) => {
      const args = { articleId: id };
      return Effect.all(
        [
          api.query("savedArticles:isSaved", args, Schema.Boolean),
          api.query("lovedArticles:isLoved", args, Schema.Boolean),
          api.query("readerBootstrap:get", args, Bootstrap),
        ],
        { concurrency: 3 },
      ).pipe(
        Effect.match({
          onSuccess: ([saved, loved, current]) => {
            const article = current?.article;
            return article
              ? PanelResult.Inspected({
                  details: {
                    id,
                    title,
                    saved,
                    loved,
                    archived: typeof article.finishedAt === "number",
                    book: typeof article.bookUnitCount === "number",
                    finishedAt: article.finishedAt ?? null,
                  },
                })
              : PanelResult.PanelFailed({
                  message: "This is no longer in your library.",
                });
          },
          onFailure: ({ message }) => PanelResult.PanelFailed({ message }),
        }),
      );
    }),
  );
}

const Preview = Schema.NullOr(
  Schema.Struct({
    highlights: Schema.Finite,
    userNotes: Schema.Finite,
    companionThreads: Schema.Finite,
    impressions: Schema.Finite,
    reflections: Schema.Finite,
    partial: Schema.Boolean,
    shared: Schema.optionalKey(Schema.Boolean),
  }),
);

function deletionWarning(preview: typeof Preview.Type) {
  const start =
    "This permanently deletes it from your library. You can't undo it.";
  if (preview === null) return start;
  const marks = [
    [preview.highlights, "highlights"],
    [preview.userNotes, "notes"],
    [preview.companionThreads, "saved answers"],
    [preview.reflections, "reflections"],
    [preview.impressions, "ratings and comments"],
  ]
    .filter(([count]) => Number(count) > 0)
    .map(([count, name]) => `${count} ${name}`)
    .join(", ");
  return [
    start,
    preview.partial
      ? "All your highlights, notes, saved answers, rating and reflections in it are deleted too."
      : marks && `Also deleted: ${marks}.`,
    preview.shared && "Its share links stop working.",
  ]
    .filter(Boolean)
    .join(" ");
}

export class PreviewDeletion extends Command.Service<PreviewDeletion>()(
  "Shelves.previewDeletion",
  {
    args: { id: Schema.String },
    success: Schema.Union([
      PanelResult.cases.Previewed,
      PanelResult.cases.PanelFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      Effect.all([AccountApi, Downloads]),
      ([api, downloads]) =>
        ({ id }) =>
          Effect.all([
            api.query("articles:deletionPreview", { articleId: id }, Preview),
            downloads.drafts(id).pipe(Effect.orElseSucceed(() => ({}))),
          ]).pipe(
            Effect.match({
              onSuccess: ([preview, drafts]) =>
                PanelResult.Previewed({
                  warning: [
                    deletionWarning(preview),
                    unsentFact(Object.keys(drafts).length),
                  ]
                    .filter((part) => part !== null)
                    .join(" "),
                }),
              onFailure: ({ message }) => PanelResult.PanelFailed({ message }),
            }),
          ),
    ),
  );
}

const decodeArchived = Schema.decodeUnknownOption(
  Schema.Struct({ changed: Schema.Boolean, finishedAt: Schema.Finite }),
);

export class ActOnRow extends Command.Service<ActOnRow>()("Shelves.act", {
  args: {
    id: Schema.String,
    action: Action,
    finishedAt: Schema.NullOr(Schema.Finite),
  },
  success: Schema.Union([
    PanelResult.cases.Acted,
    PanelResult.cases.PanelFailed,
  ]),
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Effect.all([AccountApi, Downloads]),
      ([api, downloads]) =>
        ({ id, action, finishedAt }) => {
          const args = { articleId: id };
          const paths = {
            save: "savedArticles:save",
            unsave: "savedArticles:unsave",
            love: "lovedArticles:love",
            unlove: "lovedArticles:unlove",
            archive: "articles:archive",
            delete: "articles:remove",
            restore: "articles:restore",
            finish: "sessions:recordInteraction",
          } as const;
          return api
            .mutation(
              paths[action],
              {
                ...args,
                ...(action === "finish" ? { action: "finished" } : {}),
                ...(action === "restore" && finishedAt !== null
                  ? { expectedFinishedAt: finishedAt }
                  : {}),
              },
              Schema.Unknown,
            )
            .pipe(
              Effect.tap(() =>
                action === "delete"
                  ? downloads.remove(id, true).pipe(Effect.ignore)
                  : Effect.void,
              ),
              Effect.match({
                onSuccess: (result) => {
                  const archived =
                    action === "archive"
                      ? Option.getOrNull(decodeArchived(result))
                      : null;
                  return PanelResult.Acted({
                    archivedAt: archived?.changed ? archived.finishedAt : null,
                  });
                },
                onFailure: ({ message }) =>
                  PanelResult.PanelFailed({ message }),
              }),
            );
        },
    ),
  );
}

export const undoFields = {
  Undone: {},
  UndoFailed: { message: Schema.String },
};
const UndoResult = UiSchema.TaggedEnum(undoFields);

export class UndoArchive extends Command.Service<UndoArchive>()(
  "Shelves.undoArchive",
  {
    args: { id: Schema.String, finishedAt: Schema.Finite },
    success: Schema.Union([
      UndoResult.cases.Undone,
      UndoResult.cases.UndoFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ id, finishedAt }) =>
          api
            .mutation(
              "articles:restore",
              { articleId: id, expectedFinishedAt: finishedAt },
              Schema.Unknown,
            )
            .pipe(
              Effect.match({
                onSuccess: () => UndoResult.Undone(),
                onFailure: ({ message }) => UndoResult.UndoFailed({ message }),
              }),
            ),
    ),
  );
}

export const OfflineCopy = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  book: Schema.Boolean,
  label: Schema.String,
});
export type OfflineCopy = typeof OfflineCopy.Type;

export const offlineFields = {
  Offline: { copies: Schema.Array(OfflineCopy) },
};
const OfflineResult = UiSchema.TaggedEnum(offlineFields);

function offlineLabel(book: boolean, count: number): string {
  if (!book) return "Available offline";
  return count === 1 ? "1 chapter offline" : `${count} chapters offline`;
}

export class LoadOffline extends Command.Service<LoadOffline>()(
  "Shelves.offline",
  { success: OfflineResult.cases.Offline, mode: "switch" },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      Downloads,
      (downloads) => () =>
        Effect.gen(function* () {
          const shelf = yield* downloads.shelf;
          if (shelf._tag !== "Ready") return [];
          return yield* Effect.forEach(shelf.items, (item) =>
            Effect.map(downloads.read(item.articleId, null), (found) => {
              const book = found._tag === "Copy" && found.unitIndex !== null;
              const count = found._tag === "Copy" ? found.unitCount : 0;
              return {
                id: item.articleId,
                title: item.title,
                book,
                label: offlineLabel(book, count),
              };
            }),
          );
        }).pipe(
          Effect.orElseSucceed(() => []),
          Effect.map((copies) => OfflineResult.Offline({ copies })),
        ),
    ),
  );
}
