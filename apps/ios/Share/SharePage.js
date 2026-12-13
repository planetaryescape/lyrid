var ExtensionPreprocessingJS = {
  run(parameters) {
    const named =
      document.querySelector('meta[property="og:title"]')?.content ||
      document.title;
    const heading = document.querySelector("h1")?.textContent.trim();
    const title = heading && named.startsWith(heading) ? heading : named;
    const shared = { url: document.URL, title };
    try {
      const page = document.documentElement.cloneNode(true);
      for (const node of page.querySelectorAll(
        "script,style,noscript,template,svg,iframe,video,audio,canvas,link",
      ))
        node.remove();
      shared.html = page.outerHTML;
    } finally {
      parameters.completionFunction(shared);
    }
  },
};
