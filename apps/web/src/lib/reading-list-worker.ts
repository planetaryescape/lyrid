import "./zod-config";
import { previewReadingList } from "./reading-list-file";

self.onmessage = async (event: MessageEvent<File>) => {
  try {
    self.postMessage({ result: await previewReadingList(event.data) });
  } catch (error) {
    self.postMessage({
      error:
        error instanceof Error ? error.message : "Couldn’t read that file.",
    });
  }
};
