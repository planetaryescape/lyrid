import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { addReader } from "../owner";
import { at, type SampleAccount, staySignedIn } from "./harness";

type Requests = {
  pending: { _id: Id<"accessRequests">; email: string }[];
};

export async function admitPeople(account: SampleAccount) {
  const { t, reply, call } = account;
  at("2026-05-12", "11:00");
  const asks = [
    { name: "Sample Reader One", email: "one@example.com" },
    { name: "Sample Reader Two", email: "two@example.com" },
    {
      name: "Sample Reader Three",
      email: "three@example.com",
      note: "I keep a notebook beside every gauge I own.",
    },
    { name: "Sample Reader Four", email: "four@example.com" },
  ];
  for (const ask of asks) await t.mutation(api.waitlist.request, ask);
  const { pending } = await call<Requests>("query", "waitlist:listRequests");
  const asked = (email: string) => {
    const found = pending.find((row) => row.email === email);
    if (!found) throw new Error(`${email} did not ask`);
    return { requestId: found._id };
  };
  await reply("action", "waitlist:approve", asked("one@example.com"));
  await call("action", "waitlist:approve", asked("four@example.com"));
  await reply("mutation", "waitlist:decline", asked("two@example.com"));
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
