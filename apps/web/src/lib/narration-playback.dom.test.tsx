// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { pickVoice, useDeviceVoice } from "./device-voice";
import type { TextPreparer } from "./narration-preparation";
import { useNaturalVoice } from "./use-natural-voice";

class AudioStub {
  static instances: AudioStub[] = [];
  src = "";
  currentTime = 0;
  get duration(): number {
    throw new Error("Do not use unreliable MP3 duration");
  }
  play = vi.fn(async () => {});
  pause = vi.fn();
  load = vi.fn();
  listeners = new Map<string, (() => void)[]>();
  constructor() {
    AudioStub.instances.push(this);
  }
  addEventListener(name: string, fn: () => void) {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), fn]);
  }
  removeAttribute(name: string) {
    if (name === "src") this.src = "";
  }
  fire(name: string) {
    for (const fn of this.listeners.get(name) ?? []) fn();
  }
}
const browserVoice = (
  name: string,
  lang: string,
  localService = true,
  isDefault = false,
): SpeechSynthesisVoice => ({
  name,
  voiceURI: name,
  lang,
  localService,
  default: isDefault,
});

class Utterance {
  voice: SpeechSynthesisVoice | null = null;
  lang = "";
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onboundary: ((event: { charIndex: number }) => void) | null = null;
  constructor(public text: string) {}
}
let root: Root;
let article: HTMLElement;
let device: ReturnType<typeof useDeviceVoice>;
let natural: ReturnType<typeof useNaturalVoice>;
let y = 0;
const scroll = vi.fn((options: ScrollToOptions) => {
  y = options.top ?? y;
  window.dispatchEvent(new Event("scroll"));
  window.dispatchEvent(new Event("scrollend"));
});
const speak = vi.fn<(utterance: Utterance) => void>();
let nativePaused = false;
const heard: Utterance[] = [];
const clip = vi.fn(async () => new Blob(["audio"], { type: "audio/mpeg" }));
function Device({ prepare }: { prepare?: TextPreparer }) {
  device = useDeviceVoice(
    { current: article },
    "a1",
    "u1",
    "source",
    "",
    1,
    prepare,
  );
  return null;
}
function Natural() {
  natural = useNaturalVoice(
    { current: article },
    "a1",
    "u1",
    "source",
    "",
    clip,
  );
  return null;
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Audio", AudioStub);
  vi.stubGlobal("SpeechSynthesisUtterance", Utterance);
  nativePaused = false;
  heard.length = 0;
  speak.mockImplementation((utterance: Utterance) => {
    if (!nativePaused) heard.push(utterance);
  });
  vi.stubGlobal("speechSynthesis", {
    speak,
    cancel: vi.fn(),
    pause: vi.fn(() => {
      nativePaused = true;
    }),
    resume: vi.fn(() => {
      nativePaused = false;
    }),
    get paused() {
      return nativePaused;
    },
    getVoices: () => [browserVoice("Samantha", "en-US")],
  });
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  Object.defineProperty(window, "scrollY", {
    get: () => y,
    configurable: true,
  });
  Object.defineProperty(window, "innerHeight", {
    value: 800,
    configurable: true,
  });
  Object.defineProperty(window, "scrollTo", {
    value: scroll,
    configurable: true,
  });
  URL.createObjectURL = vi.fn(() => "blob:audio");
  URL.revokeObjectURL = vi.fn();
  document.body.innerHTML =
    '<article><div data-article-body><p data-para="1">One passage with many words is read at a steady pace, and its later lines should remain visible while the narration continues to the end.</p><p data-para="2">The end.</p></div></article><div id="root"></div>';
  article = document.querySelector("article")!;
  const first = article.querySelector<HTMLElement>("p")!;
  first.getBoundingClientRect = () =>
    ({ top: 100 - y, bottom: 1900 - y, height: 1800 }) as DOMRect;
  y = 0;
  AudioStub.instances = [];
  scroll.mockClear();
  speak.mockClear();
  clip.mockClear();
  root = createRoot(document.getElementById("root")!);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it("keeps the later part of a tall source passage visible as natural speech advances, without MP3 duration", async () => {
  await act(async () => root.render(<Natural />));
  await act(async () => natural.speakFrom(0));
  expect(natural.status).toBe("playing");
  const before = y;
  const audio = AudioStub.instances[0];
  audio.currentTime = 8;
  await act(async () => audio.fire("timeupdate"));
  expect(y).toBeGreaterThan(before);
  expect(natural.following).toBe(true);
  expect(natural.index).toBe(0);
});

it("prepares device speech before speaking, and follows its source with boundary events", async () => {
  const prepare = vi.fn(
    async () => "Prepared words. The complete source is represented here.",
  );
  await act(async () => root.render(<Device prepare={prepare} />));
  await act(async () => device.speakFrom(0));
  expect(prepare).toHaveBeenCalledOnce();
  const utterance = speak.mock.calls[0][0];
  expect(utterance.text).toBe(
    "Prepared words. The complete source is represented here.",
  );
  const before = y;
  await act(async () =>
    utterance.onboundary?.({ charIndex: utterance.text.length - 2 }),
  );
  expect(y).toBeGreaterThan(before);
  expect(device.index).toBe(0);
});

it.each([
  [browserVoice("Cloud", "en-US", false)],
  [browserVoice("Other", "fr-FR")],
])(
  "never sends passages to a remote or mismatched fallback voice: %o",
  async (voice) => {
    const service = Object.assign(new EventTarget(), window.speechSynthesis);
    vi.spyOn(service, "getVoices").mockReturnValue([voice]);
    vi.stubGlobal("speechSynthesis", service);
    const prepare = vi.fn(async (text: string) => text);
    await act(async () => root.render(<Device prepare={prepare} />));
    vi.useFakeTimers();
    try {
      await act(async () => device.speakFrom(0));
      expect(device.preparing).toBe(true);
      await act(async () => vi.advanceTimersByTimeAsync(2500).then(() => {}));
    } finally {
      vi.useRealTimers();
    }
    expect(device.error).toContain("No device voice");
    expect(speak).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
  },
);

it("waits for the browser list, never speaks with an unknown default and cancels a stale wait", async () => {
  const service = Object.assign(new EventTarget(), window.speechSynthesis);
  const voices = vi.spyOn(service, "getVoices").mockReturnValue([]);
  vi.stubGlobal("speechSynthesis", service);
  await act(async () => root.render(<Device />));
  await act(async () => device.speakFrom(0));
  expect(device.preparing).toBe(true);
  expect(speak).not.toHaveBeenCalled();
  await act(async () => device.stop());
  await act(async () => device.speakFrom(1));
  voices.mockReturnValue([browserVoice("Samantha", "en-US")]);
  await act(async () => {
    service.dispatchEvent(new Event("voiceschanged"));
  });
  expect(speak).toHaveBeenCalledOnce();
  expect(speak.mock.calls[0][0].text).toBe("The end.");
});

it("waits through remote or mismatched inventories until the local accent arrives", async () => {
  const service = Object.assign(new EventTarget(), window.speechSynthesis);
  const voices = vi
    .spyOn(service, "getVoices")
    .mockReturnValue([browserVoice("Cloud", "en-US", false)]);
  vi.stubGlobal("speechSynthesis", service);
  vi.spyOn(navigator, "languages", "get").mockReturnValue(["en-ZA", "en-GB"]);
  article.querySelector("p")!.lang = "en";
  await act(async () => root.render(<Device />));
  await act(async () => device.speakFrom(0));
  voices.mockReturnValue([browserVoice("French", "fr-FR")]);
  await act(async () => {
    service.dispatchEvent(new Event("voiceschanged"));
  });
  expect(speak).not.toHaveBeenCalled();
  const chosen = browserVoice("Zola", "en-ZA");
  voices.mockReturnValue([browserVoice("Jane", "en-GB"), chosen]);
  await act(async () => {
    service.dispatchEvent(new Event("voiceschanged"));
  });
  expect(speak).toHaveBeenCalledOnce();
  expect(speak.mock.calls[0][0].voice).toBe(chosen);
  expect(device.voiceName).toBe("Zola · System");
  vi.restoreAllMocks();
});

it("offers retry when no voices arrive", async () => {
  vi.useFakeTimers();
  try {
    const service = Object.assign(new EventTarget(), window.speechSynthesis);
    vi.spyOn(service, "getVoices").mockReturnValue([]);
    vi.stubGlobal("speechSynthesis", service);
    await act(async () => root.render(<Device />));
    await act(async () => device.speakFrom(0));
    await act(async () => vi.advanceTimersByTimeAsync(2600).then(() => {}));
    expect(device.error).toContain("No device voice");
    expect(speak).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("uses the passage language and reuses the next preparation once speech starts", async () => {
  const prepare = vi.fn(async (text: string) => text);
  const first = article.querySelector("p")!;
  first.lang = "en-ZA";
  const voices = [
    browserVoice("Natural", "de-DE"),
    browserVoice("Online natural", "en-ZA", false),
    browserVoice("Default", "en-ZA", true, true),
    browserVoice("Enhanced", "en-ZA"),
  ];
  vi.spyOn(window.speechSynthesis, "getVoices").mockReturnValue(voices);
  expect(pickVoice(voices, "es")).toBeNull();
  await act(async () => root.render(<Device prepare={prepare} />));
  await act(async () => device.speakFrom(0));
  const line = speak.mock.calls[0][0];
  expect(line.voice).toBe(voices[3]);
  expect(line.lang).toBe("en-ZA");
  expect(prepare).toHaveBeenCalledOnce();
  await act(async () => line.onstart?.());
  expect(prepare).toHaveBeenCalledTimes(2);
  await act(async () => line.onend?.());
  expect(prepare).toHaveBeenCalledTimes(2);
  expect(speak).toHaveBeenCalledTimes(2);
});

it("releases the paused device voice when retrying a failed preparation", async () => {
  let reject!: (reason: Error) => void;
  const prepare = vi
    .fn<TextPreparer>()
    .mockImplementationOnce(
      () =>
        new Promise((_, fail) => {
          reject = fail;
        }),
    )
    .mockResolvedValue("Prepared again.");
  await act(async () => root.render(<Device prepare={prepare} />));
  await act(async () => device.speakFrom(0));
  await act(async () => device.togglePause());
  await act(async () => reject(new Error("Offline")));
  expect(device.error).toBeTruthy();
  await act(async () => device.retry());
  expect(nativePaused).toBe(false);
  expect(device.paused).toBe(false);
  expect(heard.map((item) => item.text)).toEqual(["Prepared again."]);
});

it("holds device speech if Pause was pressed during preparation, then speaks on Resume", async () => {
  let finish!: (text: string) => void;
  const prepare: TextPreparer = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  await act(async () => root.render(<Device prepare={prepare} />));
  await act(async () => device.speakFrom(0));
  expect(device.preparing).toBe(true);
  await act(async () => device.togglePause());
  await act(async () => finish("Prepared."));
  expect(speak).not.toHaveBeenCalled();
  await act(async () => device.togglePause());
  expect(speak.mock.calls[0][0].text).toBe("Prepared.");
  expect(heard.map((utterance) => utterance.text)).toEqual(["Prepared."]);
});

it("starts within a table range and skips past it on device Next, rather than replaying the same table", async () => {
  article.innerHTML =
    '<div data-article-body><p data-para="1">Before.</p><table><tr><td><p data-para="2">A</p></td><td><p data-para="3">-2</p></td></tr></table><p data-para="4">After.</p></div>';
  await act(async () => root.render(<Device />));
  await act(async () => device.speakFrom(2));
  expect(speak.mock.calls.at(-1)?.[0].text).toContain("-2");
  expect(article.querySelector("table")?.hasAttribute("data-speaking")).toBe(
    true,
  );
  await act(async () => device.next());
  expect(speak.mock.calls.at(-1)?.[0].text).toBe("After.");
  expect(device.index).toBe(3);
  await act(async () => device.previous());
  expect(article.querySelector("table")?.hasAttribute("data-speaking")).toBe(
    true,
  );
  await act(async () => device.next());
  expect(speak.mock.calls.at(-1)?.[0].text).toBe("After.");
});

it("drops device preparation after Stop and reports a preparation failure without speaking raw source", async () => {
  let finish!: (text: string) => void;
  const prepare: TextPreparer = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  await act(async () => root.render(<Device prepare={prepare} />));
  await act(async () => device.speakFrom(0));
  await act(async () => device.stop());
  await act(async () => finish("Late private text."));
  expect(speak).not.toHaveBeenCalled();
  await act(async () =>
    root.render(
      <Device
        prepare={async () => {
          throw new Error("Failed");
        }}
      />,
    ),
  );
  await act(async () => device.speakFrom(0));
  expect(device.error).toBeTruthy();
  expect(speak).not.toHaveBeenCalled();
});
