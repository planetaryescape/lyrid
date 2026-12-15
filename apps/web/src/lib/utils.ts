import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";
import { formatRelativeDate } from "./format-date";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatReadTime(minutes: number | undefined): string {
  if (!minutes) return "? min";
  if (minutes < 1) return "< 1 min";
  return `${minutes} min read`;
}

export function formatDate(timestamp: number | undefined): string {
  return formatRelativeDate(timestamp);
}

export function obsidianLink(notePath: string): string {
  // obsidian://open?vault=pkm&file=path/to/note
  const cleanPath = notePath.replace(/\.md$/, "");
  return `obsidian://open?vault=pkm&file=${encodeURIComponent(cleanPath)}`;
}
