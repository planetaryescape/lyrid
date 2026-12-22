import type { api } from "@lyrid/backend/convex/_generated/api";
import type { FunctionArgs } from "convex/server";

type Reason = FunctionArgs<typeof api.shares.report>["reason"];

export const reportReasons: { id: Reason; label: string }[] = [
  { id: "copyright", label: "It copies my work" },
  { id: "private", label: "It shows private information" },
  { id: "harmful", label: "It is harmful or illegal" },
  { id: "other", label: "Something else" },
];

export const reportLabel = (reason: Reason) =>
  reportReasons.find(({ id }) => id === reason)?.label ?? reason;
