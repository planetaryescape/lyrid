"use client";
import { Check } from "lucide-react";

export function KeepButton({
  kept,
  disabled = false,
  thing,
  onKeep,
}: {
  kept: boolean;
  disabled?: boolean;
  thing: "answer" | "note";
  onKeep: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onKeep}
      disabled={kept || disabled}
      title={kept ? "Kept in your notes" : `Keep this ${thing} in your notes`}
      className="mr-1 flex h-11 items-center gap-1 rounded-md px-2 text-[12px] font-medium text-[var(--reader-fg-soft)] transition-colors hover:bg-[var(--reader-chip)] hover:text-[var(--reader-fg)] disabled:pointer-events-none disabled:opacity-60 sm:h-7"
    >
      {kept && <Check size={13} aria-hidden />}
      {kept ? "Kept" : "Keep"}
    </button>
  );
}
