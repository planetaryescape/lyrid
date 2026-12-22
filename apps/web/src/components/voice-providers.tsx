"use client";
import { api } from "@lyrid/backend/convex/_generated/api";
import { useAction, useMutation, useQuery } from "convex/react";
import { useEffect, useId, useRef, useState } from "react";
import { failureSentence } from "@/lib/failure-copy";
import { ConfirmAction } from "./settings-confirm";
import {
  fieldControl,
  quietControl,
  settingsRow,
  textControl,
} from "./settings-controls";
import { SettingsSection, useLinkedSection } from "./settings-section";

const names = {
  xai: "xAI · Grok",
  deepgram: "Deepgram · Aura and Flux",
  compatible: "OpenAI-compatible speech",
};

type Provider = keyof typeof names;

export function VoiceProviders() {
  const info = useQuery(api.speechConnections.list, {});
  const voices = useQuery(api.userSettings.getSpeechVoice, {});
  const connect = useAction(api.speechConnections.connect);
  const remove = useMutation(api.speechConnections.remove);
  const setVoice = useMutation(api.userSettings.setSpeechVoice);
  const [editing, setEditing] = useState<Provider | null>(null);
  const [confirm, setConfirm] = useState<Provider | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const errorId = useId();
  useLinkedSection(
    "voice-providers",
    info !== undefined && voices !== undefined,
  );
  const [audio, setAudio] = useState<Blob>();
  const output = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    const player = output.current;
    if (!audio || !player) return;
    const url = URL.createObjectURL(audio);
    player.src = url;
    return () => {
      player.pause();
      URL.revokeObjectURL(url);
    };
  }, [audio]);

  async function save(provider: Provider, form: HTMLFormElement) {
    const fields = new FormData(form);
    if (!fields.has("permission")) return;
    const field = (name: string) => String(fields.get(name) ?? "").trim();
    setBusy(true);
    setError("");
    setAudio(undefined);
    try {
      const bytes = await connect({
        provider,
        allowProcessing: true,
        key: field("key"),
        config:
          provider === "compatible"
            ? {
                baseUrl: field("baseUrl"),
                model: field("model"),
                voice: field("voice"),
              }
            : undefined,
      });
      setAudio(new Blob([bytes], { type: "audio/mpeg" }));
      setEditing(null);
    } catch (error) {
      setError(
        failureSentence(
          error,
          "The voice test failed. Check your key and try again.",
        ),
      );
    } finally {
      const key = form.elements.namedItem("key");
      if (key instanceof HTMLInputElement) key.value = "";
      setBusy(false);
    }
  }

  const options = voices?.voices.filter((v) => v.available) ?? [];
  const savedByProvider = new Map(
    info?.saved.map((item) => [item.provider, item]),
  );
  const initial = editing ? savedByProvider.get(editing)?.config : undefined;
  const available = new Set(info?.providers);
  const providers = Array.from(
    new Set([...available, ...savedByProvider.keys()]),
  );
  return (
    <div id="voice-providers" className="scroll-mt-20">
      <SettingsSection
        title="Reading aloud"
        description={
          info && !providers.length && !options.length
            ? "Use a voice installed on your device. Online voices are off for this account."
            : "Device voices are free. Use OpenRouter for Kokoro, Grok or Deepgram, or connect a service below. Account voices bill separately from ChatGPT."
        }
      >
        {options.length > 0 && (
          <label className="block py-3 text-sm">
            Account voice
            <select
              className={`${fieldControl} mt-1`}
              disabled={busy}
              value={voices?.selected ?? ""}
              aria-invalid={!editing && Boolean(error) ? true : undefined}
              aria-describedby={!editing && error ? errorId : undefined}
              onChange={(event) => {
                setError("");
                setBusy(true);
                setVoice({ voice: event.target.value })
                  .catch(() =>
                    setError("Couldn’t change your voice. Try again."),
                  )
                  .finally(() => setBusy(false));
              }}
            >
              {!options.some((item) => item.id === voices?.selected) && (
                <option value={voices?.selected} disabled>
                  Choose a connected voice
                </option>
              )}
              {options.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name} · {item.provider}
                  {item.centsPerHour == null
                    ? ""
                    : ` · ~$${(item.centsPerHour / 100).toFixed(2)}/h`}
                </option>
              ))}
            </select>
            <span className="mt-1 block text-xs text-[var(--reader-muted)]">
              Compare voices on the page in Reading settings. Rates are
              estimates at normal speed, before text preparation.
            </span>
          </label>
        )}
        {providers.map((provider) => {
          const saved = savedByProvider.get(provider);
          const enabled = available.has(provider);
          const action =
            editing === provider ? "Cancel" : saved ? "Change" : "Connect";
          return (
            <div key={provider} className={settingsRow}>
              <div className="min-w-0 flex-1 text-sm">
                <span className="font-medium">{names[provider]}</span>
                {saved && (
                  <p className="break-words text-[var(--reader-muted)]">
                    {saved.config
                      ? `${saved.config.model} · ${saved.config.voice} · `
                      : ""}
                    Key ending {saved.last4}
                    {!enabled && " · Unavailable"}
                  </p>
                )}
              </div>
              {enabled && (
                <button
                  type="button"
                  className={textControl}
                  disabled={busy}
                  aria-label={`${action} ${names[provider]}`}
                  aria-expanded={editing === provider}
                  onClick={() => {
                    setConfirm(null);
                    setError("");
                    setAudio(undefined);
                    setEditing(editing === provider ? null : provider);
                  }}
                >
                  {action}
                </button>
              )}
              {saved && (
                <ConfirmAction
                  label="Remove"
                  ariaLabel={`Remove ${names[provider]}`}
                  question={`Remove ${names[provider]}?`}
                  confirmLabel="Remove"
                  open={confirm === provider}
                  busy={busy}
                  onOpenChange={(open) => {
                    setEditing(null);
                    setConfirm(open ? provider : null);
                  }}
                  onConfirm={() => {
                    setBusy(true);
                    setError("");
                    setAudio(undefined);
                    remove({ provider })
                      .then(() => setConfirm(null))
                      .catch(() =>
                        setError("Couldn’t remove this voice provider."),
                      )
                      .finally(() => setBusy(false));
                  }}
                />
              )}
              {editing === provider && (
                <form
                  className="grid w-full gap-3 text-sm"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void save(provider, event.currentTarget);
                  }}
                >
                  {provider === "compatible" && (
                    <>
                      <label>
                        API base URL
                        <select
                          className={fieldControl}
                          name="baseUrl"
                          required
                          defaultValue={initial?.baseUrl}
                        >
                          {info?.bases.map((base) => (
                            <option key={base} value={base}>
                              {base}
                            </option>
                          ))}
                        </select>
                      </label>
                      <div className="grid grid-cols-2 gap-3">
                        <label>
                          Model ID
                          <input
                            className={fieldControl}
                            name="model"
                            spellCheck={false}
                            autoCapitalize="none"
                            required
                            defaultValue={initial?.model}
                          />
                        </label>
                        <label>
                          Voice ID
                          <input
                            className={fieldControl}
                            name="voice"
                            spellCheck={false}
                            autoCapitalize="none"
                            required
                            defaultValue={initial?.voice}
                          />
                        </label>
                      </div>
                    </>
                  )}
                  <label>
                    API key
                    <input
                      className={fieldControl}
                      name="key"
                      type="password"
                      autoComplete="off"
                      data-1p-ignore="true"
                      aria-invalid={Boolean(error) || undefined}
                      aria-describedby={error ? errorId : undefined}
                      required
                    />
                  </label>
                  <p className="text-xs leading-relaxed text-[var(--reader-fg-soft)]">
                    The test sends one sample sentence to this provider.
                    Standard rates apply. We encrypt your key after a successful
                    test. When you listen, the provider can receive the current
                    passage and up to three upcoming clips before you hear them.
                  </p>
                  <label className="flex items-start gap-2">
                    <input
                      name="permission"
                      type="checkbox"
                      className="mt-0.5"
                      required
                    />
                    Allow this service to read my passages aloud when I select
                    its voice.
                  </label>
                  <button
                    type="submit"
                    className={`${quietControl} justify-self-start`}
                    disabled={busy}
                  >
                    {busy ? "Testing…" : "Test and save key"}
                  </button>
                </form>
              )}
            </div>
          );
        })}
        {audio && (
          <div className="mt-3 text-sm">
            <p role="status">Key saved. Listen to the sample.</p>
            <audio
              className="mt-2 w-full"
              ref={output}
              controls
              aria-label="Voice test"
            >
              <track
                kind="captions"
                srcLang="en"
                src="data:text/vtt,WEBVTT%0A%0A00:00:00.000%20--%3E%2000:00:12.000%0AThe%20train%20slowed%20as%20the%20first%20lights%20of%20the%20city%20came%20into%20view."
              />
            </audio>
          </div>
        )}
        {error && (
          <p
            id={errorId}
            className="mt-2 text-sm text-[var(--danger)]"
            role="alert"
          >
            {error}
          </p>
        )}
      </SettingsSection>
    </div>
  );
}
