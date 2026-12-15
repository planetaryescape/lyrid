var ExtensionPreprocessingJS = {
  run(parameters) {
    const named =
      document.querySelector('meta[property="og:title"]')?.content ||
      document.title;
    const shared = { url: document.URL, title: named };
    const excluded =
      "nav,footer,aside,form,dialog,input,textarea,select,button,template,script,style,noscript,svg,iframe,video,audio,canvas,[hidden],[aria-hidden=true],[contenteditable],[role=navigation],[role=dialog]";
    function copy(source, target) {
      for (const node of source.childNodes) {
        if (node.nodeType === Node.TEXT_NODE) {
          target.append(node.data);
          continue;
        }
        if (node.nodeType !== Node.ELEMENT_NODE || node.matches(excluded))
          continue;
        if (
          !node.checkVisibility({
            checkOpacity: true,
            checkVisibilityCSS: true,
          }) &&
          window.getComputedStyle(node).display !== "contents"
        )
          continue;
        const element = target.ownerDocument.createElement(node.localName);
        if (
          node.localName === "a" &&
          ["http:", "https:"].includes(node.protocol)
        )
          element.setAttribute("href", node.href);
        if (node.localName === "img" && node.alt)
          element.setAttribute("alt", node.alt);
        target.append(element);
        copy(node, element);
      }
    }
    try {
      if (!document.body) return;
      const page = document.implementation.createHTMLDocument(named);
      const author = document.querySelector("meta[name=author]")?.content;
      if (author) {
        const meta = page.createElement("meta");
        meta.name = "author";
        meta.content = author;
        page.head.append(meta);
      }
      copy(document.body, page.body);
      const heading = page.querySelector("h1")?.textContent.trim();
      if (heading && named.startsWith(heading)) {
        shared.title = heading;
        page.title = heading;
      }
      const html = page.documentElement.outerHTML;
      if (html.length <= 8_000_000) shared.html = html;
    } catch {
      shared.title = named;
    } finally {
      parameters.completionFunction(shared);
    }
  },
};
