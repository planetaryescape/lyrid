"use client";
import { api } from "@lyrid/backend/convex/_generated/api";
import { useAction, useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { useEffect, useId, useState } from "react";
import { FAILURE_COPY, failureSentence } from "@/lib/failure-copy";
import { useNativeReader } from "@/lib/ios-reader";
import { ConfirmAction } from "./settings-confirm";
import {
  fieldControl,
  primaryControl,
  quietControl,
  textControl,
} from "./settings-controls";
import { SettingsSection, useLinkedSection } from "./settings-section";

type Provider = "openrouter" | "openai" | "anthropic";

const PROVIDERS: { id: Provider; name: string; hint: string }[] = [
  {
    id: "openrouter",
    name: "OpenRouter",
    hint: "Many models through one key, including search.",
  },
  { id: "openai", name: "OpenAI", hint: "GPT models and search." },
  { id: "anthropic", name: "Anthropic", hint: "Claude models." },
];

/** Only one remove or disconnect is open at a time; touching another control closes it. */
type Confirming = string | null;

function ProviderRow({
  provider,
  enabled,
  saved,
  confirming,
  setConfirming,
}: {
  provider: (typeof PROVIDERS)[number];
  enabled: boolean;
  saved:
    | { last4: string; updatedAt: number; needsPermission?: boolean }
    | undefined;
  confirming: Confirming;
  setConfirming: (next: Confirming) => void;
}) {
  const id = useId();
  const save = useAction(api.providerCredentials.save);
  const allow = useMutation(api.providerCredentials.allowSaved);
  const remove = useMutation(api.providerCredentials.remove);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [permission, setPermission] = useState(false);
  const confirmKey = `provider:${provider.id}`;

  const permissionControl = (
    <label className="mt-2 flex min-h-11 items-start gap-2 text-sm leading-relaxed">
      <input
        type="checkbox"
        className="mt-1"
        required
        checked={permission}
        disabled={busy}
        onChange={(event) => setPermission(event.target.checked)}
      />
      <span>
        Allow {provider.name}
        {provider.id === "openrouter"
          ? " and the model providers it uses"
          : ""}{" "}
        to process my reading text, questions and relevant notes for answers,
        automatic annotations and narration preparation
        {provider.id !== "anthropic" && ", including indexing for search"}.{" "}
        {provider.id === "openrouter" &&
          "If I choose an OpenRouter voice, it also receives passages for speech. "}
        Provider charges may apply.
      </span>
    </label>
  );

  async function submit() {
    setConfirming(null);
    setBusy(true);
    setError("");
    setStatus("");
    try {
      if (!permission) return;
      if (saved) {
        await allow({
          provider: provider.id,
          updatedAt: saved.updatedAt,
          allowProcessing: true,
        });
      } else {
        await save({
          provider: provider.id,
          apiKey: key,
          allowProcessing: true,
        });
      }
      setStatus(`${provider.name} key saved.`);
    } catch (e) {
      setError(failureSentence(e, FAILURE_COPY.save));
    } finally {
      // The full key never stays in the page once it has been sent
      setKey("");
      setPermission(false);
      setBusy(false);
    }
  }

  return (
    <div className="border-b border-[var(--reader-border)] py-3 last:border-b-0">
      {saved ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="text-sm">
            <span className="font-medium">{provider.name}</span>
            <span className="text-[var(--reader-muted)]">
              {" "}
              ·{" "}
              {!enabled
                ? "Unavailable"
                : saved.needsPermission
                  ? "Waiting for permission"
                  : "Connected"}
              , key ending {saved.last4}
            </span>
          </div>
          <ConfirmAction
            label="Remove"
            ariaLabel={`Remove ${provider.name} key`}
            question={`Remove your ${provider.name} key? Features that need it stop until you add a key again.`}
            confirmLabel="Remove"
            busy={busy}
            open={confirming === confirmKey}
            onOpenChange={(open) => setConfirming(open ? confirmKey : null)}
            onConfirm={() => {
              setBusy(true);
              setStatus("");
              remove({ provider: provider.id })
                .then(() => setStatus(`${provider.name} key removed.`))
                .catch(() =>
                  setError(`Couldn't remove the ${provider.name} key.`),
                )
                .finally(() => setBusy(false));
            }}
          />
          {saved.needsPermission && enabled && (
            <div className="w-full">
              {permissionControl}
              <button
                className={quietControl}
                type="button"
                disabled={!permission || busy}
                onClick={() => void submit()}
              >
                Allow this key
              </button>
            </div>
          )}
        </div>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (permission && key.trim()) void submit();
          }}
        >
          <label htmlFor={id} className="block text-sm">
            <span className="font-medium">{provider.name}</span>
            <span className="text-[var(--reader-muted)]">
              {" "}
              · {provider.hint}
            </span>
          </label>
          <div className="mt-2 flex flex-wrap gap-2">
            <input
              id={id}
              type="password"
              name={`${provider.id}-api-key`}
              data-1p-ignore="true"
              autoComplete="off"
              spellCheck={false}
              placeholder={`${provider.name} API key`}
              className={`${fieldControl} max-w-sm flex-1`}
              value={key}
              disabled={busy}
              aria-invalid={Boolean(error)}
              aria-describedby={error ? `${id}-error` : undefined}
              onChange={(e) => setKey(e.target.value)}
            />
            <button
              type="submit"
              className={quietControl}
              disabled={busy || !key.trim() || !permission}
            >
              {busy ? "Checking…" : "Save"}
            </button>
          </div>
          {key.trim() && permissionControl}
        </form>
      )}
      {error && (
        <p
          id={`${id}-error`}
          role="alert"
          className="mt-2 text-sm text-[var(--danger)]"
        >
          {error}
        </p>
      )}
      {status && (
        <p role="status" className="mt-2 text-sm">
          {status}
        </p>
      )}
    </div>
  );
}

const CHATGPT_USAGE_URL = "https://chatgpt.com/settings/usage";

const CHATGPT_IN_APP =
  "To connect your plan, open Settings in the Lyrid app on your iPhone or iPad.";

const CHATGPT_RESULTS: Record<string, string> = {
  connected: "ChatGPT connected.",
  plan_disabled:
    "ChatGPT connected, but plan usage wasn't allowed, so your plan can't answer here yet.",
  denied: "ChatGPT sign-in was cancelled.",
  different_account:
    "That's a different ChatGPT account. Disconnect the current one first.",
  expired: "That ChatGPT sign-in expired. Try again.",
  failed: "Couldn't connect ChatGPT. Try again.",
};

function ChatGPTPlan({
  confirming,
  setConfirming,
}: {
  confirming: Confirming;
  setConfirming: (next: Confirming) => void;
}) {
  const native = useNativeReader();
  const state = useQuery(api.chatgpt.connection, {});
  const [permission, setPermission] = useState(false);
  const start = useAction(api.chatgpt.start);
  const disconnect = useAction(api.chatgpt.disconnect);
  const resume = useMutation(api.chatgpt.resumeUsage);
  const refreshModels = useAction(api.chatgpt.refreshModels);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");

  // The sign-in callback returns here with ?chatgpt=<result>
  useEffect(() => {
    const url = new URL(window.location.href);
    const result = url.searchParams.get("chatgpt");
    if (!result) return;
    const message = CHATGPT_RESULTS[result];
    if (message) (result === "connected" ? setStatus : setError)(message);
    url.searchParams.delete("chatgpt");
    window.history.replaceState(null, "", url.toString());
  }, []);

  if (!state)
    return error ? (
      <p role="alert" className="text-sm text-[var(--danger)]">
        {error}
      </p>
    ) : null;
  const connection = state.connection;
  const inApp = state.signIn === "app";

  const permissionControl = inApp ? (
    <p className="mt-2 text-sm">{CHATGPT_IN_APP}</p>
  ) : native ? (
    <a
      href="/account/services#ai-providers"
      target="_blank"
      rel="noreferrer"
      className={textControl}
    >
      Connect ChatGPT in your browser
    </a>
  ) : (
    <label className="mt-2 flex min-h-11 items-start gap-2 text-sm leading-relaxed">
      <input
        type="checkbox"
        className="mt-1"
        checked={permission}
        disabled={busy}
        onChange={(event) => setPermission(event.target.checked)}
      />
      Allow OpenAI to process my reading text, questions and relevant notes for
      answers and automatic annotations using my ChatGPT plan.
    </label>
  );

  async function connect(consent = false) {
    if (!permission) return;
    setConfirming(null);
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const { url } = await start({ allowProcessing: true, consent });
      window.location.assign(url);
    } catch (e) {
      setError(
        e instanceof ConvexError && typeof e.data === "string"
          ? e.data
          : "Couldn't start ChatGPT sign-in. Try again.",
      );
      setBusy(false);
    }
  }

  return (
    <div className="border-b border-[var(--reader-border)] py-3 last:border-b-0">
      {connection ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-sm">
              <span className="font-medium">ChatGPT plan</span>
              <span className="text-[var(--reader-muted)]">
                {" "}
                ·{" "}
                {
                  {
                    connected: "Connected",
                    reconnect: "Reconnect needed",
                    plan_disabled: "Plan usage not enabled",
                    unavailable: "Unavailable",
                    paused: "Paused",
                  }[connection.status]
                }
                {connection.email ? ` as ${connection.email}` : ""}
              </span>
            </div>
            <ConfirmAction
              label="Disconnect"
              question="Disconnect ChatGPT? Features using your plan switch to your API keys, if you have any."
              confirmLabel="Disconnect"
              busy={busy}
              open={confirming === "chatgpt"}
              onOpenChange={(open) => setConfirming(open ? "chatgpt" : null)}
              onConfirm={() => {
                setBusy(true);
                setError("");
                setStatus("");
                disconnect({})
                  .then(({ revoked }) =>
                    revoked
                      ? setStatus("ChatGPT disconnected.")
                      : setError(
                          "Disconnected here, but ChatGPT didn't confirm. Also disconnect this reader in ChatGPT Settings.",
                        ),
                  )
                  .catch(() => setError("Couldn't disconnect ChatGPT."))
                  .finally(() => setBusy(false));
              }}
            />
          </div>
          {(connection.status === "reconnect" ||
            connection.status === "plan_disabled") &&
            permissionControl}
          {connection.message && (
            <p className="mt-2 text-sm">{connection.message}</p>
          )}
          {connection.status === "connected" &&
            connection.limit &&
            connection.limit.until > Date.now() && (
              <p className="mt-2 text-sm">
                {connection.limit.message} Check your usage before you resume.
              </p>
            )}
          <div className="mt-2 flex flex-wrap items-center gap-3 text-sm">
            {connection.status === "connected" && !connection.models && (
              <p>ChatGPT didn’t return any models. Refresh to try again.</p>
            )}
            {connection.status === "connected" && (
              <button
                type="button"
                className={quietControl}
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  setError("");
                  setStatus("");
                  try {
                    const count = await refreshModels({});
                    setStatus(
                      count
                        ? `Updated. ${count} ${plural(count, "model", "models")} available.`
                        : "Your plan didn’t return any models.",
                    );
                  } catch {
                    setError("Couldn’t refresh ChatGPT models. Try again.");
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Refresh models
              </button>
            )}
            {!native && !inApp && connection.status === "reconnect" && (
              <button
                className={primaryControl}
                disabled={busy || !permission}
                onClick={() => void connect()}
              >
                Continue with ChatGPT
              </button>
            )}
            {connection.status === "paused" && (
              <button
                type="button"
                className={quietControl}
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  setError("");
                  try {
                    await resume({});
                  } catch {
                    setError("Couldn’t resume your plan. Try again.");
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Resume plan usage
              </button>
            )}
            {!native && !inApp && connection.status === "plan_disabled" && (
              <button
                className={quietControl}
                disabled={busy || !permission}
                onClick={() => void connect(true)}
              >
                Allow plan usage
              </button>
            )}
            <a
              href={CHATGPT_USAGE_URL}
              target="_blank"
              rel="noreferrer"
              className={textControl}
            >
              Manage usage
            </a>
          </div>
        </>
      ) : (
        <div>
          <p className="text-sm">
            <span className="font-medium">ChatGPT plan</span>
            <span className="text-[var(--reader-muted)]">
              {" "}
              · Sign in for answers, definitions and margin notes. We use
              GPT-6.3 Astra when your plan offers it, unless you choose another
              model. Search needs an OpenAI or OpenRouter key.
            </span>
          </p>
          {permissionControl}
          {!native && !inApp && (
            <button
              className={`${quietControl} mt-2`}
              disabled={busy || !permission}
              onClick={() => void connect()}
            >
              {busy ? "Opening ChatGPT…" : "Continue with ChatGPT"}
            </button>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="mt-2 text-sm text-[var(--danger)]">
          {error}
        </p>
      )}
      {status && (
        <p role="status" className="mt-2 text-sm">
          {status}
        </p>
      )}
    </div>
  );
}

export function AiProviders() {
  const saved = useQuery(api.providerCredentials.list, {});
  const keys = new Map(saved?.map((row) => [row.provider, row]));
  const capabilities = useQuery(api.providerCredentials.capabilities, {});
  const unavailable = new Set(capabilities?.unavailable);
  const [confirming, setConfirming] = useState<Confirming>(null);
  useLinkedSection("ai-providers", capabilities !== undefined);
  return (
    <SettingsSection
      id="ai-providers"
      className="scroll-mt-20"
      title="AI providers and models"
      description="Choose which providers may help you read. If one cannot answer, Lyrid may try another connected model. Remove a connection here to stop sharing. Saved keys are encrypted."
    >
      <div>
        {capabilities &&
          unavailable.size === PROVIDERS.length &&
          !capabilities.chatgptAvailable && (
            <p className="py-2 text-sm text-[var(--reader-muted)]">
              Online models are off for this account. On iPhone and iPad, open
              Settings to check offline models.
            </p>
          )}
        {capabilities &&
          saved?.length === 0 &&
          !capabilities.text &&
          unavailable.size < PROVIDERS.length && (
            <p className="py-2 text-sm text-[var(--reader-muted)]">
              No AI service is connected yet. Add a key from any service below.
              If you have a ChatGPT plan, you can use it without a key in the
              iPhone and iPad app.
            </p>
          )}
        {capabilities &&
          PROVIDERS.filter(
            (provider) =>
              !unavailable.has(provider.id) || keys.has(provider.id),
          ).map((provider) => (
            <ProviderRow
              key={provider.id}
              provider={provider}
              enabled={!unavailable.has(provider.id)}
              saved={keys.get(provider.id)}
              confirming={confirming}
              setConfirming={setConfirming}
            />
          ))}
        <ChatGPTPlan confirming={confirming} setConfirming={setConfirming} />
      </div>
      <CatchUpStatus />
    </SettingsSection>
  );
}

function plural(count: number, one: string, many: string) {
  return `${count} ${count === 1 ? one : many}`;
}

/** While work skipped for lack of a key is being redone in the background. */
function CatchUpStatus() {
  const progress = useQuery(api.catchUp.status, {});
  if (!progress) return null;
  const done = [
    progress.itemsQueued
      ? `${plural(progress.itemsQueued, "item", "items")} indexed for search`
      : "",
    progress.articlesQueued
      ? `${plural(progress.articlesQueued, "article", "articles")} sent for margin notes`
      : "",
  ].filter(Boolean);
  return (
    <p role="status" className="text-[13px] text-[var(--reader-muted)]">
      Catching up on what was saved without a key
      {done.length ? `: ${done.join(" and ")} so far.` : "…"}
    </p>
  );
}
