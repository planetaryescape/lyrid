import type { Anchor } from "@lyrid/capture/reading";
import { PageText } from "../src/selection";

declare global {
  interface Window {
    measureLookup: (
      anchors: readonly Anchor[],
    ) => Promise<{ ms: number; count: number }>;
  }
}

window.measureLookup = async (anchors) => {
  const index = new PageText(document.querySelector("article")!);
  const start = performance.now();
  const results = await index.locateAll(anchors);
  return {
    ms: performance.now() - start,
    count: results.filter(Boolean).length,
  };
};
