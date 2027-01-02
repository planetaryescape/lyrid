var ExtensionPreprocessingJS = {
  run(parameters) {
    const named =
      document.querySelector('meta[property="og:title"]')?.content ||
      document.title ||
      "";
    const shared = { url: document.URL, title: named };
    const excluded =
      "nav,footer,aside,form,dialog,input,textarea,select,button,template,script,style,noscript,svg,iframe,video,audio,canvas,[hidden],[aria-hidden=true],[contenteditable],[role=navigation],[role=dialog]";
    const block =
      "ADDRESS,ARTICLE,BLOCKQUOTE,DIV,DL,DT,DD,FIELDSET,FIGCAPTION,FIGURE,H1,H2,H3,H4,H5,H6,HR,LI,MAIN,OL,P,PRE,SECTION,TABLE,TR,UL";
    function textOf(node) {
      if (node.nodeType === Node.TEXT_NODE) return node.data;
      if (node.nodeType !== Node.ELEMENT_NODE || node.matches(excluded))
        return "";
      const inner = Array.from(node.childNodes, textOf).join("");
      if (node.localName === "br") return "\n";
      return block.includes(node.tagName) ? "\n" + inner + "\n" : inner;
    }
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
      if (!document.body) {
        parameters.completionFunction(shared);
        return;
      }
      const page = document.implementation.createHTMLDocument(named);
      const author = document.querySelector("meta[name=author]")?.content;
      if (author) {
        const meta = page.createElement("meta");
        meta.name = "author";
        meta.content = author;
        page.head.append(meta);
      }
      const heading = document.querySelector("h1")?.textContent.trim();
      if (heading && named.startsWith(heading)) {
        shared.title = heading;
        page.title = heading;
      }
      copy(document.body, page.body);
      const html = page.documentElement.outerHTML;
      if (html.length <= 2_000_000) shared.html = html;
      const text = textOf(document.body)
        .split(/\n+/)
        .map((line) => line.replace(/[ \t]+/g, " ").trim())
        .filter(Boolean)
        .join("\n");
      if (text && text.length <= 250_000) shared.text = text;
    } catch {
      shared.title = named;
    } finally {
      parameters.completionFunction(shared);
    }
  },
};
