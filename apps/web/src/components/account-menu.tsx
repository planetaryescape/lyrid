"use client";
import { api } from "@lyrid/backend/convex/_generated/api";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import * as Popover from "@radix-ui/react-popover";
import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ChevronRight, UserRound } from "lucide-react";
import Link from "next/link";
import { Component, type ReactNode, useEffect, useId, useState } from "react";
import { AboutLyrid } from "@/components/about-lyrid";
import { InstallAppContent, useInstallPrompt } from "@/components/install-app";
import { ago } from "@/components/readwise-card";
import { signOutAndClearOffline } from "@/lib/offline/context";
import { useReaderSettings } from "@/lib/reader-settings";
import { THEMES } from "@/lib/reader-themes";
import { emitCommand } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";

const MENU_ITEM =
  "flex min-h-11 sm:min-h-9 cursor-default items-center justify-between gap-6 rounded-md px-2.5 py-2 font-sans text-sm text-[var(--ink)] outline-none data-[highlighted]:bg-[var(--reader-chip)]";
const HAIRLINE = "my-1 mx-1.5 h-px bg-[var(--reader-border)]";

interface ReadwiseStatus {
  connected: boolean;
  syncedAt: number | null;
  error: string | null;
}
type FeedStatus = FunctionReturnType<typeof api.feedStatus.status>;

/**
 * Seven swatches that change the theme live. They are menu items so arrow keys
 * reach them, and selecting one keeps the menu open so the change can be seen.
 * The desk layout and the reader both apply the stored theme to the page.
 */
function ThemeRow() {
  const { settings, update } = useReaderSettings();
  const labelId = useId();
  return (
    <div className="px-1 pb-1.5 pt-1">
      <p
        id={labelId}
        className="px-1.5 pb-1.5 text-xs text-[var(--reader-muted)]"
      >
        Theme
      </p>
      {/* A radio group: each swatch is a menuitemradio, and the chosen one is aria-checked */}
      <DropdownMenu.RadioGroup
        aria-labelledby={labelId}
        value={settings.theme}
        onValueChange={(value) => {
          const theme = THEMES.find((t) => t.id === value);
          if (theme) update({ theme: theme.id });
        }}
        className="grid grid-cols-7 gap-0.5"
      >
        {THEMES.map((theme) => {
          const active = settings.theme === theme.id;
          return (
            <DropdownMenu.RadioItem
              key={theme.id}
              value={theme.id}
              // Keep the menu open, so themes can be compared one after another
              onSelect={(event) => event.preventDefault()}
              className="flex min-h-11 sm:min-h-0 cursor-default flex-col items-center gap-1 rounded-md px-0.5 py-1 outline-none data-[highlighted]:bg-[var(--reader-chip)]"
            >
              <span
                aria-hidden
                className={cn(
                  "relative flex h-8 w-8 items-center justify-center overflow-hidden rounded-full font-serif text-[13px] leading-none ring-1 ring-black/15",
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
                  className="relative"
                  style={
                    theme.id === "auto"
                      ? { mixBlendMode: "difference", color: "#faf8f5" }
                      : undefined
                  }
                >
                  Aa
                </span>
              </span>
              <span
                className={cn(
                  "text-[10.5px] leading-none",
                  active
                    ? "font-semibold text-[var(--reader-fg)]"
                    : "text-[var(--reader-muted)]",
                )}
              >
                {theme.label}
              </span>
            </DropdownMenu.RadioItem>
          );
        })}
      </DropdownMenu.RadioGroup>
    </div>
  );
}

/**
 * One sentence for the avatar menu's status line. A failure takes the line
 * over, because a failed source is the only thing the menu should shout about.
 */
export function sourceStatus(
  readwise: ReadwiseStatus | null | undefined,
  feeds: FeedStatus | null | undefined,
): { line: string; failed: boolean; unknown?: boolean; href?: string } {
  if (readwise?.error)
    return {
      line: "Readwise sync failed.",
      failed: true,
      href: "/feeds#readwise",
    };
  if (feeds?.ready && feeds.failed === 1)
    return {
      line: `“${feeds.failingTitle}” couldn’t be fetched.`,
      failed: true,
      href: feeds.failingFeedId
        ? `/feeds#feed-${feeds.failingFeedId}`
        : "/feeds#failing-feeds",
    };
  if (feeds?.ready && feeds.failed > 1)
    return {
      line: `${feeds.failed} sources couldn’t be fetched.`,
      failed: true,
      href: "/feeds#failing-feeds",
    };

  if (!feeds?.ready || readwise === undefined)
    return {
      line:
        feeds === null
          ? "Source status unavailable. Open Sources to check."
          : "Checking source status…",
      failed: false,
      unknown: true,
      ...(feeds === null ? { href: "/feeds" } : {}),
    };
  const parts: string[] = [];
  if (readwise) {
    if (!readwise.connected) parts.push("Readwise not connected");
    else if (readwise.syncedAt)
      parts.push(`Readwise synced ${ago(readwise.syncedAt)}`);
    else parts.push("Readwise first sync pending");
  }
  parts.push(
    feeds.total === 0
      ? "No sources yet"
      : `${feeds.total} ${feeds.total === 1 ? "source" : "sources"}`,
  );
  return { line: parts.join(" · "), failed: false };
}

/**
 * The avatar at the right of the header. It holds the settings pages (Sources,
 * Readers for the owner, Settings) and the rarely used actions, and shows one
 * line of source status. Unknown status stays marked until it can be verified.
 */
class SourceStatusBoundary extends Component<
  { children: ReactNode; readwise?: ReadwiseStatus },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <AccountMenuContent
        readwise={this.props.readwise}
        feeds={null}
        retryStatus={() => this.setState({ failed: false })}
      />
    ) : (
      this.props.children
    );
  }
}

export function AccountMenu() {
  return (
    <SourceStatusBoundary>
      <ReadwiseStatusSubscription />
    </SourceStatusBoundary>
  );
}

function ReadwiseStatusSubscription() {
  const readwise = useQuery(api.readwise.status, {});
  return (
    <SourceStatusBoundary readwise={readwise}>
      <SourceStatusSubscription readwise={readwise} />
    </SourceStatusBoundary>
  );
}

function SourceStatusSubscription({
  readwise,
}: {
  readwise: ReadwiseStatus | undefined;
}) {
  const feeds = useQuery(api.feedStatus.status, {});
  return <AccountMenuContent readwise={readwise} feeds={feeds} />;
}

function AccountMenuContent({
  readwise,
  feeds,
  retryStatus,
}: {
  readwise: ReadwiseStatus | undefined;
  feeds: FeedStatus | null | undefined;
  retryStatus?: () => void;
}) {
  const reader = useQuery(api.auth.currentReader, {});
  const isOwner = reader?.isOwner === true;
  const { installed, prompt, clearPrompt } = useInstallPrompt();
  const [menuOpen, setMenuOpen] = useState(false);
  const [installOpen, setInstallOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const status = sourceStatus(readwise, feeds);

  useEffect(() => {
    if (installed) setInstallOpen(false);
  }, [installed]);

  return (
    <Popover.Root open={installOpen} onOpenChange={setInstallOpen}>
      <DropdownMenu.Root
        modal={false}
        open={menuOpen}
        onOpenChange={setMenuOpen}
      >
        <Popover.Anchor asChild>
          <DropdownMenu.Trigger asChild>
            <button
              type="button"
              aria-label={
                status.failed
                  ? "Account, a source needs attention"
                  : status.unknown
                    ? "Account, source status unavailable"
                    : "Account"
              }
              title="Account"
              className="relative flex h-11 w-11 md:h-8 md:w-8 items-center justify-center rounded-full ring-1 ring-[var(--reader-border-strong)] text-[var(--reader-muted)] hover:text-[var(--reader-fg)]"
            >
              <UserRound size={17} />
              {(status.failed || status.unknown) && (
                <span
                  aria-hidden
                  data-source-status={status.failed ? "failed" : "unknown"}
                  className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-[var(--danger)] ring-2 ring-[var(--reader-bg)]"
                />
              )}
            </button>
          </DropdownMenu.Trigger>
        </Popover.Anchor>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            align="end"
            sideOffset={8}
            collisionPadding={12}
            className="reader-menu z-50 w-72 max-w-[calc(100vw-24px)] p-1.5 outline-none"
          >
            <DropdownMenu.Label
              className={cn(
                "px-2.5 pt-2 font-normal",
                status.href ? "pb-1" : "pb-2.5",
              )}
            >
              <span className="block truncate text-sm font-medium text-[var(--ink)]">
                {reader?.email}
              </span>
              {isOwner && (
                <span className="block text-xs text-[var(--reader-muted)]">
                  Owner
                </span>
              )}
              {!status.href && (
                <span className="mt-1.5 block text-xs leading-snug text-[var(--reader-muted)]">
                  {status.line}
                </span>
              )}
            </DropdownMenu.Label>
            {status.href && (
              <DropdownMenu.Item
                className={cn(
                  "flex min-h-11 sm:min-h-9 cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-2 font-sans text-xs leading-snug outline-none data-[highlighted]:bg-[var(--reader-chip)]",
                  status.failed
                    ? "text-[var(--danger)]"
                    : "text-[var(--reader-muted)]",
                )}
                asChild
              >
                <Link href={status.href}>
                  <span className="min-w-0 flex-1">{status.line}</span>
                  <ChevronRight
                    size={14}
                    aria-hidden
                    className="shrink-0 opacity-75"
                  />
                </Link>
              </DropdownMenu.Item>
            )}
            {retryStatus && (
              <DropdownMenu.Item className={MENU_ITEM} onSelect={retryStatus}>
                Retry source status
              </DropdownMenu.Item>
            )}
            <DropdownMenu.Separator className={HAIRLINE} />
            {/* The header shows Your reading from md up; the phone bar has no slot for it */}
            <DropdownMenu.Item className={cn(MENU_ITEM, "md:hidden")} asChild>
              <Link href="/reading">Your reading</Link>
            </DropdownMenu.Item>
            <DropdownMenu.Item className={MENU_ITEM} asChild>
              <Link href="/feeds">Sources</Link>
            </DropdownMenu.Item>
            {isOwner && (
              <DropdownMenu.Item className={MENU_ITEM} asChild>
                <Link href="/readers">Readers</Link>
              </DropdownMenu.Item>
            )}
            <DropdownMenu.Item className={MENU_ITEM} asChild>
              <Link href="/account">Settings</Link>
            </DropdownMenu.Item>
            <DropdownMenu.Separator className={HAIRLINE} />
            <ThemeRow />
            <DropdownMenu.Separator className={HAIRLINE} />
            {!installed && (
              <DropdownMenu.Item
                className={MENU_ITEM}
                onSelect={() => setInstallOpen(true)}
              >
                Install app
              </DropdownMenu.Item>
            )}
            <DropdownMenu.Item
              className={MENU_ITEM}
              onSelect={() => emitCommand("open-shortcuts")}
            >
              Keyboard shortcuts
              <kbd className="reader-kbd text-[11px]">?</kbd>
            </DropdownMenu.Item>
            <DropdownMenu.Item
              className={MENU_ITEM}
              onSelect={() => setAboutOpen(true)}
            >
              About Lyrid
            </DropdownMenu.Item>
            <DropdownMenu.Separator className={HAIRLINE} />
            <DropdownMenu.Item
              className={MENU_ITEM}
              onSelect={() => void signOutAndClearOffline()}
            >
              Sign out
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      {!installed && (
        <InstallAppContent
          prompt={prompt}
          clearPrompt={clearPrompt}
          onDone={() => setInstallOpen(false)}
        />
      )}
      <AboutLyrid open={aboutOpen} onClose={() => setAboutOpen(false)} />
    </Popover.Root>
  );
}
