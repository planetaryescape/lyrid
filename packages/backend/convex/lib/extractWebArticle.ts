"use node";
import { EXTRACTION_TIMEOUT_MS } from "./importJobs";
import { interruptible, requestAttempt } from "./requestControl";

export async function extractWebArticle(url: string, html?: string) {
  const attempt = requestAttempt(undefined, EXTRACTION_TIMEOUT_MS);
  const deadline = Date.now() + EXTRACTION_TIMEOUT_MS;
  try {
    const { extract, extractFromHtml } = await import(
      "@extractus/article-extractor"
    );
    const result = await interruptible(
      html
        ? extractFromHtml(html, url)
        : extract(url, {}, { signal: attempt.signal }),
      attempt.signal,
    );
    if (Date.now() >= deadline)
      throw new DOMException(
        "Article extraction deadline exceeded",
        "TimeoutError",
      );
    if (result?.title?.trim().toLowerCase() === "vercel security checkpoint")
      throw new Error("The site needs a browser.");
    return result;
  } finally {
    attempt.abort();
    attempt.dispose();
  }
}
