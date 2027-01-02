import { Effect, Schema } from "effect";
import { AccountApi } from "../../account/AccountApi";
import { type ListedArticle, Downloads } from "../../downloads/Downloads";
import { parseBibleReference } from "../bible/BibleData";

export class ResumePreparing extends Schema.TaggedError<
  ResumePreparing,
  { readonly brand: unique symbol }
>()("Desk.ResumePreparing", { message: Schema.String }) {}

export const resumePreparing = () =>
  new ResumePreparing({
    message: "Your place is still being prepared. Try again in a moment.",
  });

export const Minutes = Schema.Literals([5, 10, 20, 30]);
export type Minutes = typeof Minutes.Type;

export const Scope = Schema.Literals(["articles", "mixed", "bible"]);
export type Scope = typeof Scope.Type;

export const scopeLabels: Record<Scope, string> = {
  articles: "Articles only",
  mixed: "Articles and Bible",
  bible: "Bible only",
};

export const spoken = (minutes: Minutes) =>
  minutes === 30 ? "30 minutes or more" : `${minutes} minutes`;

export const Offer = Schema.Struct({
  id: Schema.String,
  articleId: Schema.NullOr(Schema.String),
  reference: Schema.NullOr(Schema.String),
  title: Schema.String,
  source: Schema.String,
  minutes: Schema.NullOr(Schema.Finite),
  progress: Schema.Finite,
  role: Schema.Literals(["resume", "best", "fit", "topic", "longer"]),
  reason: Schema.String,
  unit: Schema.optionalKey(Schema.Finite),
});
export type Offer = typeof Offer.Type;

export const Import = Schema.Struct({
  _id: Schema.String,
  fileName: Schema.String,
  format: Schema.optionalKey(Schema.String),
  status: Schema.String,
  step: Schema.String,
  failure: Schema.optionalKey(Schema.NullOr(Schema.String)),
  pages: Schema.optionalKey(Schema.Finite),
  units: Schema.optionalKey(Schema.Finite),
  minutes: Schema.optionalKey(Schema.Finite),
  articleId: Schema.optionalKey(Schema.String),
  title: Schema.optionalKey(Schema.String),
  author: Schema.optionalKey(Schema.String),
  firstUnitTitle: Schema.optionalKey(Schema.String),
  firstUnitMinutes: Schema.optionalKey(Schema.Finite),
});
export type Import = typeof Import.Type;

const maybe = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(Schema.NullOr(schema));

const Resume = Schema.Struct({
  ready: Schema.Boolean,
  item: Schema.NullOr(
    Schema.Struct({
      article: Schema.Struct({ _id: Schema.String, title: Schema.String }),
      scrollPercent: Schema.Finite,
      remainingMinutes: maybe(Schema.Finite),
      unitIndex: maybe(Schema.Finite),
      part: maybe(
        Schema.Struct({
          number: Schema.Finite,
          count: Schema.Finite,
          title: Schema.String,
          format: maybe(Schema.String),
        }),
      ),
    }),
  ),
});

const Suggestion = Schema.Struct({
  _id: Schema.String,
  title: Schema.String,
  author: maybe(Schema.String),
  url: maybe(Schema.String),
  estimatedReadMinutes: Schema.Finite,
  reason: maybe(Schema.String),
});

const Match = Schema.Struct({
  articleId: Schema.String,
  title: Schema.String,
  author: maybe(Schema.String),
  source: maybe(Schema.String),
  url: maybe(Schema.String),
  minutes: maybe(Schema.Finite),
  status: Schema.String,
});

const Passages = Schema.Struct({
  passages: Schema.Array(
    Schema.Struct({
      reference: Schema.String,
      minutes: Schema.Finite,
      reason: Schema.String,
    }),
  ),
});

export const Preferences = Schema.Struct({
  enabled: Schema.Boolean,
  scope: Schema.String,
});

const sourceName = (author?: string | null, url?: string | null) => {
  if (author?.trim()) return author;
  const host = url?.match(/^https?:\/\/(?:www\.)?([^/?#]+)/)?.[1];
  return host ?? "Your account";
};

const unique = (offers: ReadonlyArray<Offer>) => {
  const seen = new Set<string>();
  return offers.filter(({ id }) => !seen.has(id) && seen.add(id));
};

export const findOffers = Effect.fnUntraced(function* (request: {
  readonly time: Minutes | null;
  readonly topic: string;
  readonly scope: Scope;
}) {
  const api = yield* AccountApi;
  const { time, topic, scope } = request;
  const fits = (minutes: number | null) =>
    time === null || time === 30 || (minutes !== null && minutes <= time);
  const passages = (question: string) =>
    api
      .action(
        "actions/bible:suggest",
        { question, ...(time === null ? {} : { minutes: time }) },
        Passages,
      )
      .pipe(
        Effect.map((found) =>
          found.passages.map((passage): Offer => ({
            id: `bible:${passage.reference}`,
            articleId: null,
            reference: passage.reference,
            title: passage.reference,
            source: "Bible",
            minutes: Math.ceil(passage.minutes),
            progress: 0,
            role: "topic",
            reason: passage.reason,
          })),
        ),
      );

  if (topic.length > 1) {
    const articles =
      scope === "bible"
        ? []
        : yield* Effect.all(
            [
              api.query(
                "titleSearch:matchTitles",
                { query: topic },
                Schema.Array(Match),
              ),
              api.query(
                "titleSearch:matchText",
                { query: topic },
                Schema.Array(Match),
              ),
            ],
            { concurrency: 2 },
          ).pipe(
            Effect.map((found) =>
              found.flatMap((matches, place) =>
                matches.map((match): Offer => ({
                  id: match.articleId,
                  articleId: match.articleId,
                  reference: null,
                  title: match.title,
                  source: match.source ?? sourceName(match.author, match.url),
                  minutes:
                    match.minutes == null ? null : Math.ceil(match.minutes),
                  progress: 0,
                  role: "topic",
                  reason:
                    place === 0
                      ? "Your topic is in the title."
                      : "Your topic comes up in the text.",
                })),
              ),
            ),
          );
    const bible = scope === "articles" ? [] : yield* passages(topic);
    const direct = parseBibleReference(topic) !== null;
    return unique([...articles, ...bible]).filter(
      (offer) => (direct && offer.reference !== null) || fits(offer.minutes),
    );
  }

  if (scope === "bible") return time === null ? [] : yield* passages("");

  if (time !== null) {
    const found = yield* api.query(
      "suggestions:forWindow",
      { requestedMinutes: time },
      Schema.Array(Suggestion),
    );
    const offers = found
      .map((item): Offer => ({
        id: item._id,
        articleId: item._id,
        reference: null,
        title: item.title,
        source: sourceName(item.author, item.url),
        minutes: Math.ceil(item.estimatedReadMinutes),
        progress: 0,
        role: "fit",
        reason: item.reason ?? "",
      }))
      .filter((offer) => fits(offer.minutes));
    if (offers.length > 0) return unique(offers);
    const shortest = yield* api.query(
      "suggestions:shortestUnread",
      {},
      Schema.NullOr(Suggestion),
    );
    if (shortest === null) return [];
    const minutes = Math.ceil(shortest.estimatedReadMinutes);
    return [
      {
        id: shortest._id,
        articleId: shortest._id,
        reference: null,
        title: shortest.title,
        source: "Your account",
        minutes,
        progress: 0,
        role: "longer" as const,
        reason: `The shortest is ${minutes} min.`,
      },
    ];
  }

  const { ready, item } = yield* api.query("sessions:getContinue", {}, Resume);
  if (item === null) {
    if (ready) return [];
    return yield* resumePreparing();
  }
  const part = item.part;
  const resumeReason = () => {
    if (part == null) return "Pick up where you stopped.";
    return part.format === "epub"
      ? `Pick up at “${part.title}”.`
      : `Pick up at part ${Math.round(part.number)} of ${Math.round(part.count)}.`;
  };
  return [
    {
      id: item.article._id,
      articleId: item.article._id,
      reference: null,
      title: item.article.title,
      source: "Your account",
      minutes:
        item.remainingMinutes == null ? null : Math.ceil(item.remainingMinutes),
      progress: Math.min(1, Math.max(0, item.scrollPercent / 100)),
      role: "resume" as const,
      reason: resumeReason(),
      ...(item.unitIndex == null ? {} : { unit: item.unitIndex }),
    },
  ];
});

export const Revisit = Schema.Struct({
  articleId: Schema.String,
  article: Schema.Struct({ title: Schema.String }),
  daysSinceLastRead: Schema.Finite,
});
export type Revisit = typeof Revisit.Type;

export function lovedAgo(days: number) {
  const ago = (count: number, word: string) =>
    `${count} ${word}${count === 1 ? "" : "s"} ago`;
  if (days < 1) return "today";
  if (days < 30) return ago(days, "day");
  if (days < 365) return ago(Math.round(days / 30), "month");
  return ago(Math.round(days / 365), "year");
}

const readingMinutes = (paragraphs: ReadonlyArray<string>) =>
  Math.max(
    1,
    Math.ceil(
      paragraphs.reduce(
        (count, words) => count + words.split(/\s+/).filter(Boolean).length,
        0,
      ) / 210,
    ),
  );

function fitReason(
  time: Parameters<typeof spoken>[0] | null,
  minutes: number,
): string {
  if (time !== null) return `You can finish it in ${spoken(time)}.`;
  return minutes <= 10
    ? "Short enough for one sitting."
    : "A longer read, for when you have the time.";
}

function fitRole(onTopic: boolean, time: number | null) {
  if (onTopic) return "topic";
  return time === null ? "best" : "fit";
}

export const downloadedOffers = Effect.fnUntraced(function* (request: {
  readonly time: Minutes | null;
  readonly topic: string;
  readonly scope: Scope;
}) {
  if (request.scope === "bible") return { offers: [], locked: false };
  const downloads = yield* Downloads;
  const listing = yield* downloads.listing;
  if (listing._tag !== "Ready") {
    return { offers: [], locked: listing._tag === "Locked" };
  }
  const { time } = request;
  const terms = request.topic.toLowerCase().split(/\s+/).filter(Boolean);
  const matching = (
    item: ListedArticle,
    part: ListedArticle["parts"][number],
  ) => {
    const words = [item.title, item.author ?? "", ...part.copy.paragraphs]
      .join("\n")
      .toLowerCase();
    if (!terms.every((term) => words.includes(term))) return [];
    const minutes = readingMinutes(part.copy.paragraphs);
    if (time !== null && time !== 30 && minutes > time) return [];
    return [
      {
        id: item.articleId,
        articleId: item.articleId,
        reference: null,
        title: item.title,
        source: item.author ?? "On my device",
        minutes,
        progress: 0,
        role: fitRole(terms.length > 0, time),
        reason: fitReason(time, minutes),
        ...(part.unitIndex === null ? {} : { unit: part.unitIndex }),
      } satisfies Offer,
    ];
  };
  const found = listing.items.flatMap((item) =>
    item.parts.flatMap((part) => matching(item, part)).slice(0, 1),
  );
  return { offers: found, locked: false };
});
