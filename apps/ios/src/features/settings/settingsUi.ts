import type { Native } from "@effect/ui-native";
import { Pressable, Switch } from "@effect/ui-native/kit";
import { alert, body, button, caption, colors } from "../kit";

export function card<M>(h: Native.H<M>) {
  return h.view.style({
    padding: 16,
    gap: 12,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 10,
  });
}

export function confirmBox<M>(
  h: Native.H<M>,
  options: {
    readonly title: string;
    readonly detail: string;
    readonly confirmLabel: string;
    readonly onConfirm: M;
    readonly onCancel: M;
    readonly danger?: boolean;
    readonly busy?: boolean;
    readonly error?: string | null;
  },
) {
  return h.view
    .style({
      padding: 16,
      gap: 12,
      borderWidth: 1,
      borderColor: options.danger === true ? colors.alert : colors.ink,
      borderRadius: 10,
    })
    .children(
      h.text
        .style({ color: colors.ink, fontSize: 18, fontWeight: "600" })
        .children(options.title),
      body(h, options.detail),
      options.error !== undefined &&
        options.error !== null &&
        alert(h, options.error),
      h.view
        .style({ flexDirection: "row", gap: 12, flexWrap: "wrap" })
        .children(
          button(h, options.confirmLabel, options.onConfirm, {
            primary: options.danger !== true,
            danger: options.danger === true,
            disabled: options.busy === true,
          }),
          button(h, "Cancel", options.onCancel, {
            disabled: options.busy === true,
          }),
        ),
    );
}

export function toggleRow<M>(
  h: Native.H<M>,
  options: {
    readonly label: string;
    readonly detail?: string;
    readonly checked: boolean;
    readonly disabled?: boolean;
    readonly onToggle: (checked: boolean) => M;
  },
) {
  return h.view
    .style({
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 12,
      paddingVertical: 6,
    })
    .children(
      h.view
        .style({ flex: 1, gap: 4 })
        .children(
          h.text
            .style({ color: colors.ink, fontSize: 17, fontWeight: "500" })
            .children(options.label),
          options.detail !== undefined && caption(h, options.detail),
        ),
      Switch(h, {
        props: {
          checked: options.checked,
          disabled: options.disabled === true,
        },
        onToggle: ({ checked }) => options.onToggle(checked),
      }),
    );
}

export function choiceRow<M>(
  h: Native.H<M>,
  options: {
    readonly id: string;
    readonly label: string;
    readonly detail?: string;
    readonly selected: boolean;
    readonly disabled?: boolean;
    readonly onPress: M;
  },
) {
  return Pressable(h, {
    props: {
      disabled: options.disabled === true,
      pressedStyle: { opacity: 0.7 },
    },
    onPress: options.onPress,
  })
    .key(options.id)
    .prop("accessible", true)
    .prop("role", "button")
    .prop("accessibilityLabel", options.label)
    .prop("accessibilityState", {
      selected: options.selected,
      disabled: options.disabled === true,
    })
    .style({
      paddingVertical: 12,
      paddingHorizontal: 14,
      gap: 4,
      borderWidth: options.selected ? 2 : 1,
      borderColor: options.selected ? colors.ink : colors.line,
      borderRadius: 8,
      opacity: options.disabled === true ? 0.5 : 1,
    })
    .children(
      h.text
        .style({
          color: colors.ink,
          fontSize: 16,
          fontWeight: options.selected ? "600" : "400",
        })
        .children(
          options.selected ? `${options.label} (Selected)` : options.label,
        ),
      options.detail !== undefined && caption(h, options.detail),
    );
}

const months = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

export function formatDay(ms: number): string {
  const date = new Date(ms);
  const month = months[date.getMonth()] ?? "";
  return `${month} ${date.getDate()}, ${date.getFullYear()}`;
}

export function formatAgo(ms: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - ms) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60)
    return minutes === 1 ? "1 minute ago" : `${minutes} minutes ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours === 1 ? "1 hour ago" : `${hours} hours ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return days === 1 ? "1 day ago" : `${days} days ago`;
  return formatDay(ms);
}
