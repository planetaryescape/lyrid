import { DEFAULT_SPEECH_VOICE } from "../../convex/lib/speechVoices";
import { at, type SampleAccount } from "./harness";
import type { addArticles } from "./library";

type Library = Awaited<ReturnType<typeof addArticles>>;

export async function askQuestions(
  account: SampleAccount,
  { harbour, lanterns }: Library,
  text: string[],
) {
  const { net, reply, writes } = account;
  at("2026-05-12", "11:15");
  net.answer = `Two of your articles agree that a gauge needs a witness: [The harbour that learned to listen](/read/${harbour}) and [Lanterns on the ridge road](/read/${lanterns}).`;
  await reply("action", "library:ask", {
    question: "Who checks a gauge?",
    history: [],
  });
  await reply("action", "library:find", { question: "gauge and keeper" });
  net.matches = [
    {
      articleId: harbour,
      relevant: true,
      reason: "It follows a gauge and the people who read it.",
    },
  ];
  await reply("action", "library:search", { question: "gauge and keeper" });
  net.answer =
    "The table was printed for the quay, so it missed the lock [¶5].";
  await reply("action", "companion:respond", {
    articleId: harbour,
    mode: "ask",
    title: "The harbour that learned to listen",
    selection: text[4],
    paragraphIndex: 4,
    paragraphs: text,
    question: "Why did the table miss the sill?",
    history: [],
    length: "standard",
    level: "balanced",
    depth: "quick",
    web: false,
  });
  writes({ edits: [] });
  await reply("action", "narration:prepare", {
    articleId: harbour,
    text: text[0],
    kind: "prose",
  });
  await reply("action", "speech:sample", { voice: DEFAULT_SPEECH_VOICE });
  await reply("action", "speech:clip", {
    articleId: harbour,
    text: "Every harbour keeps two records.",
    voice: DEFAULT_SPEECH_VOICE,
  });
}
