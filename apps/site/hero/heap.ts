import {
  clamp,
  cross,
  type Quat,
  spin,
  turn,
  unit,
  type Vec,
} from "./geometry";

export const SHEETS = 1000;
export const LONG = Math.SQRT2;

export type Pose = { at: Vec; facing: Quat; curl: Vec };
export type Heap = { poses: Pose[]; depth: Float32Array };

export const dice = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const CELL = 0.14;
const ACROSS = 170;
const DEEP = 110;
const LEFT = -11;
const BACK = -9;

export const pileUp = (
  spread: { x: number; z: number; wide: number; deep: number },
  allowed: (point: Vec) => boolean,
): Heap => {
  const roll = dice(20);
  const bell = () =>
    Math.sqrt(-2 * Math.log(1 - roll())) * Math.cos(2 * Math.PI * roll());
  const field = new Float32Array(ACROSS * DEEP);
  const index = (x: number, z: number) =>
    clamp(Math.round((z - BACK) / CELL), 0, DEEP - 1) * ACROSS +
    clamp(Math.round((x - LEFT) / CELL), 0, ACROSS - 1);
  const poses: Pose[] = [];
  for (let i = 0; i < SHEETS; i++) {
    let x = 0;
    let z = 0;
    let tries = 0;
    do {
      const loose = roll() < 0.24 ? 1.9 : 1;
      x = spread.x + bell() * spread.wide * loose;
      z = spread.z + bell() * spread.deep * (loose > 1 ? 1.5 : 1);
      tries++;
    } while (tries < 60 && !allowed([x, 0, z]));
    const heading = roll() * Math.PI * 2;
    const cos = Math.cos(heading);
    const sin = Math.sin(heading);
    const spots: [number, number, number, number, number][] = [];
    for (let a = -3; a <= 3; a++)
      for (let b = -4; b <= 4; b++) {
        const u = a / 6;
        const v = (b / 8) * LONG;
        const px = x + u * cos + v * sin;
        const pz = z - u * sin + v * cos;
        const cell = index(px, pz);
        spots.push([u, v, field[cell] ?? 0, cell, 0]);
      }
    let mean = 0;
    let slopeU = 0;
    let slopeV = 0;
    let squareU = 0;
    let squareV = 0;
    for (const [u, v, h] of spots) {
      mean += h / spots.length;
      slopeU += u * h;
      slopeV += v * h;
      squareU += u * u;
      squareV += v * v;
    }
    slopeU = clamp(slopeU / squareU, -0.75, 0.75);
    slopeV = clamp(slopeV / squareV, -0.75, 0.75);
    let clear = 0;
    for (const [u, v, h] of spots)
      clear = Math.max(clear, h - (mean + slopeU * u + slopeV * v));
    const base = mean + clear * 0.5 + 0.012;
    for (const [u, v, h, cell] of spots)
      field[cell] = Math.max(h, base + slopeU * u + slopeV * v + 0.026);
    const right = unit([cos, slopeU, -sin]);
    const down = unit([sin, slopeV, cos]);
    const normal = unit(cross(down, right));
    const lean = unit(cross([0, 1, 0], normal));
    const tilt = Math.acos(clamp(normal[1], -1, 1));
    const flipped = roll() < 0.05;
    let facing = spin(turn(lean, tilt), turn([0, 1, 0], heading));
    if (flipped) facing = spin(facing, turn([0, 0, 1], Math.PI));
    const bend = flipped ? -1 : 1;
    poses.push({
      at: [x, base, z],
      facing,
      curl: [
        bend * (roll() * 0.34 - 0.06),
        bend * (roll() * 0.2 - 0.05),
        (roll() - 0.5) * 0.24,
      ],
    });
  }
  const depth = new Float32Array(SHEETS);
  poses.forEach((pose, i) => {
    depth[i] = (field[index(pose.at[0], pose.at[2])] ?? 0) - pose.at[1];
  });
  return { poses, depth };
};

export const straighten = (corner: Vec, count: number): Pose[] => {
  const roll = dice(7 + count);
  const askew = (roll() - 0.5) * 0.12;
  return Array.from({ length: count }, (_, place) => {
    const stray = roll() < 0.05 ? 3 : 1;
    return {
      at: [
        corner[0] + (roll() - 0.5) * 0.035 * stray,
        (place + 1) * 0.0031,
        corner[2] + (roll() - 0.5) * 0.035 * stray,
      ],
      facing: turn([0, 1, 0], askew + (roll() - 0.5) * 0.05 * stray),
      curl: [0, 0, 0],
    };
  });
};

const SHARES = [190, 340, 290, 180];

export const deal = () => {
  const roll = dice(23);
  const piles = SHARES.flatMap((share, pile) =>
    Array.from({ length: share }, () => pile),
  );
  for (let i = piles.length - 1; i > 0; i--) {
    const j = Math.floor(roll() * (i + 1));
    [piles[i], piles[j]] = [piles[j] ?? 0, piles[i] ?? 0];
  }
  return piles;
};
