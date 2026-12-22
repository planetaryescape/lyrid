"use client";
import { api } from "@lyrid/backend/convex/_generated/api";
import * as Popover from "@radix-ui/react-popover";
import { useMutation, useQuery } from "convex/react";
import {
  AlignJustify,
  AlignLeft,
  Check,
  ChevronDown,
  Headphones,
  Map as MapIcon,
  Pilcrow,
  RotateCcw,
  ScanEye,
} from "lucide-react";
import Link from "next/link";
import { useTheme } from "next-themes";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { InlineError } from "@/components/in-place";
import {
  ListeningSettings,
  type VoiceSampleSource,
} from "@/components/listening-settings";
import { OfflineAnswers } from "@/components/offline-answers";
import {
  DROP_CAP_FAMILIES,
  DROP_CAP_LINES,
  type DropCap,
  type HighlighterColor,
  isDarkTheme,
  type PenColor,
  type ReaderSettings,
  type ReaderTheme,
  SIZE_RANGE,
  TYPEFACE_FAMILIES,
  type Typeface,
} from "@/lib/reader-settings";
import { THEMES } from "@/lib/reader-themes";
import { useCommand } from "@/lib/shortcuts";
import { useSetMarkDefault } from "@/lib/use-mark-default";
import { cn } from "@/lib/utils";

type ModelRole = "annotations" | "quick" | "deep";
type ModelSettings = {
  overrides: Partial<Record<ModelRole, string>>;
  selected: Record<ModelRole, string | null>;
  available: { id: string; name: string; provider: string }[];
  panels: { id: string; name: string; provider: string }[];
};

const PROVIDER_LABELS: Record<string, string> = {
  openrouter: "OpenRouter",
  openai: "OpenAI",
  anthropic: "Anthropic",
  chatgpt: "ChatGPT plan",
};

function ModelRow({
  label,
  modelRole: role,
  models,
  onChange,
}: {
  label: string;
  modelRole: ModelRole;
  models: ModelSettings | undefined;
  onChange: (role: ModelRole, model: string) => void;
}) {
  // Name the provider only when the same model could come from more than one
  const preferred = models?.overrides?.[role];
  const current = models?.available.find(
    (model) => model.id === models.selected[role],
  );
  const manyProviders =
    new Set(models?.available.map((m) => m.provider)).size > 1;
  return (
    <Row label={label}>
      <div className="relative flex-1">
        <select
          value={preferred ?? ""}
          disabled={!models}
          onChange={(e) => onChange(role, e.target.value)}
          aria-label={`${label} model`}
          className="w-full h-8 appearance-none rounded-[10px] bg-[var(--reader-chip)] pl-3 pr-8 text-[12.5px] text-[var(--reader-fg)] outline-none focus-visible:ring-1 focus-visible:ring-[var(--reader-focus)] cursor-pointer disabled:opacity-50"
        >
          <option value="">
            Automatic{!preferred && current ? ` · ${current.name}` : ""}
          </option>
          {preferred && preferred !== models?.selected[role] && (
            <option value={preferred} disabled>
              Unavailable · Using {current?.name}
            </option>
          )}
          {role === "annotations" &&
            models?.panels?.map((panel) => (
              <option key={panel.id} value={panel.id}>
                {panel.name}
              </option>
            ))}
          {models?.available.map((model) => (
            <option key={model.id} value={model.id}>
              {model.name}
              {manyProviders
                ? ` · ${PROVIDER_LABELS[model.provider] ?? model.provider}`
                : ""}
            </option>
          ))}
        </select>
        <ChevronDown
          size={14}
          className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--reader-muted)]"
        />
      </div>
    </Row>
  );
}

const PENS: { id: PenColor; label: string; hex: string }[] = [
  { id: "vermilion", label: "Vermilion", hex: "#d1492b" },
  { id: "cobalt", label: "Cobalt", hex: "#3b63d9" },
  { id: "forest", label: "Forest", hex: "#2f7d47" },
  { id: "graphite", label: "Graphite", hex: "#555555" },
];

const HIGHLIGHTERS: { id: HighlighterColor; label: string; hex: string }[] = [
  { id: "yellow", label: "Yellow", hex: "#f6d55c" },
  { id: "green", label: "Green", hex: "#9fd89a" },
  { id: "blue", label: "Blue", hex: "#9cc4f5" },
  { id: "pink", label: "Pink", hex: "#f2a7c8" },
];

const TYPEFACES: { id: Typeface; label: string }[] = [
  { id: "serif", label: "Serif" },
  { id: "book", label: "Book" },
  { id: "sans", label: "Sans" },
  { id: "legible", label: "Legible" },
];

const DROP_CAP_OPTIONS: { id: DropCap; label: string; family?: string }[] = [
  { id: "off", label: "Off" },
  { id: "text", label: "Text", family: DROP_CAP_FAMILIES.text },
  { id: "ornate", label: "Ornate", family: DROP_CAP_FAMILIES.ornate },
  { id: "gothic", label: "Gothic", family: DROP_CAP_FAMILIES.gothic },
];

type Tab = "look" | "text" | "answers" | "listen";

const SETTINGS_TABS: { id: Tab; label: string }[] = [
  { id: "look", label: "Look" },
  { id: "text", label: "Text" },
  { id: "answers", label: "Answers" },
  { id: "listen", label: "Voices" },
];
const GUEST_TABS = SETTINGS_TABS.filter(
  ({ id }) => id === "look" || id === "text",
);

function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { id: T; label: ReactNode }[];
  onChange: (value: T) => void;
}) {
  return (
    <div className="flex flex-1 rounded-[10px] bg-[var(--reader-chip)] p-[3px]">
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          aria-pressed={value === option.id}
          onClick={() => onChange(option.id)}
          className={cn(
            "flex-1 flex items-center justify-center gap-1.5 min-h-9 rounded-[8px] text-[12.5px] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-[var(--reader-fg)]",
            value === option.id
              ? "bg-[var(--reader-surface)] text-[var(--reader-fg)] font-medium shadow-[0_1px_2px_rgba(0,0,0,0.12)]"
              : "text-[var(--reader-fg-soft)] hover:text-[var(--reader-fg)]",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  const labelId = useId();
  return (
    <div
      role="group"
      aria-labelledby={labelId}
      className="flex items-center gap-3"
    >
      <span
        id={labelId}
        className="w-[76px] shrink-0 text-[12.5px] text-[var(--reader-muted)]"
      >
        {label}
      </span>
      {children}
    </div>
  );
}

function SwatchRow<T extends string>({
  label,
  value,
  options,
  onChange,
  shape,
}: {
  label: string;
  value: T;
  options: { id: T; label: string; hex: string }[];
  onChange: (value: T) => void;
  shape: "dot" | "marker";
}) {
  const selected = options.find((o) => o.id === value);
  return (
    <Row label={label}>
      <div className="flex items-center gap-1.5">
        {options.map((option) => (
          <button
            key={option.id}
            type="button"
            title={option.label}
            aria-label={option.label}
            aria-pressed={value === option.id}
            onClick={() => onChange(option.id)}
            className={cn(
              "w-8 h-8 flex items-center justify-center rounded-full transition-shadow",
              value === option.id &&
                "ring-[1.5px] ring-[color-mix(in_srgb,var(--reader-fg)_55%,transparent)]",
            )}
          >
            <span
              className={
                shape === "dot"
                  ? "w-[18px] h-[18px] rounded-full"
                  : "w-[20px] h-[12px] rounded-[3px] -rotate-12"
              }
              style={{ background: option.hex }}
            />
          </button>
        ))}
      </div>
      <span className="hidden min-[380px]:inline ml-auto text-[12.5px] text-[var(--reader-muted)]">
        {selected?.label}
      </span>
    </Row>
  );
}

function ToggleTile({
  desktopOnly,
  icon,
  label,
  active,
  isToggle = true,
  onClick,
}: {
  desktopOnly?: boolean;
  icon: ReactNode;
  label: string;
  active: boolean;
  isToggle?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={isToggle ? active : undefined}
      onClick={onClick}
      className={cn(
        "flex min-h-11 items-center justify-center gap-2 rounded-lg border text-[13px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--reader-fg)]",
        desktopOnly && "max-lg:hidden",
        active
          ? "bg-[var(--reader-fg)] text-[var(--reader-bg)] border-[var(--reader-fg)]"
          : "border-[var(--reader-border-strong)] text-[var(--reader-fg-soft)] hover:text-[var(--reader-fg)] hover:bg-[var(--reader-chip)]",
      )}
    >
      {active ? <Check size={15} aria-hidden="true" /> : icon}
      {label}
    </button>
  );
}

export interface ReaderSettingsPanelProps {
  settings: ReaderSettings;
  paragraphCount?: number;
  update: (patch: Partial<ReaderSettings>) => void;
  resetText: () => void;
  listening?: boolean;
  onToggleListen?: () => void;
  guest?: boolean;
  /** What the Listen tab's samples read; absent until the article loads. */
  voiceSample?: VoiceSampleSource;
  /** The listening speed, which the Listen tab's slider sets. */
  listenSpeed?: { value: number; onChange: (value: number) => void };
  /** Lets the toolbar keep itself shown while the panel is open. */
  onOpenChange?: (open: boolean) => void;
}

export function ReaderSettingsPanel({
  settings,
  paragraphCount,
  update,
  resetText,
  listening = false,
  onToggleListen,
  guest = false,
  voiceSample,
  listenSpeed,
  onOpenChange,
}: ReaderSettingsPanelProps) {
  const tabs = guest ? GUEST_TABS : SETTINGS_TABS;
  const [tab, setTab] = useState<Tab>("look");
  const [open, setOpen] = useState(false);
  const tabsId = useId();
  const themeLabelId = useId();
  const typefaceLabelId = useId();
  const dropCapLabelId = useId();
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  // Changing a tool's default never repaints marks already made
  const setMarkDefault = useSetMarkDefault(!guest);
  // The `,` shortcut opens the panel without going through Radix's callback
  useEffect(() => {
    onOpenChange?.(open);
  }, [open, onOpenChange]);
  useCommand("open-settings", () => setOpen(true));
  useCommand("open-listening", () => {
    if (guest) return;
    setTab("listen");
    setOpen(true);
  });
  const models = useQuery(api.userSettings.getModels, guest ? "skip" : {});
  const setModelMutation = useMutation(api.userSettings.setModel);
  // A refused change stays under the models, with Retry; the select shows the saved model again
  const [modelFailed, setModelFailed] = useState<{
    role: ModelRole;
    model: string;
  } | null>(null);
  const setModel = (role: ModelRole, model: string) => {
    setModelFailed(null);
    setModelMutation({ role, model: model || null }).catch(() =>
      setModelFailed({ role, model }),
    );
  };
  const { setTheme } = useTheme();
  const pen = PENS.find((p) => p.id === settings.pen)?.hex ?? PENS[1].hex;

  const chooseTheme = (theme: ReaderTheme) => {
    update({ theme });
    setTheme(
      theme === "auto" ? "system" : isDarkTheme(theme) ? "dark" : "light",
    );
  };

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          aria-keyshortcuts=","
          className="h-11 min-w-11 sm:h-9 sm:min-w-9 px-2.5 flex items-center justify-center rounded-md font-serif text-[15px] text-[var(--ink-muted)] hover:text-[var(--ink)] hover:bg-[var(--reader-chip)] data-[state=open]:bg-[var(--reader-chip)] data-[state=open]:text-[var(--ink)] transition-colors"
          title="Reading settings"
          aria-label="Reading settings"
        >
          <span aria-hidden="true">Aa</span>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={10}
          collisionPadding={12}
          aria-label="Reading settings"
          className="reader-popover z-50 w-[360px] max-w-[calc(100vw-24px)] max-h-[var(--radix-popover-content-available-height)] overflow-y-auto overscroll-contain rounded-lg p-4 font-sans bg-[var(--reader-surface)] text-[var(--reader-fg)] ring-1 ring-[var(--reader-border)] shadow-[0_24px_60px_-24px_rgba(0,0,0,0.45)] outline-none"
        >
          <div
            role="tablist"
            aria-label="Reading settings sections"
            className="flex flex-1 rounded-[10px] bg-[var(--reader-chip)] p-[3px]"
          >
            {tabs.map((option, index) => {
              const selected = tab === option.id;
              return (
                <button
                  key={option.id}
                  ref={(el) => {
                    tabRefs.current[index] = el;
                  }}
                  id={`${tabsId}-tab-${option.id}`}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  aria-controls={`${tabsId}-panel-${option.id}`}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => setTab(option.id)}
                  onKeyDown={(e) => {
                    let nextIndex: number | null = null;
                    if (e.key === "ArrowRight")
                      nextIndex = (index + 1) % tabs.length;
                    else if (e.key === "ArrowLeft")
                      nextIndex = (index - 1 + tabs.length) % tabs.length;
                    else if (e.key === "Home") nextIndex = 0;
                    else if (e.key === "End") nextIndex = tabs.length - 1;
                    if (nextIndex === null) return;
                    e.preventDefault();
                    setTab(tabs[nextIndex].id);
                    tabRefs.current[nextIndex]?.focus();
                  }}
                  className={cn(
                    "flex-1 flex items-center justify-center gap-1.5 min-h-9 rounded-[8px] text-[12.5px] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-[var(--reader-fg)]",
                    selected
                      ? "bg-[var(--reader-surface)] text-[var(--reader-fg)] font-medium shadow-[0_1px_2px_rgba(0,0,0,0.12)]"
                      : "text-[var(--reader-fg-soft)] hover:text-[var(--reader-fg)]",
                  )}
                >
                  {option.label}
                </button>
              );
            })}
          </div>

          {tab === "look" && (
            <div
              role="tabpanel"
              id={`${tabsId}-panel-look`}
              aria-labelledby={`${tabsId}-tab-look`}
              className="mt-4 space-y-4"
            >
              <div role="group" aria-labelledby={themeLabelId}>
                <p
                  id={themeLabelId}
                  className="mb-2 text-[12.5px] text-[var(--reader-muted)]"
                >
                  Theme
                </p>
                <div className="grid grid-cols-7 gap-1.5">
                  {THEMES.map((theme) => {
                    const active = settings.theme === theme.id;
                    return (
                      <button
                        key={theme.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => chooseTheme(theme.id)}
                        className="group flex flex-col items-center gap-1"
                      >
                        <span
                          className={cn(
                            "relative w-full aspect-[1/0.9] rounded-[10px] overflow-hidden flex flex-col items-center justify-center ring-1 ring-black/10 transition-shadow",
                            active && "ring-2 ring-[var(--reader-fg)]",
                          )}
                          style={{ background: theme.bg, color: theme.fg }}
                        >
                          {theme.id === "auto" && (
                            <span
                              className="absolute inset-y-0 right-0 w-1/2"
                              style={{ background: "#201d1b" }}
                            />
                          )}
                          <span
                            aria-hidden="true"
                            className="relative font-serif text-[15px] leading-none"
                            style={
                              theme.id === "auto"
                                ? {
                                    mixBlendMode: "difference",
                                    color: "#faf8f5",
                                  }
                                : undefined
                            }
                          >
                            Aa
                          </span>
                          <span
                            className="relative mt-1 h-[2px] w-4 rounded-full"
                            style={{ background: pen }}
                          />
                        </span>
                        <span
                          className={cn(
                            "text-[11px]",
                            active
                              ? "font-semibold text-[var(--reader-fg)]"
                              : "text-[var(--reader-muted)]",
                          )}
                        >
                          {theme.label}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {!guest && (
                <>
                  <SwatchRow
                    label="Pen"
                    shape="dot"
                    value={settings.pen}
                    options={PENS}
                    onChange={(pen) => void setMarkDefault("underline", pen)}
                  />
                  <SwatchRow
                    label="Highlighter"
                    shape="marker"
                    value={settings.highlighter}
                    options={HIGHLIGHTERS}
                    onChange={(highlighter) =>
                      void setMarkDefault("highlight", highlighter)
                    }
                  />
                </>
              )}

              <div className="h-px bg-[var(--reader-border)]" />

              <div className="grid grid-cols-2 gap-2">
                <ToggleTile
                  icon={<Pilcrow size={15} />}
                  label="Numbers"
                  active={settings.numbers}
                  onClick={() => update({ numbers: !settings.numbers })}
                />
                {(paragraphCount === undefined || paragraphCount >= 4) && (
                  <ToggleTile
                    icon={<MapIcon size={15} />}
                    label="Map"
                    desktopOnly
                    active={settings.map}
                    onClick={() => update({ map: !settings.map })}
                  />
                )}
                <ToggleTile
                  icon={<ScanEye size={15} />}
                  label="Focus"
                  active={settings.focus}
                  onClick={() => update({ focus: !settings.focus })}
                />
                {onToggleListen && (
                  <ToggleTile
                    icon={<Headphones size={15} />}
                    label={listening ? "Stop listening" : "Listen"}
                    active={listening}
                    isToggle={false}
                    onClick={() => {
                      setOpen(false);
                      onToggleListen();
                    }}
                  />
                )}
              </div>
            </div>
          )}

          {tab === "text" && (
            <div
              role="tabpanel"
              id={`${tabsId}-panel-text`}
              aria-labelledby={`${tabsId}-tab-text`}
              className="mt-4 space-y-3.5"
            >
              <div role="group" aria-labelledby={typefaceLabelId}>
                <p
                  id={typefaceLabelId}
                  className="mb-2 text-[12.5px] text-[var(--reader-muted)]"
                >
                  Typeface
                </p>
                <div className="grid grid-cols-4 gap-2">
                  {TYPEFACES.map((face) => {
                    const active = settings.typeface === face.id;
                    return (
                      <button
                        key={face.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => update({ typeface: face.id })}
                        className={cn(
                          "flex flex-col items-center justify-center h-[62px] rounded-lg border transition-colors",
                          active
                            ? "border-[var(--reader-fg)] bg-[var(--reader-chip)]"
                            : "border-[var(--reader-border)] hover:bg-[var(--reader-chip)]",
                        )}
                      >
                        <span
                          aria-hidden="true"
                          className="text-[22px] leading-none"
                          style={{ fontFamily: TYPEFACE_FAMILIES[face.id] }}
                        >
                          Ag
                        </span>
                        <span
                          className={cn(
                            "mt-1 text-[10.5px]",
                            active
                              ? "font-semibold text-[var(--reader-fg)]"
                              : "text-[var(--reader-muted)]",
                          )}
                        >
                          {face.label}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <Row label="Size">
                <button
                  type="button"
                  aria-label="Smaller text"
                  onClick={() =>
                    update({
                      size: Math.max(SIZE_RANGE.min, settings.size - 1),
                    })
                  }
                  className="flex min-h-6 min-w-6 items-center justify-center text-[var(--reader-muted)] hover:text-[var(--reader-fg)]"
                >
                  −
                </button>
                <input
                  type="range"
                  min={SIZE_RANGE.min}
                  max={SIZE_RANGE.max}
                  value={settings.size}
                  onChange={(e) => update({ size: Number(e.target.value) })}
                  aria-label="Text size"
                  className="reader-range flex-1"
                />
                <button
                  type="button"
                  aria-label="Larger text"
                  onClick={() =>
                    update({
                      size: Math.min(SIZE_RANGE.max, settings.size + 1),
                    })
                  }
                  className="flex min-h-6 min-w-6 items-center justify-center text-[var(--reader-muted)] hover:text-[var(--reader-fg)]"
                >
                  +
                </button>
                <span className="w-6 text-right font-mono text-[11px] tabular-nums text-[var(--reader-muted)]">
                  {settings.size}
                </span>
              </Row>
              <Row label="Spacing">
                <Segmented
                  value={settings.spacing}
                  onChange={(spacing) => update({ spacing })}
                  options={[
                    { id: "snug", label: "Snug" },
                    { id: "even", label: "Even" },
                    { id: "airy", label: "Airy" },
                  ]}
                />
              </Row>
              <Row label="Width">
                <Segmented
                  value={settings.width}
                  onChange={(width) => update({ width })}
                  options={[
                    { id: "narrow", label: "Narrow" },
                    { id: "even", label: "Even" },
                    { id: "wide", label: "Wide" },
                  ]}
                />
              </Row>
              <Row label="Align">
                <Segmented
                  value={settings.align}
                  onChange={(align) => update({ align })}
                  options={[
                    {
                      id: "left",
                      label: (
                        <>
                          <AlignLeft size={13} /> Left
                        </>
                      ),
                    },
                    {
                      id: "justify",
                      label: (
                        <>
                          <AlignJustify size={13} /> Justified
                        </>
                      ),
                    },
                  ]}
                />
              </Row>
              <Row label="Paragraphs">
                <Segmented
                  value={settings.paragraphs}
                  onChange={(paragraphs) => update({ paragraphs })}
                  options={[
                    { id: "spaced", label: "Spaced" },
                    { id: "indented", label: "Indented" },
                  ]}
                />
              </Row>
              <div role="group" aria-labelledby={dropCapLabelId}>
                <p
                  id={dropCapLabelId}
                  className="mb-2 text-[12.5px] text-[var(--reader-muted)]"
                >
                  Drop cap
                </p>
                <div className="grid grid-cols-4 gap-2">
                  {DROP_CAP_OPTIONS.map((option) => {
                    const active = settings.dropCap === option.id;
                    return (
                      <button
                        key={option.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => update({ dropCap: option.id })}
                        className={cn(
                          "flex flex-col items-center justify-center h-[62px] rounded-lg border transition-colors outline-none focus-visible:ring-1 focus-visible:ring-[var(--reader-focus)]",
                          active
                            ? "border-[var(--reader-fg)] bg-[var(--reader-chip)]"
                            : "border-[var(--reader-border)] hover:bg-[var(--reader-chip)]",
                        )}
                      >
                        <span
                          aria-hidden="true"
                          className={cn(
                            "text-[24px] leading-none",
                            option.family
                              ? "text-[var(--ink)]"
                              : "text-[var(--reader-muted)]",
                          )}
                          style={{
                            fontFamily:
                              option.id === "text"
                                ? TYPEFACE_FAMILIES[settings.typeface]
                                : option.family,
                          }}
                        >
                          {option.family ? "A" : "–"}
                        </span>
                        <span
                          className={cn(
                            "mt-1 text-[10.5px]",
                            active
                              ? "font-semibold text-[var(--reader-fg)]"
                              : "text-[var(--reader-muted)]",
                          )}
                        >
                          {option.label}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
              {settings.dropCap !== "off" && (
                <Row label="Lines">
                  <Segmented
                    value={String(settings.dropCapLines)}
                    onChange={(lines) =>
                      update({ dropCapLines: Number(lines) })
                    }
                    options={DROP_CAP_LINES.map((n) => ({
                      id: String(n),
                      label: String(n),
                    }))}
                  />
                </Row>
              )}
              <button
                type="button"
                onClick={resetText}
                className="flex items-center gap-1.5 pt-1 text-[12px] text-[var(--reader-muted)] hover:text-[var(--reader-fg)]"
              >
                <RotateCcw size={12} /> Reset text settings
              </button>
            </div>
          )}

          {tab === "answers" && (
            <div
              role="tabpanel"
              id={`${tabsId}-panel-answers`}
              aria-labelledby={`${tabsId}-tab-answers`}
              className="mt-4 space-y-3.5"
            >
              <p className="text-[12.5px] leading-relaxed text-[var(--reader-muted)]">
                How Ask, Explain, Simplify and Define answer when you highlight
                a passage.
              </p>
              <Row label="Length">
                <Segmented
                  value={settings.answerLength}
                  onChange={(answerLength) => update({ answerLength })}
                  options={[
                    { id: "brief", label: "Brief" },
                    { id: "standard", label: "Standard" },
                    { id: "detailed", label: "Detailed" },
                  ]}
                />
              </Row>
              <Row label="Level">
                <Segmented
                  value={settings.answerLevel}
                  onChange={(answerLevel) => update({ answerLevel })}
                  options={[
                    { id: "plain", label: "Plain" },
                    { id: "balanced", label: "Balanced" },
                    { id: "expert", label: "Expert" },
                  ]}
                />
              </Row>
              <Row label="Default">
                <Segmented
                  value={settings.answerDepth}
                  onChange={(answerDepth) => update({ answerDepth })}
                  options={[
                    { id: "quick", label: "Quick" },
                    { id: "deep", label: "Deep" },
                  ]}
                />
              </Row>

              <Row label="Web search">
                <Segmented
                  value={settings.webSearch}
                  onChange={(webSearch) => update({ webSearch })}
                  options={[
                    { id: "off", label: "Off" },
                    { id: "deep", label: "Deep" },
                    { id: "always", label: "Always" },
                  ]}
                />
              </Row>
              <p className="pl-[88px] text-[11.5px] leading-relaxed text-[var(--reader-muted)]">
                Only OpenRouter models can search the web. They may send a
                search query when the text alone cannot answer. Other models and
                offline answers work without search.
              </p>
              <OfflineAnswers />

              <div className="h-px bg-[var(--reader-border)]" />
              <p className="text-[12.5px] text-[var(--reader-muted)]">Models</p>
              {models && !models.available.length ? (
                <p className="text-[12.5px] leading-relaxed text-[var(--reader-fg-soft)]">
                  For online answers and margin notes,{" "}
                  <Link
                    href="/account"
                    onClick={() => setOpen(false)}
                    className="inline-flex min-h-11 items-center underline underline-offset-2 sm:min-h-0"
                  >
                    check providers in Your account
                  </Link>
                </p>
              ) : (
                <>
                  <ModelRow
                    label="Quick"
                    modelRole="quick"
                    models={models}
                    onChange={setModel}
                  />
                  <ModelRow
                    label="Deep"
                    modelRole="deep"
                    models={models}
                    onChange={setModel}
                  />
                  <ModelRow
                    label="Lyrid"
                    modelRole="annotations"
                    models={models}
                    onChange={setModel}
                  />
                  {modelFailed && (
                    <InlineError
                      message="Couldn't change the model."
                      onRetry={() =>
                        setModel(modelFailed.role, modelFailed.model)
                      }
                    />
                  )}
                  <p className="text-[11.5px] leading-relaxed text-[var(--reader-muted)]">
                    Lyrid writes the automatic notes, the end-of-article
                    reflection and summaries. Changes apply to the next one it
                    writes. If a model fails, another of your models steps in.
                    The list comes from the keys in Your account.
                  </p>
                  {models?.panels?.some(
                    (panel) => panel.id === models.selected.annotations,
                  ) && (
                    <p className="text-[11.5px] leading-relaxed text-[var(--reader-muted)]">
                      Three models read each piece. Gemini 4 Neon checks what
                      they found and writes the final notes, summary and idea
                      map. Notes and the full summary each make four calls
                      instead of one, to more expensive models.
                    </p>
                  )}
                </>
              )}
              <div className="h-px bg-[var(--reader-border)]" />
              <p className="text-[11.5px] leading-relaxed text-[var(--reader-muted)]">
                Shortcuts: select text, then press{" "}
                <kbd className="reader-kbd">A</kbd> to ask,{" "}
                <kbd className="reader-kbd">E</kbd> to explain or{" "}
                <kbd className="reader-kbd">S</kbd> to simplify and{" "}
                <kbd className="reader-kbd">D</kbd> to define in context.
              </p>
            </div>
          )}
          {tab === "listen" && (
            <div
              role="tabpanel"
              id={`${tabsId}-panel-listen`}
              aria-labelledby={`${tabsId}-tab-listen`}
            >
              <ListeningSettings
                sample={voiceSample}
                speed={listenSpeed}
                onAddKey={() => setOpen(false)}
              />
            </div>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
