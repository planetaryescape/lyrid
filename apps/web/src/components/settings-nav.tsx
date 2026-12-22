"use client";
import { api } from "@lyrid/backend/convex/_generated/api";
import { useQuery } from "convex/react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

export const SETTINGS_PAGES: Record<string, string> = {
  "/account": "Account",
  "/account/reading": "Reading",
  "/account/services": "AI and voices",
  "/feeds": "Sources",
  "/account/device": "This device",
  "/readers": "Readers",
};
const OWNER_PAGES = new Set(["/readers"]);

export function SettingsNav() {
  const pathname = usePathname();
  const isOwner = useQuery(api.auth.currentReader, {})?.isOwner === true;
  return (
    <nav
      aria-label="Settings"
      className="mb-8 shrink-0 lg:sticky lg:top-[clamp(0.75rem,4svh,3rem)] lg:mb-0 lg:w-44 lg:self-start lg:pt-2"
    >
      <ul className="flex flex-wrap gap-1 -mx-3 lg:flex-col">
        {Object.entries(SETTINGS_PAGES).map(([href, label]) =>
          OWNER_PAGES.has(href) && !isOwner ? null : (
            <li key={href}>
              <Link
                href={href}
                aria-current={pathname === href ? "page" : undefined}
                className={cn(
                  "flex min-h-11 items-center rounded-md px-3 text-sm text-[var(--reader-fg-soft)] transition-colors hover:bg-[var(--reader-chip)] hover:text-[var(--reader-fg)] lg:min-h-10",
                  pathname === href &&
                    "bg-[var(--reader-chip)] font-medium text-[var(--reader-fg)]",
                )}
              >
                {label}
              </Link>
            </li>
          ),
        )}
      </ul>
    </nav>
  );
}
