import { Alert } from "@effect/ui-native/kit";
import { Effect, Result, Schema } from "effect";
import { Command } from "effect/ui";
import { AccountApi } from "../../account/AccountApi";
import { Remark } from "./ArticleData";
import { Message } from "./ArticleMessage";

const WAIT_MS = 8_000;
const ATTEMPTS = 45;

const args = (articleId: string, unitIndex: number | null) => ({
  articleId,
  ...(unitIndex === null ? {} : { unitIndex }),
});

function writtenNotice(added: number): string {
  if (added === 0) return "Nothing more here earned a note.";
  return added === 1
    ? "1 more note in the margin."
    : `${added} more notes in the margin.`;
}

export class MoreNotes extends Command.Service<MoreNotes>()(
  "Article.moreNotes",
  {
    args: {
      articleId: Schema.String,
      unitIndex: Schema.NullOr(Schema.Finite),
      progress: Schema.Finite,
    },
    success: Message.cases.NotesWritten,
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ articleId, unitIndex, progress }) =>
          Effect.gen(function* () {
            const added = yield* api.action(
              "actions/moreNotes:add",
              { ...args(articleId, unitIndex), progress },
              Schema.Finite,
            );
            const remarks =
              added > 0
                ? yield* api
                    .query(
                      "annotations:listByArticle",
                      args(articleId, unitIndex),
                      Schema.Array(Remark),
                    )
                    .pipe(Effect.orElseSucceed(() => null))
                : null;
            return Message.NotesWritten({
              remarks,
              notice: writtenNotice(added),
            });
          }).pipe(
            Effect.catch(({ message }) =>
              Effect.succeed(
                Message.NotesWritten({ remarks: null, notice: message }),
              ),
            ),
          ),
    ),
  );
}

export class ReplaceNotes extends Command.Service<ReplaceNotes>()(
  "Article.replaceNotes",
  {
    args: { articleId: Schema.String, known: Schema.Array(Schema.String) },
    success: Message.cases.NotesWritten,
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ articleId, known }) =>
          Effect.gen(function* () {
            const outcome = yield* api.action(
              "articles:requestReannotate",
              { articleId },
              Schema.String,
            );
            if (outcome === "unchanged")
              return Message.NotesWritten({
                remarks: null,
                notice: "These notes already use your latest reading.",
              });
            for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
              yield* Effect.sleep(WAIT_MS);
              const remarks = yield* api
                .query(
                  "annotations:listByArticle",
                  { articleId },
                  Schema.Array(Remark),
                )
                .pipe(Effect.orElseSucceed(() => null));
              if (
                remarks !== null &&
                remarks.map((remark) => remark._id).join() !== known.join()
              )
                return Message.NotesWritten({ remarks, notice: null });
            }
            return Message.NotesWritten({
              remarks: null,
              notice:
                "The new notes are taking a while. They appear here when they are ready.",
            });
          }).pipe(
            Effect.catch(({ message }) =>
              Effect.succeed(
                Message.NotesWritten({ remarks: null, notice: message }),
              ),
            ),
          ),
    ),
  );
}

export const confirmReplaceNotes = () =>
  Alert.Alert.make({
    title: "Write new margin notes?",
    message:
      "The notes you have not answered are replaced. Notes you answered or kept stay.",
    buttons: [
      { id: "cancel", text: "Keep these", style: "cancel" },
      { id: "replace", text: "Write new notes", style: "destructive" },
    ],
  }).pipe(
    Command.map((pressed) =>
      Message.ReplaceAnswered({
        confirmed: Result.getOrUndefined(pressed) === "replace",
      }),
    ),
  );
