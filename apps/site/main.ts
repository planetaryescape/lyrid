import { setTheScene } from "./hero/scene";

type Piece = { title: string; token: string; minutes: number };

const pile: Record<string, Piece[]> = {
  "5": [
    {
      title: "The Ordinary Work of Love",
      token: "xJWUA83fHeDXhgBeFnrVcy1KM_5DXup7xaLOLquPoaE",
      minutes: 3,
    },
    {
      title: "Ubudlelwano: Nourishing Connections and Community",
      token: "3apvAo_-dJc590WyQ-XwA6dVQSg6PH_C0rL9Qbdae18",
      minutes: 4,
    },
    {
      title: "Reflecting on Self-Awareness and Success",
      token: "BwTZ1A_EyWJflfjDRW9V-v4qzZZ2FzlHVXcClu_kUxM",
      minutes: 4,
    },
  ],
  "10": [
    {
      title: "Creating more improves your taste",
      token: "SjiMcxPj7hqyBWuXeEjJQ3BgMTYn3A2UIm4pclKXFIU",
      minutes: 9,
    },
    {
      title: "Optimise for vibes",
      token: "RuSZ_aZVOfTk6lThnK81ClX1Z8vaBcp6OH4BSVnmrAI",
      minutes: 9,
    },
    {
      title: "Writing Is Thinking",
      token: "ennApFRiYWKamYI6OCjL0iLI6wN6YqNy6GmiREsOtH8",
      minutes: 7,
    },
  ],
  "20": [
    {
      title: "Nobody wants to be the villager",
      token: "dGJU4ZhKtwNKLm8Bhlav68QycFH72OviYsKs_Bx8FRI",
      minutes: 11,
    },
    {
      title: "37 things I’ve learned in 37 years",
      token: "fsDYIk_Y97EvJE1vSMa2cBefgMlowvY43w0KRAf1IAg",
      minutes: 12,
    },
    {
      title:
        "She’s been nothing but needy. And that’s taught me a lot about love",
      token: "nNdGqJ84KqDXjf6fdxr6HZTiIxxY12YJlcXX1IPXifQ",
      minutes: 14,
    },
  ],
  "30": [
    {
      title: "Traveling Makes Kings (and Exiles)",
      token: "05jQ-g1JV3EMb511YdpQDDMJPVlntcqu17ZfzXKQoEo",
      minutes: 23,
    },
  ],
};

const find = <T extends Element>(
  selector: string,
  root: ParentNode = document,
) => {
  const element = root.querySelector<T>(selector);
  if (!element) throw new Error(`Missing ${selector}`);
  return element;
};

const scene = find<HTMLElement>("#scene");
const picks = find<HTMLElement>(".picks");
const another = find<HTMLButtonElement>("#another");
const again = find<HTMLButtonElement>("#again");
const said = find<HTMLElement>("#said");
const still = matchMedia("(prefers-reduced-motion: reduce)");
const place = new Map<string, number>();
const chosen = () =>
  document.querySelector<HTMLInputElement>('input[name="time"]:checked')?.value;
const panel = (time: string) =>
  find<HTMLElement>(`.pick[data-time="${time}"]`, picks);

const times = [
  ...document.querySelectorAll<HTMLInputElement>('input[name="time"]'),
];
const labels = times.map((time) => time.closest("label") ?? time);
const stacks = [...document.querySelectorAll<HTMLElement>(".stacks > div")];
const which = (time: string) => times.findIndex(({ value }) => value === time);

let keepFocus = false;

const flatten = () => {
  scene.classList.remove("live");
  scene.classList.add("flat");
  if (scene.querySelector(".poster")) return;
  const poster = new Image();
  poster.className = "poster";
  poster.alt = "";
  poster.src = "./pile.webp";
  scene.append(poster);
};

const start = () => {
  try {
    const desk = setTheScene(
      scene,
      find<HTMLCanvasElement>("canvas", scene),
      () => still.matches,
      () => {
        const { left, width } = scene.getBoundingClientRect();
        return labels.map((label) => {
          const box = label.getBoundingClientRect();
          return ((box.left + box.width / 2 - left) / width) * 2 - 1;
        });
      },
      (sheet) => {
        picks.classList.toggle("here", Boolean(sheet));
        if (!sheet) return;
        if (keepFocus && document.activeElement === document.body)
          another.focus({ preventScroll: true });
        keepFocus = false;
        picks.style.left = `${sheet.left}px`;
        picks.style.top = `${sheet.top}px`;
        picks.style.width = `${sheet.width}px`;
        picks.style.height = `${sheet.height}px`;
      },
      (frames) => {
        frames.forEach(({ left, top, width, height }, i) => {
          stacks[i]?.style.setProperty("inset", `${top}px auto auto ${left}px`);
          stacks[i]?.style.setProperty("width", `${width}px`);
          stacks[i]?.style.setProperty("height", `${height}px`);
        });
      },
    );
    if (!desk) {
      flatten();
      return;
    }
    scene.classList.add("live");
    scene.addEventListener("lost", () => {
      picks.removeAttribute("style");
      flatten();
    });
    again.hidden = false;
    find(".before").textContent =
      "Pick one. All 1,000 sheets will sort themselves.";
    const time = chosen();
    if (time) desk.handOver(which(time));
    return desk;
  } catch (error) {
    console.error(error);
    flatten();
  }
};

let desk: ReturnType<typeof start>;
let touched = false;
const wait = (time: number) =>
  new Promise((resolve) => setTimeout(resolve, time));
const hint = async () => {
  await wait(2600);
  for (const [i, label] of labels.entries()) {
    if (touched || chosen() || still.matches) return;
    label.classList.add("call");
    desk?.beckon(i);
    await wait(420);
    label.classList.remove("call");
  }
  if (!touched) desk?.beckon(undefined);
};
const beckon = (i: number | undefined) => {
  touched = true;
  desk?.beckon(i);
};
[labels, stacks].forEach((group) => {
  group.forEach((element, i) => {
    element.addEventListener("pointerenter", (event) => {
      if (event instanceof PointerEvent && event.pointerType === "mouse")
        beckon(i);
    });
    element.addEventListener("pointerleave", () => beckon(undefined));
  });
});
times.forEach((time, i) => {
  time.addEventListener("focus", () => {
    if (time.matches(":focus-visible") && !chosen()) beckon(i);
  });
  time.addEventListener("blur", () => beckon(undefined));
});
stacks.forEach((stack, i) => {
  stack.addEventListener("click", () => times[i]?.click());
});
document.fonts
  .load("500 40px Newsreader")
  .catch(() => [])
  .then(() => {
    desk = start();
    if (desk) hint();
  });

const arrive = () => {
  const time = chosen();
  if (!time) return;
  another.hidden = (pile[time]?.length ?? 0) < 2;
  const pick = pile[time]?.[place.get(time) ?? 0];
  if (pick) said.textContent = `${pick.title}, ${pick.minutes} min`;
  desk?.handOver(which(time));
};

another.addEventListener("click", () => {
  keepFocus = document.activeElement === another;
  const time = chosen();
  if (!time) return;
  const waiting = pile[time] ?? [];
  const next = ((place.get(time) ?? 0) + 1) % waiting.length;
  const pick = waiting[next];
  if (!pick) return;
  place.set(time, next);
  find("h2", panel(time)).textContent = pick.title;
  find(".meta span", panel(time)).textContent = `${pick.minutes} min`;
  find<HTMLAnchorElement>("a", panel(time)).href =
    `https://reader.bhekani.com/shared/${pick.token}`;
  arrive();
});
again.addEventListener("click", () => {
  const time = find<HTMLInputElement>('input[name="time"]:checked');
  time.checked = false;
  said.textContent = "The pile is back.";
  desk?.messUp();
  find<HTMLInputElement>("#t5").focus({ preventScroll: true });
});
find(".chooser").addEventListener("change", arrive);
const early = chosen();
if (early) another.hidden = (pile[early]?.length ?? 0) < 2;

const rail = find<HTMLElement>("#rail");
const blocks = [
  ...document.querySelectorAll<HTMLElement>(
    "main h1, main h2, main .lead, main .print, main .depth p, main .map li, main .card p, main dd, main .answers p, main .doors p",
  ),
].filter((block) => !block.closest(".pick"));
const marks = blocks.map((block) => {
  const mark = document.createElement("i");
  const length = block.textContent?.length ?? 0;
  mark.style.width = `${Math.round(6 + Math.min(length / 280, 1) * 20)}px`;
  const note = block.parentElement?.querySelector(".note.push, .note.support");
  if (note && block.classList.contains("print"))
    mark.className = note.classList.contains("push") ? "push" : "support";
  rail.append(mark);
  return mark;
});
const onScreen = new IntersectionObserver((entries) => {
  for (const entry of entries)
    marks[blocks.findIndex((block) => block === entry.target)]?.toggleAttribute(
      "data-here",
      entry.isIntersecting,
    );
});
for (const block of blocks) onScreen.observe(block);

const spreads = [...document.querySelectorAll<HTMLElement>(".spread")];
const settle = () => {
  for (const spread of spreads) {
    const line = spread.querySelector(".line")?.getClientRects()[0];
    const note = spread.querySelector<HTMLElement>(".note");
    if (!line || !note) continue;
    const middle =
      line.top + line.height / 2 - spread.getBoundingClientRect().top;
    note.style.setProperty(
      "--drop",
      `${Math.max(0, Math.round(middle - 17))}px`,
    );
  }
};
new ResizeObserver(settle).observe(document.body);
document.fonts.ready.then(settle);
