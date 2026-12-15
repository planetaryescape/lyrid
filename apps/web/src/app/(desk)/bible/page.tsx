import { Suspense } from "react";
import { BibleStudy } from "@/components/bible-study";

export default function BiblePage() {
  return (
    <Suspense
      fallback={
        <main
          id="main-content"
          tabIndex={-1}
          className="px-5 py-10 outline-none"
        >
          <p role="status">Opening Bible study…</p>
        </main>
      }
    >
      <BibleStudy />
    </Suspense>
  );
}
