"use client";
import { api } from "@lyrid/backend/convex/_generated/api";
import { useAction, useConvexAuth } from "convex/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { failureSentence } from "@/lib/failure-copy";
import { primaryControl } from "./settings-controls";

export function AddSharedArticle({ token }: { token: string }) {
  const { isAuthenticated } = useConvexAuth();
  const add = useAction(api.actions.addSharedArticle.add);
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState("");

  if (!isAuthenticated)
    return (
      <Link href={`/shared/${token}/add`} className={primaryControl}>
        Add to my Lyrid
      </Link>
    );

  const run = async () => {
    setAdding(true);
    setError("");
    try {
      const { articleId } = await add({ token });
      router.push(`/read/${articleId}`);
    } catch (reason) {
      setError(
        failureSentence(reason, "Couldn’t add this article. Try again."),
      );
      setAdding(false);
    }
  };

  return (
    <span className="relative">
      <button
        type="button"
        className={primaryControl}
        disabled={adding}
        onClick={() => void run()}
      >
        {adding ? "Adding…" : "Add to my Lyrid"}
      </button>
      {error && (
        <span
          role="alert"
          className="absolute right-0 top-full z-10 mt-2 w-64 rounded-md bg-[var(--reader-surface)] p-3 text-sm text-[var(--danger)] ring-1 ring-[var(--reader-border)]"
        >
          {error}
        </span>
      )}
    </span>
  );
}
