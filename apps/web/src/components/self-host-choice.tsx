import { SOURCE_URL } from "@/components/source-link";
import { cn } from "@/lib/utils";

export function SelfHostChoice({
  signUpsOpen = true,
  className,
}: {
  signUpsOpen?: boolean;
  className?: string;
}) {
  return (
    <p
      className={cn(
        "max-w-sm text-center text-sm text-[var(--reader-muted)]",
        className,
      )}
    >
      {signUpsOpen
        ? "Sign up here, or host it yourself. "
        : "You can host Lyrid yourself. "}
      The code is open source at{" "}
      <a
        href={SOURCE_URL}
        target="_blank"
        rel="noreferrer"
        className="underline underline-offset-4 hover:text-[var(--reader-fg)]"
      >
        github.com/planetaryescape/lyrid
      </a>
      .
    </p>
  );
}
