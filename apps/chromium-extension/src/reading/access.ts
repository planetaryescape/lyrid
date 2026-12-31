import { Effect, Redacted } from "effect";
import { revoke, token } from "../connection";
import { address, rebindPages, session } from "../page-session";
import type { Reply, SavedDocument } from "../protocol";
import { readerPermission } from "../reader-permission";
import { decodeState } from "../storage";
import type {
  FrameKeyReply,
  RestoreAccessReply,
  SessionReply,
  View,
} from "./bridge";

type Sender = chrome.runtime.MessageSender;
type Run = (input: unknown) => Promise<Reply>;
type Grant = {
  tabId: number;
  documentId: string;
  page: SavedDocument;
  view: View;
  expires: number;
};
const grants = new Map<string, Grant>();
const inactive: SessionReply = {
  ok: false,
  reason: "inactive",
  message: "Click Lyrid to work on this page again.",
};
const accessNeeded: SessionReply = {
  ok: false,
  reason: "needs_access",
  message: "Lyrid needs your permission to show notes and answers here.",
};

export async function settings() {
  const state = await Effect.runPromise(
    decodeState((await chrome.storage.local.get("outbox")).outbox),
  );
  const config = state.config;
  if (
    !config ||
    !(await chrome.permissions.contains({
      origins: [readerPermission(config.origin)],
    }))
  )
    return;
  return {
    origin: config.origin,
    token: Redacted.value(config.token),
    binding: config.binding,
  };
}

async function valid({ tabId, documentId, page }: Grant) {
  const [top] = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [0] },
    func: () => location.href,
  });
  if (top?.documentId !== documentId || address(top?.result ?? "") !== page.url)
    return false;
  const [current, tab] = await Promise.all([
    session(tabId),
    chrome.tabs.get(tabId),
  ]);
  return (
    current?.articleId === page.articleId &&
    current.binding === page.binding &&
    current.url === page.url &&
    current.readUrl === page.readUrl &&
    address(tab.url ?? "") === page.url &&
    (!tab.pendingUrl || address(tab.pendingUrl) === page.url)
  );
}

export async function frameKey(
  sender: Sender,
  view: unknown,
): Promise<FrameKeyReply> {
  const tabId = sender.tab?.id;
  if (
    sender.frameId !== 0 ||
    !sender.documentId ||
    tabId === undefined ||
    (view !== "panel" && view !== "margin")
  )
    return { ok: false };
  const page = await session(tabId);
  if (!page || address(sender.url ?? "") !== page.url) return { ok: false };
  const key = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  grants.set(key, {
    tabId,
    page,
    documentId: sender.documentId,
    view,
    expires: Date.now() + 30000,
  });
  setTimeout(() => grants.delete(key), 30000);
  return { ok: true, key };
}

function readingUrl(sender: Sender) {
  if (
    !sender.url ||
    !sender.documentId ||
    !sender.frameId ||
    sender.id !== chrome.runtime.id ||
    sender.tab?.id === undefined
  )
    return;
  const url = new URL(sender.url);
  if (address(url.href) !== chrome.runtime.getURL("reading.html")) return;
  return new URLSearchParams(url.hash.slice(1));
}
const challenge = (tabId: number, id: string) =>
  `reading-access-${tabId}-${id}`;
type Challenge = {
  grant: Grant;
  key: string;
  restored?: boolean;
  reconnected?: boolean;
};

async function renewChallenges(
  previous: string,
  binding: string,
  slot: string,
) {
  const updates: Record<string, Challenge> = {};
  for (const [name, entry] of Object.entries(
    await chrome.storage.session.get(null),
  )) {
    if (!name.startsWith("reading-access-")) continue;
    const challenge = entry as Challenge;
    const { grant, key } = challenge;
    if (
      grant.page.binding !== previous ||
      grant.expires <= Date.now() ||
      challenge.restored
    )
      continue;
    const restored = slot === name;
    updates[name] = {
      key,
      restored,
      reconnected: !restored,
      grant: {
        ...grant,
        page: { ...grant.page, binding },
        expires: restored ? Date.now() + 30000 : grant.expires,
      },
    };
  }
  await chrome.storage.session.set(updates);
}

async function probe(origin: string, credential: string, id: string) {
  const response = await fetch(
    `${origin}/api/v1/articles/${encodeURIComponent(id)}/reading`,
    {
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      headers: { authorization: `Bearer ${credential}` },
      signal: AbortSignal.timeout(4000),
    },
  );
  if (
    response.status === 403 &&
    (await response.json()).code === "reading_access_needed"
  )
    return "needs_access";
  if (response.ok && (await response.json()).articleId === id) return "allowed";
  return "unavailable";
}

async function readingSession(
  sender: Sender,
  key: unknown,
  run: Run,
): Promise<SessionReply> {
  const params = readingUrl(sender);
  if (
    typeof key !== "string" ||
    !params ||
    params.get("key") !== key ||
    !sender.documentId
  )
    return inactive;
  const slot = challenge(sender.tab!.id!, sender.documentId);
  let grant = grants.get(key);
  if (grant) {
    if (
      grant.expires <= Date.now() ||
      grant.tabId !== sender.tab?.id ||
      params.get("view") !== grant.view
    )
      return inactive;
    grants.delete(key);
  } else {
    const value = (await chrome.storage.session.get(slot))[slot] as
      | Challenge
      | undefined;
    if (
      !value?.restored ||
      value.grant.tabId !== sender.tab?.id ||
      value.grant.view !== params.get("view") ||
      value.key !== key ||
      value.grant.expires <= Date.now()
    )
      return inactive;
    await chrome.storage.session.remove(slot);
    grant = value.grant;
  }
  const { page } = grant;
  const config = await settings();
  if (
    !config ||
    config.binding !== page.binding ||
    config.origin !== new URL(page.readUrl).origin ||
    !(await valid(grant))
  )
    return inactive;
  const status = await run({ type: "status" });
  if (
    !status.ok ||
    status.view?.binding !== config.binding ||
    status.view.authBlocked
  )
    return inactive;
  const access = await probe(config.origin, config.token, page.articleId).catch(
    () => "unavailable",
  );
  if (!(await valid(grant)) || (await settings())?.binding !== config.binding)
    return inactive;
  if (access !== "allowed") {
    await chrome.storage.session.set({
      [slot]: {
        key,
        grant: { ...grant, expires: Date.now() + 600000 },
      } satisfies Challenge,
    });
    if (access === "needs_access") return accessNeeded;
  }
  return {
    ok: true,
    session: {
      tabId: grant.tabId,
      origin: config.origin,
      token: config.token,
      articleId: page.articleId,
      readUrl: page.readUrl,
      title: page.title ?? "",
    },
  };
}

async function restore(
  sender: Sender,
  run: Run,
): Promise<RestoreAccessReply | SessionReply> {
  const params = readingUrl(sender);
  if (!params || !sender.documentId) return inactive;
  const slot = challenge(sender.tab!.id!, sender.documentId);
  const value = (await chrome.storage.session.get(slot))[slot] as
    | Challenge
    | undefined;
  if (
    !value ||
    value.restored ||
    value.grant.tabId !== sender.tab?.id ||
    value.grant.view !== params.get("view") ||
    value.grant.expires <= Date.now() ||
    params.get("key") !== value.key ||
    !(await valid(value.grant))
  )
    return inactive;
  const before = await settings();
  if (!before || before.binding !== value.grant.page.binding) return inactive;
  if (value.reconnected) {
    await chrome.storage.session.set({
      [slot]: {
        key: value.key,
        restored: true,
        grant: { ...value.grant, expires: Date.now() + 30000 },
      } satisfies Challenge,
    });
    return { ok: true };
  }
  const { origin } = before;
  if (
    (await probe(origin, before.token, value.grant.page.articleId)) !==
    "needs_access"
  )
    return inactive;
  const next = await token(origin);
  const failed = {
    ok: false as const,
    accountUrl: `${origin}/account`,
    message: "Sign in to your Lyrid account and try again.",
  };
  if (next.kind !== "token" || next.token === before.token) return failed;
  let stored = false;
  try {
    if (
      (await probe(origin, next.token, value.grant.page.articleId)) !==
        "allowed" ||
      !(await valid(value.grant))
    )
      return failed;
    const result = await run({
      type: "configure",
      origin,
      token: next.token,
      replace: before.binding,
    });
    if (!result.ok || !result.view?.binding) return failed;
    stored = true;
    const binding = result.view.binding;
    await rebindPages(before.binding, binding);
    await renewChallenges(before.binding, binding, slot);
    await revoke(origin, before.token);
    return { ok: true };
  } catch {
    return failed;
  } finally {
    if (!stored) await revoke(origin, next.token);
  }
}

export function access(
  sender: Sender,
  input: { type: string; key?: unknown },
  run: Run,
) {
  return navigator.locks.request(`lyrid-frame-${sender.documentId}`, () =>
    input.type === "readingSession"
      ? readingSession(sender, input.key, run)
      : navigator.locks.request("lyrid-credentials", () =>
          restore(sender, run),
        ),
  );
}
