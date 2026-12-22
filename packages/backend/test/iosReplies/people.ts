import { addReader } from "../owner";
import { at, type SampleAccount, staySignedIn } from "./harness";

export async function admitPeople(account: SampleAccount) {
  const { t } = account;
  at("2026-05-12", "11:00");
  await addReader(t as never, {
    email: "paused@example.com",
    status: "disabled",
  });
  const guest = await addReader(t as never, { email: "guest@example.com" });
  await staySignedIn(t, "guest@example.com");
  await t.run(async (ctx) => {
    for (const { _id, status } of await ctx.db.query("readers").collect())
      await ctx.db.patch(
        _id,
        status === "active"
          ? { email: "guest@example.com", name: "Sample Guest" }
          : { email: "paused@example.com", name: "Sample Paused Reader" },
      );
  });
  return guest;
}

export async function connectServices(account: SampleAccount) {
  const { reply, call } = account;
  at("2026-05-12", "11:30");
  await reply("action", "speechConnections:connect", {
    provider: "xai",
    key: "sample-voice-key-for-tests-47VS",
    allowProcessing: true,
  });
  await reply("action", "readwise:connect", { token: "sample-readwise-token" });
  await reply("action", "readwise:syncNow");
  await reply("action", "apiTokens:create", { name: "Laptop" });
  await call("action", "apiTokens:create", { name: "Old tablet" });
}
