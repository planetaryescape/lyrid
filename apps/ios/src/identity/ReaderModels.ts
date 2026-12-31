import { Schema } from "effect";

export const ReaderId = Schema.NonEmptyString.pipe(Schema.brand("ReaderId"));
export type ReaderId = typeof ReaderId.Type;

/** Admitted Lyrid reader identity resolved from `auth:currentReader` and `readerBootstrap:readerKey`. */
export const AdmittedReader = Schema.Struct({
  readerId: ReaderId,
  isOwner: Schema.Boolean,
});
export interface AdmittedReader extends Schema.Schema.Type<
  typeof AdmittedReader
> {}
