import { describe, expect, it } from "@effect/vitest";
import { Cause, Effect, Exit, Layer, Logger, Schema } from "effect";
import {
  type CreateNote,
  makeNoteMutationsLayer,
  NoteMutations,
} from "../src/sync/NoteMutations";

const secret = "synthetic-private-note-and-credential";
const note: CreateNote = {
  articleId: "article-1",
  selectedText: "selected passage",
  selectedStartOffset: 0,
  selectedEndOffset: 16,
  unitIndex: 2,
  annotationId: "annotation-1",
  prompt: "a question",
  content: "<p>private writing</p>",
  contentPlain: "private writing",
  clientKey: "durable-client-key",
};
const reply = (value: unknown) =>
  Response.json({ status: "success", value, logLines: [secret] });
const decodeBody = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      path: Schema.String,
      format: Schema.Literal("convex_encoded_json"),
      args: Schema.Array(Schema.Unknown),
    }),
  ),
);
const layer = (fetch: typeof globalThis.fetch) =>
  makeNoteMutationsLayer("https://synthetic.convex.cloud", fetch);

describe("NoteMutations over Convex 1.46.0", () => {
  it.effect("encodes each backend contract with one private fetch", () => {
    const requests: Array<unknown> = [];
    return Effect.gen(function* () {
      const mutations = yield* NoteMutations;
      expect(yield* mutations.create(note)).toBe("note-1");
      expect(
        yield* mutations.update({
          noteId: "note-1",
          content: "<p>edited</p>",
          contentPlain: "edited",
        }),
      ).toBeNull();
      expect(yield* mutations.remove({ noteId: "note-1" })).toBeNull();
      expect(requests).toEqual([
        {
          path: "userNotes:create",
          format: "convex_encoded_json",
          args: [note],
        },
        {
          path: "userNotes:update",
          format: "convex_encoded_json",
          args: [
            {
              noteId: "note-1",
              content: "<p>edited</p>",
              contentPlain: "edited",
            },
          ],
        },
        {
          path: "userNotes:remove",
          format: "convex_encoded_json",
          args: [{ noteId: "note-1" }],
        },
      ]);
    }).pipe(
      Effect.provide(
        layer(async (url, init) => {
          expect(url).toBe("https://synthetic.convex.cloud/api/mutation");
          expect(init?.method).toBe("POST");
          expect(new Headers(init?.headers).get("Convex-Client")).toBe(
            "npm-1.46.0",
          );
          expect(new Headers(init?.headers).get("Authorization")).toBeNull();
          const body = decodeBody(init?.body);
          requests.push(body);
          return reply(body.path === "userNotes:create" ? "note-1" : null);
        }),
      ),
    );
  });

  it.effect(
    "omits absent optional fields and projects only mutation arguments",
    () => {
      let calls = 0;
      const input = {
        articleId: "article-1",
        selectedText: "",
        content: "",
        contentPlain: "",
        privateLocalDraft: secret,
      };
      return Effect.gen(function* () {
        const mutations = yield* NoteMutations;
        expect(yield* mutations.create(input)).toBe("note-1");
        expect(calls).toBe(1);
      }).pipe(
        Effect.provide(
          layer(async (_url, init) => {
            calls++;
            expect(decodeBody(init?.body).args).toEqual([
              {
                articleId: "article-1",
                selectedText: "",
                content: "",
                contentPlain: "",
              },
            ]);
            return reply("note-1");
          }),
        ),
      );
    },
  );

  it.effect(
    "rejects invalid unit indices before dispatch without exposing the draft",
    () => {
      let calls = 0;
      return Effect.gen(function* () {
        const mutations = yield* NoteMutations;
        for (const unitIndex of [
          -1,
          0.5,
          Number.MAX_SAFE_INTEGER + 1,
          Number.NaN,
          Number.POSITIVE_INFINITY,
          Number.NEGATIVE_INFINITY,
        ]) {
          const error = yield* mutations
            .create({
              articleId: "article-1",
              selectedText: "",
              unitIndex,
              content: secret,
              contentPlain: secret,
            })
            .pipe(Effect.flip);
          expect(error._tag).toBe("NoteMutation.InputError");
          expect(JSON.stringify(error)).not.toContain(secret);
        }
        expect(calls).toBe(0);
      }).pipe(
        Effect.provide(
          layer(async () => {
            calls++;
            return reply("note-1");
          }),
        ),
      );
    },
  );

  it.effect("preserves valid unit index boundaries", () => {
    const requests: Array<unknown> = [];
    return Effect.gen(function* () {
      const mutations = yield* NoteMutations;
      for (const unitIndex of [0, -0, Number.MAX_SAFE_INTEGER]) {
        expect(
          yield* mutations.create({
            articleId: "article-1",
            selectedText: "",
            unitIndex,
            content: "",
            contentPlain: "",
          }),
        ).toBe("note-1");
      }
      expect(requests).toMatchObject([
        [{ unitIndex: 0 }],
        [{ unitIndex: { $float: "AAAAAAAAAIA=" } }],
        [{ unitIndex: Number.MAX_SAFE_INTEGER }],
      ]);
    }).pipe(
      Effect.provide(
        layer(async (_url, init) => {
          requests.push(decodeBody(init?.body).args);
          return reply("note-1");
        }),
      ),
    );
  });

  for (const operation of ["create", "update", "remove"] as const) {
    for (const failure of [
      "lost_response",
      "invalid_json",
      "server_error",
      "http_error",
      "malformed_result",
    ] as const) {
      if (
        operation !== "create" &&
        failure !== "lost_response" &&
        failure !== "malformed_result"
      ) {
        continue;
      }
      it.effect(
        `${operation} keeps ${failure} uncertain without replay or sensitive diagnostics`,
        () => {
          let calls = 0;
          const diagnostics: Array<unknown> = [];
          return Effect.gen(function* () {
            const mutations = yield* NoteMutations;
            const request = {
              articleId: "article-1",
              selectedText: "",
              noteId: "note-1",
              content: secret,
              contentPlain: secret,
            };
            const exit = yield* mutations[operation](request).pipe(Effect.exit);
            expect(Exit.isFailure(exit)).toBe(true);
            if (Exit.isFailure(exit)) {
              const error = yield* Effect.failCause(exit.cause).pipe(
                Effect.flip,
              );
              expect(error).toMatchObject({
                _tag: "NoteMutation.Uncertain",
                reason:
                  failure === "malformed_result"
                    ? "malformed_result"
                    : "sdk_failure",
              });
              expect(Cause.pretty(exit.cause)).not.toContain(secret);
              expect(JSON.stringify(error)).not.toContain(secret);
            }
            expect(calls).toBe(1);
            expect(JSON.stringify(diagnostics)).not.toContain(secret);
          }).pipe(
            Effect.provide(
              Layer.merge(
                layer(async () => {
                  calls++;
                  switch (failure) {
                    case "lost_response":
                      throw new Error(secret);
                    case "invalid_json":
                      return new Response(secret);
                    case "server_error":
                      return Response.json(
                        {
                          status: "error",
                          errorMessage: secret,
                          errorData: secret,
                          logLines: [secret],
                        },
                        { status: 560 },
                      );
                    case "http_error":
                      return new Response(secret, { status: 503 });
                    case "malformed_result":
                      return reply(operation === "create" ? null : secret);
                  }
                }),
                Logger.layer([
                  Logger.make((entry) => {
                    diagnostics.push(entry.message);
                  }),
                ]),
              ),
            ),
          );
        },
      );
    }
  }
});
