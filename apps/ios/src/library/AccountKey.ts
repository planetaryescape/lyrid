import { Option, Schema } from "effect";
import {
  DEFAULT_SERVER_ORIGIN,
  type ServerOrigin,
} from "../discovery/ServerOrigin";
import { ReaderId } from "../identity/ReaderModels";

const decodeReaderId = Schema.decodeUnknownOption(ReaderId);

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
 * matching Swift `ReaderServer.localKey(_:)`.
 */
export function localAccountKey(
  serverOrigin: ServerOrigin,
  readerId: ReaderId,
): LocalAccountKey {
  return LocalAccountKey.make(
    serverOrigin === DEFAULT_SERVER_ORIGIN
      ? readerId
      : `${serverOrigin}|${readerId}`,
  );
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
