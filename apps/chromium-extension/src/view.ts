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
          status: "Saved to reader. AI processing may still be pending.",
          readUrl:
            current && state.config
              ? safeReadUrl(item.receipt, state.config.origin)
              : null,
          canRetry: false,
        };
      }
      let status = "Queued locally, waiting to send.";
      if (item.binding !== state.config?.binding)
        status =
          "Paused: restore original reader and token, or remove this capture.";
      else if (state.authBlocked)
        status =
          "Authorization refused. Check or replace the token in settings. Replacing it will not rebind old captures.";
      else if (item.problem === "auth")
        status =
          "Authorization refused. Save valid original credentials, then retry.";
      else if (item.problem === "rejected")
        status =
          "Reader refused this request. Check reader/API compatibility before retrying.";
      else if (item.problem === "response")
        status =
          "Unrecognized reader response. May already be saved; retry preserves identity.";
      else if (item.attempts >= MAX_ATTEMPTS)
        status =
          "Automatic retries exhausted. Capture retained. Retry manually or remove.";
      else if (item.problem === "rate" || item.problem === "network")
        status = `Queued locally. Retry after ${new Date(item.nextAt).toLocaleString()}.`;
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
