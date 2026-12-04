import { Readability } from "@mozilla/readability";

const copy = document.cloneNode(true);
if (!(copy instanceof Document)) throw new Error("Document clone unavailable");
const article = new Readability(copy, {
  maxElemsToParse: 50_000,
  charThreshold: 200,
}).parse();

if (article?.content && (article.textContent?.trim().length ?? 0) >= 200) {
  chrome.runtime
    .sendMessage({
      type: "extracted",
      page: {
        title: (article.title || document.title).slice(0, 500),
        html: article.content,
        url: location.href,
        author: article.byline?.slice(0, 200) || undefined,
      },
    })
    .catch(() => {});
} else {
  chrome.runtime.sendMessage({ type: "extractionFailed" }).catch(() => {});
}
