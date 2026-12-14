import { Readability } from "@mozilla/readability";

const url = location.href;

function fail(reason: "pdf" | "short" | "large") {
  chrome.runtime
    .sendMessage({ type: "extractionFailed", url, reason })
    .catch(() => {});
}

if (document.contentType === "application/pdf") {
  fail("pdf");
} else {
  let article: ReturnType<Readability["parse"]> = null;
  try {
    const copy = document.cloneNode(true);
    if (copy instanceof Document)
      article = new Readability(copy, {
        maxElemsToParse: 50_000,
        charThreshold: 200,
      }).parse();
  } catch {
    article = null;
  }
  const text = article?.textContent?.trim() ?? "";
  if (article?.content && text.length >= 200) {
    if (new TextEncoder().encode(article.content).byteLength > 2_000_000) {
      fail("large");
    } else {
      chrome.runtime
        .sendMessage({
          type: "extracted",
          url,
          page: {
            title: (article.title || document.title).slice(0, 500),
            html: article.content,
            url,
            author: article.byline?.slice(0, 200) || undefined,
          },
        })
        .catch(() => {});
    }
  } else {
    fail("short");
  }
}
