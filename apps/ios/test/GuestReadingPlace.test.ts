import { expect, it } from "@effect/vitest";
import {
  backGuestReadingPlace,
  type GuestReadingPlace,
  jumpGuestReadingPlace,
  openGuestReadingPlace,
  settleGuestReadingPlace,
  stayGuestReadingPlace,
} from "../src/reader/GuestReadingPlace";

it.each([
  {
    input: { paragraphCount: 10, savedPosition: 0 },
    target: -1,
    trail: [],
  },
  {
    input: { paragraphCount: 10, savedPosition: 0, startAt: 0 },
    target: 0,
    trail: [],
  },
  {
    input: { paragraphCount: 10, savedPosition: 3 },
    target: 3,
    trail: [],
  },
  {
    input: { paragraphCount: 10, savedPosition: 3, startAt: 8 },
    target: 8,
    trail: [3],
  },
  {
    input: { paragraphCount: 10, savedPosition: 3, startAt: 3 },
    target: 3,
    trail: [],
  },
  {
    input: { paragraphCount: 10, savedPosition: 3, startAt: 10 },
    target: 10,
    trail: [3],
  },
  {
    input: { paragraphCount: 10, savedPosition: 20 },
    target: -1,
    trail: [],
  },
  {
    input: { paragraphCount: 10, savedPosition: 3, startAt: 20 },
    target: 0,
    trail: [3],
  },
  {
    input: { paragraphCount: 10, savedPosition: 3, startAt: -1 },
    target: 0,
    trail: [3],
  },
  {
    input: { paragraphCount: 0, savedPosition: 0 },
    target: -1,
    trail: [],
  },
  {
    input: { paragraphCount: 0, savedPosition: 0, startAt: 0 },
    target: 0,
    trail: [],
  },
])(
  "opens $input at logical target $target with trail $trail",
  ({ input, target, trail }) => {
    expect(openGuestReadingPlace(input)).toEqual({ target, trail });
  },
);

it.each([
  { savedPosition: 20, startAt: 4 },
  { savedPosition: 20, startAt: 0 },
  { savedPosition: 0, startAt: 20 },
])(
  "omits stale or duplicate opening history for $savedPosition to $startAt",
  (input) => {
    const place = openGuestReadingPlace({ paragraphCount: 10, ...input });
    expect(place.trail).toEqual([]);
    expect(backGuestReadingPlace(place)).toBe(place);
  },
);

it("distinguishes header placement from paragraph zero but records their departure as zero", () => {
  const opened = openGuestReadingPlace({
    paragraphCount: 10,
    savedPosition: 0,
  });
  expect(jumpGuestReadingPlace(opened, 0)).toEqual({ target: 0, trail: [] });
  const jumped = jumpGuestReadingPlace(opened, 4);
  expect(jumped).toEqual({ target: 4, trail: [0] });
  expect(backGuestReadingPlace(jumped)).toEqual({ target: 0, trail: [] });
  expect(jumpGuestReadingPlace({ target: 0, trail: [] }, -1)).toEqual({
    target: -1,
    trail: [],
  });
});

it("keeps footer targets distinct from the final paragraph and allows an empty document footer", () => {
  const opened = openGuestReadingPlace({
    paragraphCount: 4,
    savedPosition: 3,
  });
  expect(jumpGuestReadingPlace(opened, 4)).toEqual({
    target: 4,
    trail: [3],
  });
  const fromFooter = openGuestReadingPlace({
    paragraphCount: 4,
    savedPosition: 4,
    startAt: 1,
  });
  expect(backGuestReadingPlace(fromFooter)).toEqual({ target: 4, trail: [] });
  const empty = openGuestReadingPlace({
    paragraphCount: 0,
    savedPosition: 0,
  });
  expect(jumpGuestReadingPlace(empty, 0)).toEqual({ target: 0, trail: [] });
});

it("deduplicates adjacent departures without removing earlier visits", () => {
  const place = { target: 3, trail: [1, 3] };
  expect(jumpGuestReadingPlace(place, 3)).toEqual(place);
  const jumped = jumpGuestReadingPlace(place, 1);
  expect(jumped).toEqual({ target: 1, trail: [1, 3] });
  expect(jumpGuestReadingPlace(jumped, 5)).toEqual({
    target: 5,
    trail: [1, 3, 1],
  });
});

it("retains only five departures and goes back without pushing a return trip", () => {
  let place = openGuestReadingPlace({ paragraphCount: 10, savedPosition: 0 });
  for (const target of [1, 2, 3, 4, 5, 6, 7]) {
    place = jumpGuestReadingPlace(place, target);
  }
  expect(place).toEqual({ target: 7, trail: [2, 3, 4, 5, 6] });
  for (const target of [6, 5, 4, 3, 2]) {
    place = backGuestReadingPlace(place);
    expect(place.target).toBe(target);
  }
  expect(place.trail).toEqual([]);
  expect(backGuestReadingPlace(place)).toBe(place);
});

it("settles without pushing history and removes every arrival at that place", () => {
  const place = { target: 7, trail: [2, 4, 2] };
  expect(settleGuestReadingPlace(place, 2)).toEqual({
    target: 2,
    trail: [4],
  });
  expect(settleGuestReadingPlace({ target: 3, trail: [0, 2] }, -1)).toEqual({
    target: -1,
    trail: [2],
  });
});

it("stays at the current target and leaves earlier state untouched", () => {
  const trail = Object.freeze([2, 4]);
  const place: GuestReadingPlace = Object.freeze({ target: 7, trail });
  expect(stayGuestReadingPlace(place)).toEqual({ target: 7, trail: [] });
  backGuestReadingPlace(place);
  jumpGuestReadingPlace(place, 8);
  settleGuestReadingPlace(place, 2);
  expect(place).toEqual({ target: 7, trail: [2, 4] });
});
