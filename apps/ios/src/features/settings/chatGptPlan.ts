import type { Native } from "@effect/ui-native";
import { problem, text } from "../../ui/pieces";
import { theme } from "../../ui/theme";
import { type } from "../../ui/type";
import { cell, infoCell, pressCell, section } from "./rows";
import { Message } from "./settingsMessage";
import { type ChatGptStatus, type SettingsModel } from "./settingsModel";

export const chatGptUsageUrl = "https://chatgpt.com/settings/usage";

type H = Native.H<typeof Message.Type>;

export function chatGptStatusLabel(status: ChatGptStatus): string {
  switch (status) {
    case "connected":
      return "Connected";
    case "reconnect":
      return "Reconnect needed";
    case "plan_disabled":
      return "Plan usage not enabled";
    case "unavailable":
      return "Unavailable";
    case "paused":
      return "Paused";
  }
}

export function chatGptPlanSection(h: H, model: SettingsModel) {
  const plan = model.snapshot?.chatgpt ?? null;
  if (plan === null) return false as const;
  const connection = plan.connection;
  const busy = model.chatgptBusy;
  const working = busy !== null;
  const browser = plan.signIn === "browser";
  const connectTitle = (consent: boolean) => {
    if (busy === "connect") return "Connecting…";
    return consent ? "Allow plan usage" : "Continue with ChatGPT";
  };
  const connect = (consent: boolean) =>
    pressCell(h, {
      id: "chatgpt-connect",
      title: connectTitle(consent),
      disabled: working,
      onPress: Message.AskConnectChatGpt({ consent }),
    });
  const manage = pressCell(h, {
    id: "chatgpt-usage",
    title: "Manage usage",
    onPress: Message.OpenAddress({ url: chatGptUsageUrl }),
  });
  const disconnect = pressCell(h, {
    id: "chatgpt-disconnect",
    title: busy === "disconnect" ? "Disconnecting…" : "Disconnect ChatGPT",
    danger: true,
    disabled: working,
    onPress: Message.AskDisconnectChatGpt(),
  });
  const refresh = pressCell(h, {
    id: "chatgpt-refresh",
    title: busy === "models" ? "Refreshing…" : "Refresh models",
    disabled: working,
    onPress: Message.RefreshChatGptModels(),
  });
  const resume = pressCell(h, {
    id: "chatgpt-resume",
    title: busy === "resume" ? "Resuming…" : "Resume plan usage",
    disabled: working,
    onPress: Message.ResumeChatGpt(),
  });
  const appBlocked = cell(h).children(
    text(
      h,
      "ChatGPT sign-in isn’t available in this app yet.",
      type.footnote,
      theme.muted,
    ),
  );

  const rows: Array<ReturnType<typeof cell<typeof Message.Type>> | false> = [
    connection === null &&
      cell(h).children(
        text(
          h,
          "Sign in with your ChatGPT plan for answers, definitions and margin notes without a key. Eligible requests count toward your plan.",
          type.footnote,
          theme.muted,
        ),
      ),
    connection === null && (browser ? connect(false) : appBlocked),
    connection !== null &&
      infoCell(
        h,
        chatGptStatusLabel(connection.status),
        connection.email ?? undefined,
      ),
    connection !== null &&
      connection.message !== null &&
      cell(h).children(text(h, connection.message, type.footnote, theme.muted)),
    connection !== null &&
      connection.limit !== null &&
      connection.limit.until > Date.now() &&
      cell(h).children(
        text(
          h,
          `${connection.limit.message} Check your usage before you resume.`,
          type.footnote,
          theme.muted,
        ),
      ),
    connection !== null &&
      connection.status === "connected" &&
      connection.models === 0 &&
      cell(h).children(
        text(
          h,
          "ChatGPT didn’t return any models. Refresh to try again.",
          type.footnote,
          theme.muted,
        ),
      ),
    connection !== null && connection.status === "connected" && refresh,
    connection !== null && connection.status === "paused" && resume,
    connection !== null &&
      connection.status === "reconnect" &&
      (browser ? connect(false) : appBlocked),
    connection !== null &&
      connection.status === "plan_disabled" &&
      (browser ? connect(true) : appBlocked),
    connection !== null && manage,
    connection !== null && disconnect,
    model.chatgptNotice !== null &&
      cell(h).children(
        text(h, model.chatgptNotice, type.footnote, theme.muted),
      ),
    connection !== null &&
      model.deviceOnly &&
      connection.status === "connected" &&
      cell(h).children(
        text(
          h,
          "Paused while using this device only",
          type.footnote,
          theme.muted,
        ),
      ),
    model.chatgptProblem !== null &&
      cell(h).children(problem(h, model.chatgptProblem)),
  ];

  return section(
    h,
    {
      id: "chatgpt-plan",
      header: "Use your ChatGPT plan",
      footer:
        "Use an existing plan for Ask, definitions and margin notes without a key. If the connection fails, Lyrid can try an offline answer. Voice, search and library indexing use separate services.",
    },
    rows,
  );
}
