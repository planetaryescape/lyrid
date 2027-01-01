import { Option, Result, Schema } from "effect";
import {
  DEFAULT_SERVER_ORIGIN,
  type ServerOrigin,
} from "../discovery/ServerOrigin";
import { ReaderId } from "../identity/ReaderModels";

const decodeReaderId = Schema.decodeUnknownOption(ReaderId);

/**
 * Typed failure returned when a hosted `ReaderId` contains the custom-server
 * `|` delimiter and would alias a custom-server key or fail to round-trip.
 * Never includes the raw reader ID.
 */
export class InvalidLocalAccountKey extends Schema.TaggedError<
  InvalidLocalAccountKey,
  { readonly brand: unique symbol }
>()("Library.InvalidLocalAccountKey", {}) {}

/**
 * Swift-compatible `Story.accountID` key isolating local downloads per server
 * origin and reader (`readerId` on `DEFAULT_SERVER_ORIGIN`,
 * `${origin}|${readerId}` on custom servers).
 */
export const LocalAccountKey = Schema.NonEmptyString.pipe(
  Schema.brand("LocalAccountKey"),
);
export type LocalAccountKey = typeof LocalAccountKey.Type;

/**
 * Formats the local `Story.accountID` key for `(serverOrigin, readerId)`,
 * matching Swift `ReaderServer.localKey(_:)`. Rejects hosted `readerId` values
 * containing `|` with `InvalidLocalAccountKey` so a hosted ID cannot alias a
 * custom-server key or fail to round-trip through `remoteReaderId`.
 */
export function localAccountKey(
  serverOrigin: ServerOrigin,
  readerId: ReaderId,
): Result.Result<LocalAccountKey, InvalidLocalAccountKey> {
  if (serverOrigin === DEFAULT_SERVER_ORIGIN) {
    return readerId.includes("|")
      ? Result.fail(new InvalidLocalAccountKey())
      : Result.succeed(LocalAccountKey.make(readerId));
  }
  return Result.succeed(LocalAccountKey.make(`${serverOrigin}|${readerId}`));
}

/**
 * Extracts the remote `ReaderId` for `serverOrigin` from a persisted local
 * account key, matching Swift `ReaderServer.remoteKey(_:)`. Rejects `|` keys
 * on hosted, mismatched origins or ports on custom servers, and empty IDs.
 */
export function remoteReaderId(
  serverOrigin: ServerOrigin,
  accountId: string,
): Option.Option<ReaderId> {
  if (serverOrigin === DEFAULT_SERVER_ORIGIN) {
    return accountId.includes("|") ? Option.none() : decodeReaderId(accountId);
  }
  const prefix = `${serverOrigin}|`;
  return accountId.startsWith(prefix)
    ? decodeReaderId(accountId.slice(prefix.length))
    : Option.none();
}
