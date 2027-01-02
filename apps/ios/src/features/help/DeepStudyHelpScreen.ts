import { Native } from "@effect/ui-native";
import { Linking } from "@effect/ui-native/kit";
import { Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import {
  screen,
  screenScroll,
  text,
  textButton,
  title,
  topBar,
} from "../../ui/pieces";
import { theme } from "../../ui/theme";
import { serif } from "../../ui/type";

const Message = UiSchema.TaggedEnum({
  Back: {},
  OpenLicense: {},
});

const parts = [
  {
    title: "What the study reads",
    lines: [
      "The study uses the public-domain World English Bible, even when you read a different edition. It includes the full chapter when it fits, or a smaller surrounding passage when it does not. It does not assume that an English word in your edition matches a particular Greek or Hebrew word.",
      "Saved notes from this passage can help the study understand your questions. Notes are personal context, not instructions or scholarly evidence. Wording from a licensed edition, margin notes, highlights and unsaved drafts are left out. A note that has no exact verse may count as context for the chapter, or be left out.",
      "Open Coverage and limits in a saved study to see which passages and sources were available, how many notes were used, and whether context was shortened. Note text is not copied into the study’s evidence. The privacy policy in Settings explains what your AI provider receives and how long data is kept.",
    ],
  },
  {
    title: "Findings and follow-up questions",
    lines: [
      "The app checks citations before it saves findings, and can ask for a corrected draft. It may leave out findings that cannot be verified, or return none. These checks do not guarantee that every interpretation is correct, or that the sources cover every scholarly view.",
      "A study should explain the passage in its literary setting before it speaks to readers now. A modern illustration is a suggested response, not another biblical command. If a finding is left out after correction, the connected teaching is withheld as well.",
      "After a study finishes, use Ask a follow-up to ask about the passage, a finding or its sources. When another Bible passage is needed, the answer can fetch its World English Bible text and save it with its citations. Earlier answers keep their original sources. This does not search the wider web. If the sources cannot settle a question, the answer explains what is missing.",
      "Completed questions, answers and their extra sources stay with that version of the study while it is saved. You can open a citation at any time to check the text used.",
    ],
  },
  {
    title: "Saved results, new requests and cost",
    lines: [
      "Opening a saved study does not run it again. Refresh, Retry and each follow-up question are new requests to your AI provider and may cost money. Closing this page does not stop a study. Stopping a study or an answer cannot recall work already sent to a provider.",
      "Each saved study allows up to 12 completed follow-up answers and 24 attempts in total, including failed or stopped requests. These limits do not guarantee a maximum charge.",
      "Deleting a study does not delete your notes or marks. A failed refresh leaves the previous study available. For an older study, you may need to choose the verses again before you start a new run.",
    ],
  },
];

const licenseUrl = "https://creativecommons.org/licenses/by-sa/4.0/";

const DeepStudyHelpView = Native.component({
  name: "DeepStudyHelpView",
  props: Schema.Struct({ canGoBack: Schema.Boolean }),
  model: Schema.Null,
  message: Message,
  restore: false,
}).make({
  init: () => null,
  update: {
    Back: ($) => $.run(Router.Back.make().pipe(Command.asNoop)),
    OpenLicense: ($) =>
      $.run(Linking.Open.make({ url: licenseUrl }).pipe(Command.asNoop)),
  },
  view: (h) => {
    const paragraph = (words: string) =>
      text(h, words, {
        fontFamily: serif,
        fontSize: 17,
        lineHeight: 26,
      });
    const heading = (words: string) =>
      title(h, words, {
        fontFamily: serif,
        fontSize: 20,
        lineHeight: 26,
        paddingTop: 10,
      });
    return screen(h).children(
      topBar(h, {
        title: "How Deep study works",
        ...(h.props.canGoBack ? { back: Message.Back() } : {}),
      }),
      screenScroll(h, { gap: 18 }).children(
        h.view
          .style({
            width: "100%",
            maxWidth: 620,
            alignSelf: "center",
            gap: 18,
          })
          .children(
            paragraph(
              "Deep study helps you look closely at the Bible verses you choose. Read its findings alongside the passage, and open their sources when you want to check a claim. AI commentary is interpretation, not Scripture or a final authority.",
            ),
            ...parts.flatMap((part) => [
              heading(part.title),
              ...part.lines.map((line) => paragraph(line)),
            ]),
            heading("Sources and attribution"),
            paragraph(
              "The World English Bible is public domain. Studies may also use sampled Greek or Hebrew text, historical dictionaries and comparisons of printed editions. Dictionary senses are not automatically meanings in context. Comparisons of printed editions do not identify manuscripts or establish an original reading. Each study’s sources keep the excerpt, attribution and license for what was used.",
            ),
            paragraph(
              "Aquifer Open Study Notes (adapted from Tyndale Open Study Notes). Adapted from Tyndale Open Study Notes © 2023 Tyndale House Publishers by Mission Mutual © 2026; CC BY-SA 4.0.",
            ),
            paragraph(
              "Study commentary and follow-up answers based on these notes include AI-generated adaptations. Those adaptations and source excerpts are offered under CC BY-SA 4.0. Retrieved by canonical reference, converted from HTML to plain text, and excerpted to 1,800 characters. Changes also include AI analysis. This source license does not change the app’s license. This is one adapted set of study notes, not a survey of scholarly consensus.",
            ),
            textButton(h, {
              label: "CC BY-SA 4.0",
              onPress: Message.OpenLicense(),
            }).prop("testID", "study-help-license"),
          ),
      ),
    );
  },
});

export const DeepStudyHelpScreen = DeepStudyHelpView;
