import { parseReaderOrigin } from "@marginalia/capture/contract";
import { Result, Schema } from "effect";
import { replySchema, type View } from "./protocol";

function requiredElement(id: string): HTMLElement {
  const element = document.getElementById(id);
  if (!element) throw new Error("Missing popup element");
  return element;
}
const message = requiredElement("message");
const items = requiredElement("items");
const origin = requiredElement("origin");
const token = requiredElement("token");
if (
  !(origin instanceof HTMLInputElement) ||
  !(token instanceof HTMLInputElement)
) {
  throw new Error("Missing settings fields");
}
const originInput = origin;
const tokenInput = token;

async function command(input: unknown) {
  try {
    const raw: unknown = await chrome.runtime.sendMessage(input);
    const result = Schema.decodeUnknownResult(replySchema)(raw, {
      onExcessProperty: "error",
    });
    if (Result.isFailure(result)) {
      message.textContent =
        "Unrecognized extension response. Nothing was confirmed.";
      return;
    }
    if (result.success.message) message.textContent = result.success.message;
    if (result.success.view) render(result.success.view);
  } catch {
    message.textContent =
      "Extension unavailable. Reopen to check the local outbox.";
  }
}

function button(label: string, action: () => Promise<void>): HTMLButtonElement {
  const element = document.createElement("button");
  element.type = "button";
  element.textContent = label;
  element.addEventListener("click", () => {
    action().catch(() => {
      message.textContent =
        "Operation failed. Local captures have not been confirmed changed.";
    });
  });
  return element;
}

function render(view: View) {
  if (document.activeElement !== originInput) originInput.value = view.origin;
  items.replaceChildren();
  if (!view.items.length) {
    const empty = document.createElement("li");
    empty.textContent = "No local captures.";
    items.append(empty);
  }
  for (const item of view.items) {
    const row = document.createElement("li");
    const title = document.createElement("strong");
    title.textContent = item.title;
    const status = document.createElement("p");
    status.textContent = item.status;
    row.append(title, status);
    if (item.readUrl) {
      const readUrl = item.readUrl;
      row.append(
        button("Open saved article", async () => {
          await chrome.tabs.create({ url: readUrl });
        }),
      );
    }
    if (item.canRetry)
      row.append(
        button("Retry", async () => {
          await command({ type: "retry", id: item.id });
          await command({ type: "pump" });
        }),
      );
    row.append(
      button("Remove local item", () =>
        command({ type: "remove", id: item.id }),
      ),
    );
    items.append(row);
  }
}

requiredElement("capture").addEventListener("click", () => {
  message.textContent = "Extracting the active page. Not yet queued.";
  command({ type: "capture" })
    .then(() => command({ type: "pump" }))
    .catch(() => {});
});
requiredElement("config").addEventListener("submit", (event) => {
  event.preventDefault();
  const reader = parseReaderOrigin(originInput.value);
  if (!reader) {
    message.textContent =
      "Enter an HTTPS reader origin without a path, query, fragment or credentials.";
    return;
  }
  message.textContent =
    "Waiting for Chromium's permission prompt. Approve only the intended reader origin.";
  chrome.permissions
    .request({ origins: [`${reader}/*`] })
    .then(async (allowed) => {
      if (!allowed) {
        message.textContent =
          "Reader permission was not granted. Settings unchanged.";
        return;
      }
      const value = tokenInput.value;
      tokenInput.value = "";
      await command({ type: "configure", origin: reader, token: value });
    })
    .catch(() => {
      tokenInput.value = "";
      message.textContent =
        "Could not obtain reader permission. Settings unchanged.";
    });
});
requiredElement("clear").addEventListener("click", () => {
  if (
    confirm(
      "Remove all locally retained captures? Pending articles may not be saved on the reader.",
    )
  ) {
    command({ type: "clear" }).catch(() => {});
  }
});
requiredElement("disconnect").addEventListener("click", () => {
  command({ type: "disconnect" }).catch(() => {});
});
chrome.storage.onChanged.addListener((_changes, area) => {
  if (area === "local") command({ type: "status" }).catch(() => {});
});
command({ type: "status" }).catch(() => {});
