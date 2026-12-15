import { Engine, loadLiteRtLm, SamplerType } from "@litert-lm/core";
import { saveAnswerFile } from "./answer-download";
import {
  type AnswerFailure,
  type AnswerMessage,
  type AnswerRequest,
  hasRuntime,
  type Question,
  storedModel,
} from "./answer-files";

let engine: Engine | undefined;
const sample: Question = {
  instructions: "Answer in plain English using just one word from the passage.",
  input: "The ferry leaves at dawn. Which word tells you when it leaves?",
};

const send = (message: AnswerMessage) => self.postMessage(message);

async function answer(model: Engine, { instructions, input }: Question) {
  const chat = await model.createConversation({
    preface: {
      messages: [{ role: "system", content: instructions }],
      extra_context: { enable_thinking: false },
    },
    sessionConfig: {
      maxOutputTokens: 384,
      samplerParams: { type: SamplerType.GREEDY },
    },
  });
  try {
    const reply = await chat.sendMessage(input);
    const text = (
      Array.isArray(reply.content)
        ? reply.content
            .flatMap((c) => (c.type === "text" ? [c.text] : []))
            .join("")
        : reply.content
    )?.trim();
    if (!text || reply.finish_reason !== "stop") throw new Error("runtime");
    return text;
  } finally {
    await chat.delete();
  }
}

async function run(request: AnswerRequest) {
  let phase: AnswerFailure = "storage";
  try {
    let file = await storedModel();
    if (!file && request.kind !== "install")
      return send({ failure: "missing" });
    if (!engine) {
      phase = "unavailable";
      const runtime = await loadLiteRtLm(
        new URL("./", self.location.href).href,
      );
      await runtime.setupDefaultWebGpuDevice();
      if (request.kind !== "answer" && !(await hasRuntime()))
        return send({ failure: "storage" });
      if (!file) {
        phase = "download";
        await saveAnswerFile((progress) => send({ progress }));
        file = await storedModel();
        if (!file) return send({ failure: "missing" });
      }
      phase = "runtime";
      engine = await Engine.create({
        model: file,
        mainExecutorSettings: { maxNumTokens: 8192 },
      });
    }
    phase = request.kind === "answer" ? "question" : "runtime";
    const result = await answer(
      engine,
      request.kind === "answer" ? request : sample,
    );
    if (request.kind !== "answer" && !/\bdawn\b/i.test(result))
      return send({ failure: "runtime" });
    send({ result });
  } catch (e) {
    if (e instanceof Error && e.message === "verification")
      return send({ failure: "verification" });
    if (
      e instanceof Error &&
      (e.message === "storage" ||
        e.name === "QuotaExceededError" ||
        e.name === "NotAllowedError")
    )
      return send({ failure: "storage" });
    send({ failure: phase });
  }
}

self.onmessage = (event: MessageEvent<AnswerRequest>) => {
  void run(event.data);
};
