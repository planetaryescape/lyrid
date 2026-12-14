import { safeReadUrl } from "@marginalia/capture/contract";
import { MAX_ATTEMPTS } from "@marginalia/capture/outbox";
import type { View } from "./protocol";
import type { State } from "./storage";

export function view(state: State): View {
  return {
    origin: state.config?.origin ?? "",
    binding: state.config?.binding ?? "",
    authBlocked: state.authBlocked,
    items: state.items.map((item) => {
      if (item.kind === "saved") {
        const current = item.binding === state.config?.binding;
        return {
          id: item.externalId,
          title: item.title,
          status: "In your library.",
          readUrl:
            current && state.config
              ? safeReadUrl(item.receipt, state.config.origin)
              : null,
          canRetry: false,
        };
      }
      let status = "Waiting to send.";
      if (item.binding !== state.config?.binding)
        status = "Saved with different reader settings, so it stays here.";
      else if (state.authBlocked) status = "Waiting for you to sign in again.";
      else if (item.problem === "auth")
        status = "The reader asked for a new sign-in.";
      else if (item.problem === "rejected")
        status = "The reader refused this page.";
      else if (item.problem === "response")
        status =
          "The reader's reply wasn't understood. It may already be saved.";
      else if (item.attempts >= MAX_ATTEMPTS)
        status = "Not sent after several tries. Try again or remove it.";
      else if (item.problem === "network" && item.attempts > 0)
        status = "Waiting for a connection.";
      else if (item.problem === "rate" && item.nextAt > Date.now())
        status = "Waiting a moment before the next try.";
      return {
        id: item.article.externalId,
        title: item.article.title,
        status,
        readUrl: null,
        canRetry: item.binding === state.config?.binding && !state.authBlocked,
      };
    }),
  };
}
