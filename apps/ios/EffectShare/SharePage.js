var ExtensionPreprocessingJS = {
  run(parameters) {
    const title =
      document.querySelector('meta[property="og:title"]')?.content ||
      document.title ||
      "";
    parameters.completionFunction({ url: document.URL, title });
  },
};
