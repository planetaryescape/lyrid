import type { Native } from "@effect/ui-native";
import { StoryId } from "../../story/SwiftPrimitives";
import { ParagraphView } from "../ParagraphView";
import {
  type ReadingAppearance,
  readingParagraphStyle,
} from "./ReadingAppearance";

const PREVIEW_ID = StoryId.make("18700000-0000-4000-8000-000000000001");
const PREVIEW_TEXT =
  "What stays with us when we close a book? Some of it waits in the margin.";

export function ReadingAppearancePreview<Msg>(
  h: Native.H<Msg>,
  appearance: ReadingAppearance,
) {
  return ParagraphView(h, {
    props: {
      storyId: PREVIEW_ID,
      textVersion: 0,
      paragraphIndex: 0,
      text: PREVIEW_TEXT,
      ...readingParagraphStyle(appearance),
      dropCap: appearance.dropCap,
      dropLines: appearance.dropLines,
      selectable: true,
      accessibilityHint: "Sample text for reading appearance",
    },
  })
    .key("reading-appearance-preview-paragraph")
    .prop("testID", "reading-appearance-preview-paragraph");
}
