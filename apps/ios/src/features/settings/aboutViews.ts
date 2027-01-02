import type { Native } from "@effect/ui-native";
import { text } from "../../ui/pieces";
import { theme } from "../../ui/theme";
import { type } from "../../ui/type";
import type { Message } from "./settingsMessage";
import { infoCell, pressCell, section } from "./rows";

type H = Native.H<typeof Message.Type>;

const day = 86_400_000;

export function showerSentence(now: Date): string {
  const year = now.getFullYear();
  const month = now.getMonth() + 1;
  const date = now.getDate();
  if (month === 4 && (date === 21 || date === 22)) {
    return "The Lyrids peak tonight. Look toward Lyra after midnight.";
  }
  if (month === 4 && date >= 16 && date <= 25) {
    return "The Lyrids are active this week. Look toward Lyra after midnight.";
  }
  const today = Date.UTC(year, month - 1, date);
  const peak = Date.UTC(year, 3, 22);
  const days = Math.round(
    ((today > peak ? Date.UTC(year + 1, 3, 22) : peak) - today) / day,
  );
  return `${days} ${days === 1 ? "day" : "days"} until the next April peak.`;
}

const paragraph = (h: H, words: string, color = theme.ink) =>
  h.view
    .style({ paddingVertical: 14 })
    .children(text(h, words, type.body, color));

export function aboutLyrid(h: H, sentence: string) {
  return [
    section(h, { id: "lyrid", header: "What is a Lyrid?" }, [
      paragraph(
        h,
        "Every April, Earth crosses the dust trail left by comet C/1861 G1 Thatcher. Around 21 and 22 April, meteors seem to radiate from the constellation Lyra. Observers have recorded the Lyrids since 687 BC, making them one of the oldest known meteor showers.",
      ),
      paragraph(
        h,
        "Lyrid is a quiet reading desk by Planetary Escape. Open it with five minutes or an hour, read without a feed, and keep your notes beside the text.",
      ),
      paragraph(h, sentence, theme.muted),
    ]),
    section(h, { id: "source" }, [
      pressCell(h, {
        id: "github",
        title: "Source code on GitHub",
        onPress: {
          _tag: "OpenAddress",
          url: "https://github.com/planetaryescape/lyrid",
        },
      }),
      infoCell(h, "Version", "0.1.0"),
    ]),
  ];
}

const mit = `Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;

const packages = [
  "React and React Native\nMIT · Copyright (c) Meta Platforms, Inc. and affiliates.",
  "Effect and @effect/ui-native\nMIT · Copyright (c) 2023 Effectful Technologies Inc",
  "core-js\nMIT · Copyright (c) 2013–2025 Denis Pushkarev, 2025–2026 CoreJS Company",
  "@babel/runtime\nMIT · Copyright (c) 2014-present Sebastian McKenzie and other contributors",
  "Convex\nApache License 2.0 · https://www.apache.org/licenses/LICENSE-2.0",
];

export function licences(h: H) {
  return [
    section(
      h,
      { id: "packages" },
      packages.map((words) => paragraph(h, words)),
    ),
    section(h, { id: "mit", header: "The MIT License" }, [
      paragraph(h, mit, theme.muted),
    ]),
  ];
}
