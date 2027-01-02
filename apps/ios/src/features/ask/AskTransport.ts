import { Effect, Option, Schema } from "effect";
import { AccountApiError } from "../../account/AccountApi";
import { postJson } from "../../account/postJson";
import { AccountSessionHost } from "../../app/AccountSessionHost";
import type { AuthSessionInterface } from "../../auth/AuthSession";

const ErrorBody = Schema.Struct({
  error: Schema.optionalKey(Schema.String),
});
const decodeErrorBody = Schema.decodeUnknownOption(ErrorBody);

const signedOut = new AccountApiError({
  reason: "signed_out",
  message: "Sign in to ask your library.",
});

const offline = new AccountApiError({
  reason: "offline",
  message: "Could not reach your server. Check your connection and try again.",
});

const failed = new AccountApiError({
  reason: "failed",
  message: "Something went wrong. Try again.",
});

const emptyReply = new AccountApiError({
  reason: "failed",
  message: "No answer came back. Try again.",
});

const sendRequest = Effect.fnUntraced(function* (
  session: AuthSessionInterface,
  path: string,
  payload: unknown,
) {
  const credential = yield* session
    .acquireToken()
    .pipe(
      Effect.mapError((error) =>
        error._tag === "Auth.Offline" ? offline : signedOut,
      ),
    );
  const { server } = yield* session.currentState;
  const response = yield* postJson(
    `${server.convexSiteUrl}${path}`,
    credential.token,
    payload,
  ).pipe(
    Effect.map((reply) => ({
      status: reply.status,
      body: reply.body,
      model: reply.headers["x-companion-model"] ?? null,
      signInAgain: reply.headers["x-reader-prework-rejection"] === "auth",
    })),
    Effect.mapError(() => offline),
    Effect.timeoutOrElse({
      duration: "3 minutes",
      orElse: () => Effect.fail(offline),
    }),
  );
  return { ...response, credential };
});

function parseErrorMessage(body: string): string | null {
  const trimmed = body.trim();
  if (!trimmed) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    const decoded = decodeErrorBody(parsed);
    if (Option.isSome(decoded) && decoded.value.error) {
      return decoded.value.error;
    }
  } catch {
    if (trimmed.length <= 240 && !trimmed.startsWith("<")) {
      return trimmed;
    }
  }
  return null;
}

export const postSiteEndpoint = (
  path: string,
  payload: unknown,
): Effect.Effect<
  { readonly text: string; readonly model: string | null },
  AccountApiError,
  AccountSessionHost
> =>
  Effect.gen(function* () {
    const host = yield* AccountSessionHost;
    const binding = yield* host.currentBinding;
    if (Option.isNone(binding)) return yield* signedOut;
    const session = yield* host
      .sessionFor(binding.value.id)
      .pipe(Effect.mapError(() => signedOut));

    let response = yield* sendRequest(session, path, payload);
    if (response.status === 401 && response.signInAgain) {
      yield* session.invalidateToken(
        response.credential.scope,
        response.credential.token,
      );
      response = yield* sendRequest(session, path, payload);
    }

    if (response.status === 401 && response.signInAgain) {
      return yield* signedOut;
    }

    if (response.status !== 200) {
      const serverMessage = parseErrorMessage(response.body);
      return yield* serverMessage !== null
        ? new AccountApiError({ reason: "refused", message: serverMessage })
        : failed;
    }

    const text = response.body.trim();
    if (!text) return yield* emptyReply;
    return { text, model: response.model };
  });

export function extractCitedArticleIds(answer: string): ReadonlyArray<string> {
  const ids: Array<string> = [];
  const pattern = /\]\(\/read\/([A-Za-z0-9_-]+)[^)\s]*\)/g;
  for (const match of answer.matchAll(pattern)) {
    const id = match[1];
    if (id && !ids.includes(id)) {
      ids.push(id);
      if (ids.length >= 8) break;
    }
  }
  return ids;
}

export function formatAnswerText(answer: string): string {
  return answer.replace(/\[([^\]]+)\]\(\/read\/[A-Za-z0-9_-]+[^)\s]*\)/g, "$1");
}

export function splitParagraphs(content: string): ReadonlyArray<string> {
  return content
    .split(/\n\n+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .slice(0, 4000);
}

export function clipText(text: string, limit: number): string {
  return text.length > limit ? text.slice(0, limit) : text;
}
