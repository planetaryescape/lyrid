export interface GuestReadingPlace {
  readonly target: number;
  readonly trail: ReadonlyArray<number>;
}

export function openGuestReadingPlace({
  paragraphCount,
  savedPosition,
  startAt,
}: {
  readonly paragraphCount: number;
  readonly savedPosition: number;
  readonly startAt?: number;
}): GuestReadingPlace {
  const start = startAt ?? savedPosition;
  const position = start >= 0 && start <= paragraphCount ? start : 0;
  return {
    target: startAt === undefined && position === 0 ? -1 : position,
    trail:
      savedPosition <= paragraphCount && position !== savedPosition
        ? [savedPosition]
        : [],
  };
}

export function jumpGuestReadingPlace(
  place: GuestReadingPlace,
  target: number,
): GuestReadingPlace {
  const departure = Math.max(0, place.target);
  const trail =
    departure !== Math.max(0, target) && place.trail.at(-1) !== departure
      ? [...place.trail, departure].slice(-5)
      : place.trail;
  return { target, trail };
}

export function settleGuestReadingPlace(
  place: GuestReadingPlace,
  target: number,
): GuestReadingPlace {
  return {
    target,
    trail: place.trail.filter((position) => position !== Math.max(0, target)),
  };
}

export function backGuestReadingPlace(
  place: GuestReadingPlace,
): GuestReadingPlace {
  const target = place.trail.at(-1);
  if (target === undefined) return place;
  return { target, trail: place.trail.slice(0, -1) };
}

export function stayGuestReadingPlace(
  place: GuestReadingPlace,
): GuestReadingPlace {
  return { ...place, trail: [] };
}
