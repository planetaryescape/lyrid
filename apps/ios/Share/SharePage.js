var SharePage = function () {};

SharePage.prototype = {
  run: function (parameters) {
    var page = document.documentElement.cloneNode(true);
    page
      .querySelectorAll("script,style,noscript,template,svg,iframe,video,audio,canvas,link")
      .forEach(function (node) {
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
