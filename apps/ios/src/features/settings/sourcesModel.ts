import { Redacted, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { AccountStatus } from "../../account/AccountApi";

export const FeedSubscription = Schema.Struct({
  _id: Schema.String,
  title: Schema.String,
  url: Schema.String,
  isActive: Schema.Boolean,
  lastFetchedAt: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  checkingSince: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  articleCount: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  checkRun: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  lastError: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

export const FeedCheck = Schema.Struct({
  active: Schema.Boolean,
  deadline: Schema.Finite,
  processed: Schema.Finite,
  run: Schema.Finite,
  total: Schema.NullOr(Schema.Finite),
});

export const FeedSuggestion = Schema.Struct({
  feedId: Schema.String,
  offered: Schema.Finite,
  opened: Schema.Finite,
});

export const ReadwiseProgress = Schema.Struct({
  active: Schema.Boolean,
  backfilling: Schema.Boolean,
  phase: Schema.String,
  scanned: Schema.Finite,
  imported: Schema.Finite,
  skipped: Schema.Finite,
});

export const ReadwiseStatus = Schema.Struct({
  connected: Schema.Boolean,
  unavailable: Schema.optionalKey(Schema.Boolean),
  source: Schema.NullOr(Schema.String),
  last4: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  checkedAt: Schema.NullOr(Schema.Finite),
  syncedAt: Schema.NullOr(Schema.Finite),
  pendingAnnotations: Schema.NullOr(Schema.Finite),
  progress: Schema.NullOr(ReadwiseProgress),
});

export const SourcesSnapshot = Schema.Struct({
  account: Schema.NullOr(Schema.String),
  origin: Schema.String,
  feeds: Schema.Array(FeedSubscription),
  check: Schema.NullOr(FeedCheck),
  suggestions: Schema.Array(FeedSuggestion),
  readwise: ReadwiseStatus,
  loadedAt: Schema.Finite,
});

export const AddOutcome = Schema.Struct({
  status: Schema.Literals(["created", "duplicate", "invalid"]),
  url: Schema.String,
  message: Schema.optionalKey(Schema.String),
});
export type AddOutcome = typeof AddOutcome.Type;

export const FeedEntry = Schema.Struct({
  url: Schema.String,
  title: Schema.String,
});
export type FeedEntry = typeof FeedEntry.Type;

export const RemovalChoice = Schema.Literals(["keep", "unread", "all"]);

export const FeedPreview = Schema.Struct({
  total: Schema.Finite,
  unread: Schema.Finite,
  unreadInReader: Schema.Finite,
  unreadShared: Schema.optionalKey(Schema.Finite),
  all: Schema.Finite,
  allInReader: Schema.Finite,
  allShared: Schema.optionalKey(Schema.Finite),
  partial: Schema.Boolean,
});

export const ReadwiseConnectedReply = Schema.Struct({
  last4: Schema.String,
});

export const removalChoices: ReadonlyArray<{
  readonly value: typeof RemovalChoice.Type;
  readonly title: string;
}> = [
  { value: "keep", title: "Keep all articles" },
  { value: "unread", title: "Remove unopened articles" },
  { value: "all", title: "Remove all without highlights or notes" },
];

const answer = {
  account: Schema.NullOr(Schema.String),
  confirmed: Schema.Boolean,
};

export const AppToken = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  last4: Schema.String,
  createdAt: Schema.Finite,
  lastUsedAt: Schema.NullOr(Schema.Finite),
});

export const Message = UiSchema.TaggedEnum({
  Back: {},
  OpenServer: {},
  OpenSignIn: {},
  Started: { status: AccountStatus, account: Schema.NullOr(Schema.String) },
  BindingChanged: { binding: Schema.NullOr(Schema.Finite) },
  Recheck: {},
  Loaded: { snapshot: SourcesSnapshot },
  LoadFailed: { message: Schema.String },
  Refresh: {},
  UrlChanged: { value: Schema.String },
  AddFeed: {},
  FeedAdded: {
    notice: Schema.String,
    cleared: Schema.Boolean,
    snapshot: SourcesSnapshot,
  },
  ActionFailed: { message: Schema.String },
  CheckNow: {},
  CheckStarted: {
    requestedRun: Schema.NullOr(Schema.Finite),
    snapshot: SourcesSnapshot,
  },
  ToggleFeed: { feedId: Schema.String, title: Schema.String },
  FeedToggled: { snapshot: SourcesSnapshot },
  KeepSuggestion: { feedId: Schema.String, title: Schema.String },
  SuggestionKept: { notice: Schema.String, snapshot: SourcesSnapshot },
  OpenRemoval: { feedId: Schema.String },
  CancelRemoval: {},
  RetryRemovalPreview: {},
  RemovalPreviewLoaded: { preview: FeedPreview },
  RemovalPreviewFailed: { message: Schema.String },
  SelectRemovalChoice: { choice: RemovalChoice },
  ConfirmRemoval: {},
  FeedRemoved: { notice: Schema.String, snapshot: SourcesSnapshot },
  RemoveFailed: { message: Schema.String },
  ReadwiseTokenChanged: { value: Schema.Redacted(Schema.String) },
  ConnectReadwise: {},
  ReadwiseConnected: { notice: Schema.String, snapshot: SourcesSnapshot },
  SyncReadwise: {},
  ReadwiseSynced: { notice: Schema.String, snapshot: SourcesSnapshot },
  AskDisconnectReadwise: {},
  DisconnectAnswered: answer,
  OpenApps: {},
  OpenOpmlImport: {},
  OpmlTextChanged: { value: Schema.String },
  ImportOpml: {},
  OpmlResult: {
    account: Schema.NullOr(Schema.String),
    outcomes: Schema.Array(AddOutcome),
    message: Schema.NullOr(Schema.String),
    snapshot: Schema.NullOr(SourcesSnapshot),
  },
  OpenOpmlDetails: {},
  OpenReadingList: { url: Schema.String },
  RetryTokens: {},
  TokensLoaded: {
    account: Schema.NullOr(Schema.String),
    tokens: Schema.Array(AppToken),
  },
  TokensFailed: {
    account: Schema.NullOr(Schema.String),
    message: Schema.String,
  },
  TokenNameChanged: { value: Schema.String },
  CreateToken: {},
  TokenCreated: {
    account: Schema.NullOr(Schema.String),
    id: Schema.String,
    token: Schema.Redacted(Schema.String),
    tokens: Schema.NullOr(Schema.Array(AppToken)),
  },
  TokenCreateFailed: { message: Schema.String },
  DismissCreatedToken: {},
  AskRevokeToken: { tokenId: Schema.String },
  RevokeAnswered: { tokenId: Schema.String, ...answer },
  TokenRevoked: { tokenId: Schema.String },
  TokenRevokeFailed: { message: Schema.String },
  ReadwiseDisconnected: { notice: Schema.String, snapshot: SourcesSnapshot },
});

export const SourcesModel = Schema.Struct({
  status: Schema.NullOr(AccountStatus),
  account: Schema.NullOr(Schema.String),
  binding: Schema.NullOr(Schema.Finite),
  loading: Schema.Boolean,
  problem: Schema.NullOr(Schema.String),
  snapshot: Schema.NullOr(SourcesSnapshot),
  feedUrl: Schema.String,
  busy: Schema.Boolean,
  notice: Schema.NullOr(Schema.String),
  actionProblem: Schema.NullOr(Schema.String),
  requestedRun: Schema.NullOr(Schema.Finite),
  removingFeedId: Schema.NullOr(Schema.String),
  removalChoice: RemovalChoice,
  removalPreview: Schema.NullOr(FeedPreview),
  removalPreviewLoading: Schema.Boolean,
  removalPreviewProblem: Schema.NullOr(Schema.String),
  removing: Schema.Boolean,
  removeProblem: Schema.NullOr(Schema.String),
  readwiseToken: Schema.Redacted(Schema.String),
  apps: Schema.Boolean,
  opmlOpen: Schema.Boolean,
  opmlDetails: Schema.Boolean,
  opmlText: Schema.String,
  opmlProblem: Schema.NullOr(Schema.String),
  opmlEntries: Schema.Array(FeedEntry),
  opmlOutcomes: Schema.Array(AddOutcome),
  tokens: Schema.NullOr(Schema.Array(AppToken)),
  tokensFailure: Schema.NullOr(Schema.String),
  tokenName: Schema.String,
  tokenBusy: Schema.Boolean,
  tokenProblem: Schema.NullOr(Schema.String),
  createdToken: Schema.NullOr(
    Schema.Struct({
      id: Schema.String,
      token: Schema.Redacted(Schema.String),
    }),
  ),
});
export type SourcesModel = typeof SourcesModel.Type;

export const emptyAccount: Omit<
  SourcesModel,
  "status" | "account" | "binding"
> = {
  loading: false,
  problem: null,
  snapshot: null,
  feedUrl: "",
  busy: false,
  notice: null,
  actionProblem: null,
  requestedRun: null,
  removingFeedId: null,
  removalChoice: "keep",
  removalPreview: null,
  removalPreviewLoading: false,
  removalPreviewProblem: null,
  removing: false,
  removeProblem: null,
  readwiseToken: Redacted.make(""),
  apps: false,
  opmlOpen: false,
  opmlDetails: false,
  opmlText: "",
  opmlProblem: null,
  opmlEntries: [],
  opmlOutcomes: [],
  tokens: null,
  tokensFailure: null,
  tokenName: "",
  tokenBusy: false,
  tokenProblem: null,
  createdToken: null,
};

export function parseFeedEntry(
  raw: string,
): { readonly url: string; readonly title: string } | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  try {
    const parsed = new URL(trimmed);
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      parsed.username.length > 0 ||
      parsed.password.length > 0 ||
      parsed.hostname.length === 0
    ) {
      return null;
    }
    parsed.hash = "";
    const title = parsed.hostname.replace(/^www\./, "");
    return { url: parsed.href, title };
  } catch {
    return null;
  }
}

export function hostOf(raw: string): string | null {
  try {
    return new URL(raw).hostname;
  } catch {
    return null;
  }
}

export function feedTrouble(
  lastError: string | null | undefined,
): string | null {
  if (!lastError) return null;
  if (lastError.includes("404") || lastError.includes("410")) {
    return "This feed is no longer at this address. Find its new address, or unsubscribe.";
  }
  if (
    lastError.includes("401") ||
    lastError.includes("403") ||
    lastError.includes("429")
  ) {
    return "The site refused the last check. Lyrid tries again later.";
  }
  return "The last check didn't finish. Lyrid tries again later.";
}

export function isReadwiseRefused(error: string | null): boolean {
  if (error === null) return false;
  const lower = error.toLowerCase();
  return (
    lower.includes("401") ||
    lower.includes("403") ||
    lower.includes("token") ||
    lower.includes("unauthor")
  );
}

export function readwiseTrouble(error: string | null): string | null {
  if (error === null) return null;
  return isReadwiseRefused(error)
    ? "Readwise no longer accepts your token. Connect again with a new one."
    : "The last sync stopped before the end. Your articles are safe.";
}

export function isCheckingNow(
  snapshot: typeof SourcesSnapshot.Type | null,
  requestedRun: number | null,
): boolean {
  if (snapshot === null) return false;
  if (requestedRun !== null && requestedRun > (snapshot.check?.run ?? 0)) {
    return true;
  }
  if (snapshot.check !== null) {
    return snapshot.check.active && snapshot.check.deadline > snapshot.loadedAt;
  }
  const latest = snapshot.feeds.reduce<number | null>((best, feed) => {
    const since = feed.checkingSince ?? null;
    if (since === null) return best;
    return best === null || since > best ? since : best;
  }, null);
  return latest !== null && latest + 600_000 > snapshot.loadedAt;
}

export function shareLinkNote(shared: number, partial: boolean): string {
  if (shared > 0) {
    const amount = partial ? `at least ${shared}` : String(shared);
    return ` Share links to ${amount} of them stop working.`;
  }
  return partial ? " Any share links to them stop working." : "";
}

export function attentionSummary(errors: number): string {
  if (errors <= 0) return "all active feeds healthy";
  return errors === 1 ? "1 needs attention" : `${errors} need attention`;
}

export function feedStatus(
  paused: boolean,
  waiting: boolean,
  checking: boolean,
  troubled: boolean,
): string {
  if (paused) return "Paused";
  if (waiting) return "Waiting to check...";
  if (checking) return "Checking...";
  return troubled ? "Needs attention" : "Healthy";
}

export function previewDetail(
  preview: typeof FeedPreview.Type,
  choice: typeof RemovalChoice.Type,
): string {
  const count = {
    keep: preview.total,
    unread: preview.unread,
    all: preview.all,
  }[choice];
  const quantity = preview.partial ? `At least ${count}` : String(count);
  const noun = count === 1 && !preview.partial ? "article" : "articles";
  if (choice === "keep") {
    return `${quantity} ${noun} will stay in your library.`;
  }
  const reader =
    choice === "unread" ? preview.unreadInReader : preview.allInReader;
  const overlap =
    reader > 0 ? ` ${reader} also came from Readwise Reader.` : "";
  const shared =
    (choice === "unread" ? preview.unreadShared : preview.allShared) ?? 0;
  const links = shareLinkNote(shared, preview.partial);
  const protectedNote =
    choice === "unread"
      ? "Anything you opened, saved, loved or marked stays."
      : "Articles with highlights or notes stay.";
  return `${quantity} ${noun} will leave your library.${overlap}${links} ${protectedNote}`;
}
