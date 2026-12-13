var SharePage = () => {};

SharePage.prototype = {
  run: (parameters) => {
    var page = document.documentElement.cloneNode(true);
    page
      .querySelectorAll(
        "script,style,noscript,template,svg,iframe,video,audio,canvas,link",
      )
      .forEach((node) => {
        node.remove();
      });
    parameters.completionFunction({
      url: document.URL,
      title: document.title,
      html: page.outerHTML,
    });
  },
};

var ExtensionPreprocessingJS = new SharePage();
