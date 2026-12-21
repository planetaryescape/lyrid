import { describe, expect, it } from "vitest";
import { lyridShowerStatus } from "./lyrid-shower";

describe("lyridShowerStatus", () => {
  it("marks 21 and 22 April as the Lyrid peak", () => {
    const april21 = lyridShowerStatus(new Date(2026, 3, 21, 22, 0));
    expect(april21.active).toBe(true);
    expect(april21.peak).toBe(true);
    expect(april21.badge).toBe("Lyrid peak");
    expect(april21.daysUntilPeak).toBe(0);

    const april22 = lyridShowerStatus(new Date(2026, 3, 22, 9, 0));
    expect(april22.peak).toBe(true);
  });

  it("marks 16 to 25 April outside peak as active", () => {
    const april18 = lyridShowerStatus(new Date(2026, 3, 18, 12, 0));
    expect(april18.active).toBe(true);
    expect(april18.peak).toBe(false);
    expect(april18.badge).toBe("Lyrids active");
    expect(april18.daysUntilPeak).toBe(3);

    const april24 = lyridShowerStatus(new Date(2026, 3, 24, 12, 0));
    expect(april24.active).toBe(true);
    expect(april24.peak).toBe(false);
    expect(april24.daysUntilPeak).toBe(0);
  });

  it("counts days to the next 22 April across year boundaries", () => {
    const dec21 = lyridShowerStatus(new Date(2026, 11, 21, 12, 0));
    expect(dec21.active).toBe(false);
    expect(dec21.badge).toBeNull();
    expect(dec21.daysUntilPeak).toBe(122);
    expect(dec21.sentence).toBe("122 days until the next April peak.");

    const apr15 = lyridShowerStatus(new Date(2027, 3, 15, 12, 0));
    expect(apr15.daysUntilPeak).toBe(7);
  });
});
