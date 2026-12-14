import { metadataTriggers } from "./metadataTriggers";
import { settleText } from "./sharedText";

metadataTriggers.register("articles", (ctx, change) =>
  settleText(ctx.innerDb, "articles", change.oldDoc, change.newDoc),
);
metadataTriggers.register("bookUnits", (ctx, change) =>
  settleText(ctx.innerDb, "bookUnits", change.oldDoc, change.newDoc),
);
