import type { Native } from "@effect/ui-native";
import { Pressable } from "@effect/ui-native/kit";
import {
  filledButton,
  quietButton,
  sectionLabel,
  text,
  textButton,
  title,
} from "../../ui/pieces";
import { theme } from "../../ui/theme";
import { type } from "../../ui/type";
import {
  type Import,
  lovedAgo,
  type Minutes,
  type Offer,
  type Revisit,
  spoken,
} from "./deskData";
import { firstText } from "../../firstText";

const choices: ReadonlyArray<Minutes> = [5, 10, 20, 30];

export function timeChoices<M>(
  h: Native.H<M>,
  time: Minutes | null,
  onChoose: (minutes: Minutes) => NoInfer<M>,
) {
  return h.view
    .style({
      flexDirection: "row",
      flexWrap: "wrap",
      justifyContent: "space-between",
    })
    .children(
      ...choices.map((choice) => {
        const color =
          time === null || time === choice ? theme.ink : theme.muted;
        return Pressable(h, {
          props: { pressedStyle: { opacity: 0.55 } },
          onPress: onChoose(choice),
        })
          .key(`time-${choice}`)
          .prop("testID", `time-${choice}`)
          .prop("accessible", true)
          .prop("role", "button")
          .prop("accessibilityLabel", spoken(choice))
          .prop("accessibilityState", { selected: time === choice })
          .style({ minWidth: 44, minHeight: 52, justifyContent: "center" })
          .children(
            h.view
              .style({
                paddingBottom: 4,
                borderBottomWidth: 1.5,
                borderColor: time === choice ? theme.ink : "transparent",
              })
              .children(
                h.text
                  .style({ color, ...type.numeral })
                  .children(
                    choice === 30 ? "30+" : `${choice}`,
                    h.text
                      .style({ color, fontFamily: "system-ui", fontSize: 13 })
                      .children(" min"),
                  ),
              ),
          );
      }),
    );
}

export function offerCard<M>(
  h: Native.H<M>,
  offer: Offer,
  options: {
    readonly time: Minutes | null;
    readonly topic: string;
    readonly opening: boolean;
    readonly saved: boolean;
    readonly saving: boolean;
    readonly hasPrevious: boolean;
    readonly canSave: boolean;
    readonly onRead: M;
    readonly onAnother: M;
    readonly onAnyLength: M;
    readonly onSave: M;
    readonly onPrevious: M;
  },
) {
  const { time, topic } = options;
  const longer = offer.role === "longer";
  const offerHeading = () => {
    if (offer.role === "resume") return "Continue";
    if (offer.role === "best") return "Worth reading next";
    return offer.role === "topic"
      ? `About “${topic}”`
      : `For ${time === null ? "now" : spoken(time)}`;
  };
  const heading = offerHeading();
  const share: `${number}%` = `${Math.round(offer.progress * 100)}%`;
  const detail =
    offer.minutes === null
      ? `${offer.source} · ${share} read`
      : `${offer.source} · ${offer.minutes} min${offer.progress > 0 ? " left" : ""}`;
  const readLabel = () => {
    if (options.opening) return "Opening…";
    if (offer.role === "resume") return "Continue";
    return longer ? "Read it anyway" : "Read now";
  };
  return h.view.key(offer.id).children(
    longer && time !== null
      ? text(
          h,
          `Nothing fits in ${spoken(time)}.`,
          { ...type.subheadline, marginBottom: 10 },
          theme.soft,
        )
      : h.view.style({ marginBottom: 8 }).children(sectionLabel(h, heading)),
    h.view
      .style({ gap: 6 })
      .children(
        title(h, offer.title).prop("numberOfLines", 3),
        text(h, detail, type.footnote, theme.muted).prop("numberOfLines", 1),
      ),
    offer.progress > 0 &&
      h.view
        .style({
          height: 3,
          borderRadius: 2,
          marginTop: 12,
          backgroundColor: theme.rule,
        })
        .children(
          h.view.style({
            height: 3,
            borderRadius: 2,
            width: share,
            backgroundColor: theme.ink,
          }),
        ),
    offer.reason !== "" &&
      text(
        h,
        offer.reason,
        { ...type.subheadline, marginTop: 10 },
        theme.pencil,
      ).prop("numberOfLines", 2),
    h.view
      .style({ flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: 16 })
      .children(
        filledButton(h, {
          label: readLabel(),
          onPress: options.onRead,
          disabled: options.opening,
        }),
        quietButton(h, {
          label: longer ? "Any length" : "Another",
          onPress: longer ? options.onAnyLength : options.onAnother,
        }),
      ),
    h.view.style({ flexDirection: "row", gap: 24, marginTop: 2 }).children(
      options.canSave &&
        offer.articleId !== null &&
        textButton(h, {
          label: options.saved ? "Remove from Saved" : "Save for later",
          onPress: options.onSave,
          disabled: options.saving,
        }),
      options.hasPrevious &&
        textButton(h, { label: "Previous", onPress: options.onPrevious }),
    ),
  );
}

function importStep(step: string) {
  if (step === "point") return "Opening it for reading…";
  return step === "sections" ? "Finding its sections…" : "Reading the text…";
}

function importFailure(reason: string | null | undefined, kind: string) {
  switch (reason) {
    case "scanned":
      return "This PDF is scanned pages, with no text to read.";
    case "too_long":
      return `This ${kind} is larger or more complex than Lyrid can read.`;
    case "empty":
      return `Lyrid found no text it could read in this ${kind}.`;
    case "too_slow":
      return `This ${kind} took too long to read.`;
    case "protected":
      return "This file is protected. Choose a file without copy protection.";
    case "not_epub":
      return "This file isn’t a valid EPUB.";
    case null:
    case undefined:
    default:
      return `Lyrid couldn’t open this ${kind}. It may be damaged or protected.`;
  }
}

export function importCard<M>(
  h: Native.H<M>,
  item: Import,
  options: {
    readonly busy: boolean;
    readonly saved: boolean;
    readonly onRead: M;
    readonly onSave: M;
    readonly onDismiss: M;
    readonly onChooseAnother: M;
  },
) {
  const kind = item.format === "epub" ? "EPUB" : "PDF";
  const name = firstText(
    item.title?.trim(),
    kind === "EPUB" ? "Your EPUB" : item.fileName.replace(/\.[^.]+$/, ""),
  );
  const facts: Array<string> = [];
  if (kind === "PDF" && item.pages !== undefined)
    facts.push(`${item.pages} pages`);
  if (item.units !== undefined) {
    const each =
      item.minutes !== undefined && item.units > 0
        ? ` of about ${Math.max(1, Math.round(item.minutes / item.units))} min`
        : "";
    facts.push(
      `${item.units} ${kind === "EPUB" ? "reading sections" : "parts"}${each}`,
    );
  } else if (item.minutes !== undefined && item.minutes > 0) {
    facts.push(`${Math.round(item.minutes)} min`);
  }
  const ready = item.status === "ready";
  const failed = item.status === "failed";
  const importLabel = () => {
    if (ready) return "Ready to read";
    return failed ? `Couldn’t read this ${kind}` : `Reading in your ${kind}`;
  };
  return h.view.style({ gap: 10 }).children(
    sectionLabel(h, importLabel()),
    title(h, name).prop("numberOfLines", 3),
    item.author?.trim()
      ? text(h, item.author, type.subheadline, theme.soft)
      : false,
    ready &&
      facts.length > 0 &&
      text(h, facts.join(" · "), type.footnote, theme.muted),
    ready &&
      text(
        h,
        item.firstUnitTitle !== undefined && item.firstUnitMinutes !== undefined
          ? `Starts with “${item.firstUnitTitle}”, ${Math.round(item.firstUnitMinutes)} min.`
          : "Lyrid reads alongside you as you go.",
        type.subheadline,
        theme.pencil,
      ),
    failed &&
      text(
        h,
        `${importFailure(item.failure, kind)} Nothing was added to your library.`,
        type.subheadline,
        theme.pencil,
      ),
    !ready &&
      !failed &&
      text(h, importStep(item.step), type.subheadline, theme.pencil),
    ready &&
      item.articleId !== undefined &&
      h.view
        .style({
          flexDirection: "row",
          flexWrap: "wrap",
          gap: 10,
          marginTop: 6,
        })
        .children(
          filledButton(h, {
            label: "Start reading",
            onPress: options.onRead,
            disabled: options.busy,
          }),
          quietButton(h, {
            label: options.saved ? "Saved" : "Save for later",
            onPress: options.onSave,
            disabled: options.busy || options.saved,
          }),
        ),
    failed &&
      quietButton(h, {
        label: "Choose another file",
        onPress: options.onChooseAnother,
      }),
    (ready || failed) &&
      textButton(h, {
        label: "Dismiss",
        onPress: options.onDismiss,
        disabled: options.busy,
      }),
  );
}

export function revisitCard<M>(
  h: Native.H<M>,
  item: Revisit,
  options: {
    readonly busy: boolean;
    readonly onRead: M;
    readonly onSnooze: M;
  },
) {
  return h.view.style({ gap: 12 }).children(
    text(
      h,
      `Worth revisiting · loved ${lovedAgo(item.daysSinceLastRead)}`,
      type.subheadline,
    ),
    title(h, item.article.title, type.title2),
    h.view.style({ flexDirection: "row", flexWrap: "wrap", gap: 10 }).children(
      filledButton(h, {
        label: "Read again",
        onPress: options.onRead,
        disabled: options.busy,
      }),
      quietButton(h, {
        label: "Not now",
        onPress: options.onSnooze,
        disabled: options.busy,
      }),
    ),
  );
}

export function linkCard<M>(
  h: Native.H<M>,
  options: {
    readonly url: string;
    readonly signedIn: boolean;
    readonly busy: boolean;
    readonly problem: string | null;
    readonly needsText: boolean;
    readonly onRead: M;
    readonly onKeep: M;
    readonly onSignIn: M;
    readonly onAddText: M;
  },
) {
  const host = options.url.match(/^https?:\/\/([^/?#]+)/i)?.[1] ?? options.url;
  const saveLabel = () => {
    if (options.busy) return "Downloading…";
    return options.problem === null ? "Save to account and read" : "Try again";
  };
  return h.view.children(
    h.view.style({ marginBottom: 8 }).children(sectionLabel(h, "Your link")),
    title(h, host).prop("numberOfLines", 2),
    text(
      h,
      options.problem ??
        (options.signedIn
          ? "Saves the article to your account, then opens it."
          : "Sign in to save this article to your account."),
      { ...type.subheadline, marginTop: 10 },
      options.problem === null ? theme.pencil : theme.ink,
    ),
    h.view.style({ alignItems: "flex-start", marginTop: 16 }).children(
      options.signedIn
        ? filledButton(h, {
            label: saveLabel(),
            onPress: options.onRead,
            disabled: options.busy,
          })
        : filledButton(h, { label: "Sign in", onPress: options.onSignIn }),
    ),
    options.needsText &&
      textButton(h, { label: "Add its text", onPress: options.onAddText }),
    options.signedIn &&
      textButton(h, {
        label: "Save for later",
        onPress: options.onKeep,
        disabled: options.busy,
      }),
  );
}
