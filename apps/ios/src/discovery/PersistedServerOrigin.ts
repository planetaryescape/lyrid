import { Schema } from "effect";
import { ServerOrigin } from "./ServerOrigin";

export const PersistedServerOrigin = ServerOrigin.check(
  Schema.isPattern(/^https:\/\/[a-z0-9._~!$&'()+,;=:[\]-]+$/),
).pipe(Schema.brand("PersistedServerOrigin"));
export type PersistedServerOrigin = typeof PersistedServerOrigin.Type;
