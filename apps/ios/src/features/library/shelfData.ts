import { Effect, Result, Schema } from "effect";
import { firstText } from "../../firstText";
import type { AccountApi } from "../../account/AccountApi";
import { resumePreparing } from "../desk/deskData";

export const Shelf = Schema.Literals([
  "upNext",
  "inProgress",
  "saved",
  "loved",
  "finished",
  "books",
]);
export type Shelf = typeof Shelf.Type;

export const shelfNames: Record<Shelf, string> = {
  upNext: "Up next",
  inProgress: "In progress",
  saved: "Saved",
  loved: "Loved",
  finished: "Finished",
  books: "Books",
};

export const shelfEmpty: Record<Shelf, string> = {
  upNext: "Nothing is waiting to be read.",
  inProgress: "You are not part way through anything.",
  saved: "You haven’t saved anything yet.",
  loved: "No loved articles yet.",
  finished:
    "Rate a piece after you read it. Your ratings and notes gather here.",
  books: "You have no unfinished or downloaded books.",
};

export const Row = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  detail: Schema.String,
  note: Schema.String,
  minutes: Schema.NullOr(Schema.Finite),
  rating: Schema.NullOr(Schema.Finite),
  book: Schema.Boolean,
});
export type Row = typeof Row.Type;

export const Request = Schema.Struct({
  shelf: Shelf,
  term: Schema.String,
  byTopic: Schema.Boolean,
  cursor: Schema.NullOr(Schema.String),
});
export type Request = typeof Request.Type;

const Text = Schema.optionalKey(Schema.NullOr(Schema.String));
const Minutes = Schema.optionalKey(Schema.NullOr(Schema.Finite));

function paged<S extends Schema.Top>(item: S) {
  return Schema.Struct({
    page: Schema.Array(item),
    isDone: Schema.Boolean,
    continueCursor: Schema.String,
  });
}

const Queued = Schema.Struct({
  _id: Schema.String,
  title: Schema.String,
  source: Text,
  minutes: Minutes,
  reading: Schema.optionalKey(Schema.Boolean),
  kind: Text,
});
const Kept = Schema.Struct({
  article: Schema.Struct({
    _id: Schema.String,
    title: Schema.String,
    author: Text,
    source: Text,
    estimatedReadMinutes: Minutes,
    reading: Schema.optionalKey(Schema.Boolean),
    annotationStatus: Text,
    kind: Text,
  }),
});
const Impressions = Schema.Array(
  Schema.Struct({
    articleId: Schema.String,
    title: Schema.String,
    author: Text,
    rating: Minutes,
    tags: Schema.Array(Schema.String),
    note: Text,
    kind: Text,
  }),
);
const Continue = Schema.Struct({
  ready: Schema.Boolean,
  item: Schema.NullOr(
    Schema.Struct({
      article: Schema.Struct({ _id: Schema.String, title: Schema.String }),
      scrollPercent: Schema.Finite,
      remainingMinutes: Minutes,
    }),
  ),
});
const Match = Schema.Struct({
  articleId: Schema.String,
  title: Schema.String,
  author: Text,
  source: Text,
  minutes: Minutes,
  status: Text,
});
const Tagged = Schema.Struct({
  _id: Schema.String,
  title: Schema.String,
  author: Text,
  minutes: Minutes,
  finished: Schema.Boolean,
  reading: Schema.Boolean,
  url: Text,
  uploaded: Schema.optionalKey(Schema.Boolean),
  annotating: Schema.optionalKey(Schema.Boolean),
});

type Part = string | false | null | undefined;

function makeRow(
  id: string,
  title: string,
  minutes: number | null | undefined,
  lead: ReadonlyArray<Part>,
  tail: ReadonlyArray<Part> = [],
): Row {
  const length = minutes ? `${Math.ceil(minutes)} min` : "";
  return {
    id,
    title,
    minutes: minutes ?? null,
    detail: [...lead, length, ...tail].filter(Boolean).join(" · "),
    note: "",
    rating: null,
    book: false,
  };
}

const isBook = (kind: string | null | undefined) => kind === "book";

function hostOf(url: string | null | undefined) {
  if (!url) return null;
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

type Api = (typeof AccountApi)["Service"];
interface Found {
  readonly partial?: boolean;
  readonly rows: ReadonlyArray<Row>;
  readonly cursor: string | null;
}

const options = (numItems: number, cursor: string | null) => ({
  paginationOpts: { numItems, cursor },
});

const nextCursor = (result: {
  readonly isDone: boolean;
  readonly continueCursor: string;
}) => (result.isDone ? null : result.continueCursor);

function search(api: Api, term: string) {
  if (term.length < 2 || term.length > 2000) {
    return Effect.succeed<Found>({ rows: [], cursor: null });
  }
  const find = (path: string) =>
    Effect.result(api.query(path, { query: term }, Schema.Array(Match)));
  return Effect.all(
    [find("titleSearch:matchTitles"), find("titleSearch:matchText")],
    { concurrency: 2 },
  ).pipe(
    Effect.flatMap(([titles, text]) => {
      if (Result.isFailure(titles) && Result.isFailure(text))
        return Effect.fail(titles.failure);
      const matches = new Map(
        [titles, text]
          .flatMap((found) => (Result.isSuccess(found) ? found.success : []))
          .map((item) => [item.articleId, item]),
      );
      return Effect.succeed<Found>({
        cursor: null,
        partial: Result.isFailure(titles) || Result.isFailure(text),
        rows: [...matches.values()].map((item) =>
          makeRow(
            item.articleId,
            item.title,
            item.minutes,
            [firstText(item.source, item.author)],
            [item.status],
          ),
        ),
      });
    }),
  );
}

function fetchPage(api: Api, request: Request) {
  const { shelf, term, byTopic, cursor } = request;
  if (term !== "" && !byTopic) return search(api, term);
  if (term !== "") {
    return api
      .query(
        "tags:articlesForTopic",
        { topic: term, ...options(12, cursor) },
        paged(Tagged),
      )
      .pipe(
        Effect.map((result): Found => ({
          cursor: nextCursor(result),
          rows: result.page.map((item) =>
            makeRow(
              item._id,
              item.title,
              item.minutes,
              [item.uploaded ? "PDF" : (hostOf(item.url) ?? item.author)],
              [
                item.reading && "Reading",
                item.finished && "Finished",
                item.annotating && "Annotating",
              ],
            ),
          ),
        })),
      );
  }
  switch (shelf) {
    case "upNext":
    case "books":
      return api
        .query(
          "home:upNextPage",
          {
            ...options(12, cursor),
            kind: shelf === "books" ? "books" : "all",
          },
          paged(Queued),
        )
        .pipe(
          Effect.map((result): Found => ({
            cursor: nextCursor(result),
            rows: result.page.map((item) => ({
              ...makeRow(
                item._id,
                item.title,
                item.minutes,
                [item.source],
                [item.reading && "Reading"],
              ),
              book: isBook(item.kind),
            })),
          })),
        );
    case "saved":
    case "loved":
      return api
        .query(
          shelf === "saved" ? "savedArticles:page" : "lovedArticles:page",
          options(12, cursor),
          paged(Kept),
        )
        .pipe(
          Effect.map((result): Found => ({
            cursor: nextCursor(result),
            rows: result.page.map(({ article }) => ({
              ...makeRow(
                article._id,
                article.title,
                article.estimatedReadMinutes,
                [firstText(article.author, article.source)],
                [
                  article.reading && "Reading",
                  article.annotationStatus === "pending" && "Annotating",
                ],
              ),
              book: isBook(article.kind),
            })),
          })),
        );
    case "finished":
      return api.query("impressions:listRecent", {}, Impressions).pipe(
        Effect.map((items): Found => ({
          cursor: null,
          rows: items.map((item) => ({
            ...makeRow(item.articleId, item.title, null, [
              item.author,
              item.tags.join(", "),
            ]),
            note: item.note ?? "",
            rating: item.rating ?? null,
            book: isBook(item.kind),
          })),
        })),
      );
    case "inProgress":
      return api.query("sessions:getContinue", {}, Continue).pipe(
        Effect.filterOrFail(
          ({ ready, item }) => ready || item !== null,
          () => resumePreparing(),
        ),
        Effect.map(({ item }): Found => ({
          cursor: null,
          rows: item
            ? [
                makeRow(
                  item.article._id,
                  item.article.title,
                  item.remainingMinutes,
                  [`${Math.round(item.scrollPercent)}% read`],
                ),
              ]
            : [],
        })),
      );
  }
}

export function fetchRows(
  api: Api,
  request: Request,
): ReturnType<typeof fetchPage> {
  return fetchPage(api, request).pipe(
    Effect.filterOrElse(
      (result) => result.rows.length > 0 || result.cursor === null,
      (result) => fetchRows(api, { ...request, cursor: result.cursor }),
    ),
  );
}

export const Counts = Schema.Struct({
  upNext: Schema.NullOr(Schema.Finite),
  saved: Schema.NullOr(Schema.Finite),
  loved: Schema.NullOr(Schema.Finite),
  finished: Schema.NullOr(Schema.Finite),
});
export type Counts = typeof Counts.Type;

export function fetchCounts(api: Api) {
  const Nullable = Schema.NullOr(Schema.Finite);
  const ask = <A>(path: string, result: Schema.Codec<A>) =>
    api.query(path, {}, result).pipe(Effect.orElseSucceed(() => null));
  return Effect.all(
    [
      ask("home:counts", Schema.Struct({ waiting: Nullable })),
      ask(
        "articleMetadata:counts",
        Schema.Struct({ saved: Nullable, loved: Nullable }),
      ),
      ask("impressions:recentCount", Schema.Finite),
      ask("scriptureKeeps:count", Schema.Finite),
    ],
    { concurrency: 4 },
  ).pipe(
    Effect.map(([queue, kept, finished, passages]): Counts => ({
      upNext: queue?.waiting ?? null,
      saved:
        kept?.saved == null || passages === null ? null : kept.saved + passages,
      loved: kept?.loved ?? null,
      finished,
    })),
  );
}
