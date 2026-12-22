import { clamp, project, type Quat, spin, turn, type Vec } from "./geometry";
import { type Pose, SHEETS } from "./heap";

export type Air = {
  from: [number, number];
  to: [number, number];
  push: [number, number];
  wave: number | undefined;
};
export type Window = {
  view: Float32Array;
  across: number;
  tall: number;
  up: Vec;
  wall: number | undefined;
};

const REACH = 0.34;
const FASTEST = 24;
const FARTHEST = 7;

export const makeBreeze = () => {
  const away = new Float32Array(SHEETS * 3);
  const pace = new Float32Array(SHEETS * 3);
  const roll = new Float32Array(SHEETS * 3);
  const whirl = new Float32Array(SHEETS * 3);
  const loose = new Uint8Array(SHEETS);
  const at = (list: Float32Array, index: number) => list[index] ?? 0;

  const carry = (
    i: number,
    pose: Pose,
    grip: number,
    called: number,
    air: Air,
    glass: Window,
    time: number,
    step: number,
  ): Pose => {
    const o = i * 3;
    const where: Vec = [
      pose.at[0] + at(away, o),
      pose.at[1] + at(away, o + 1),
      pose.at[2] + at(away, o + 2),
    ];
    let ax = 0;
    let ay = 0;
    let az = 0;
    let screenX: number | undefined;
    const power = Math.hypot(air.push[0], air.push[1]);
    const free = Math.max(grip, clamp(at(away, o + 1) * 1.6));
    if (power > 0.02 && free > 0.01) {
      const [x, y, w] = project(glass.view, where);
      screenX = x;
      const ratio = glass.across / glass.tall;
      const pathX = (air.to[0] - air.from[0]) * ratio;
      const pathY = air.to[1] - air.from[1];
      const spotX = (x - air.from[0]) * ratio;
      const spotY = y - air.from[1];
      const along = clamp(
        (spotX * pathX + spotY * pathY) / (pathX * pathX + pathY * pathY || 1),
      );
      const offX = spotX - pathX * along;
      const offY = spotY - pathY * along;
      const apart = Math.hypot(offX, offY);
      const force = Math.exp(-(apart * apart) / (REACH * REACH)) * free;
      if (force > 0.015) {
        const scale = w * 1.35;
        let blowX = air.push[0] * glass.across * scale;
        let blowY = air.push[1] * glass.tall * scale;
        const strength = Math.hypot(blowX, blowY);
        const cap = Math.min(1, FASTEST / (strength || 1));
        blowX *= cap;
        blowY *= cap;
        const gale = strength * cap;
        const part = (gale * 0.42) / (apart + 0.12);
        blowX += offX * part;
        blowY += offY * part + gale * 0.62;
        const own = 0.55 + 0.9 * Math.abs(Math.sin(i * 7.13));
        const grab = force * 11 * own;
        ax += (blowX - at(pace, o)) * grab;
        ay +=
          (Math.max(blowY, gale * 0.12) * glass.up[1] - at(pace, o + 1)) * grab;
        az +=
          (blowY * glass.up[2] +
            gale * (0.45 + Math.sin(i * 3.7) * 0.35) -
            at(pace, o + 2)) *
          grab;
        const twist = force * gale * 7 * own;
        whirl[o] = at(whirl, o) + Math.sin(i * 1.3) * twist * step;
        whirl[o + 1] =
          at(whirl, o + 1) + Math.sin(i * 2.9) * twist * 0.6 * step;
        whirl[o + 2] = at(whirl, o + 2) + Math.cos(i * 1.9) * twist * step;
        loose[i] = 1;
      }
    }
    if (air.wave !== undefined && grip > 0.05) {
      const reach = pose.at[0] - air.wave;
      const gust =
        Math.exp(-(reach * reach) / 0.5) *
        grip *
        grip *
        Math.max(0, Math.sin(i * 3.3) - 0.1);
      if (gust > 0.02) {
        ax += gust * 9;
        ay += gust * 26;
        whirl[o] = at(whirl, o) + Math.sin(i * 1.3) * gust * 14 * step;
        whirl[o + 2] = at(whirl, o + 2) + Math.cos(i * 1.9) * gust * 14 * step;
        loose[i] = 1;
      }
    }
    const hover = called > 0 && grip >= 0.5;
    if (hover) loose[i] = 1;
    if (!loose[i]) return pose;

    const high = clamp(at(away, o + 1) / 0.7);
    const beat = (time / 1000) * (2.6 + Math.sin(i * 5.1) * 0.7) + i;
    const rising = clamp(at(pace, o + 1) * 0.8);
    const low = (1 - high) * (1 - rising);
    const home = 0.7 + low * 8;
    ax += -at(away, o) * home + Math.sin(beat) * 5.5 * high;
    az += -at(away, o + 2) * home + Math.cos(beat * 0.83) * 3.4 * high;
    ay += -at(away, o + 1) * 0.3 - 2.1 - Math.abs(Math.cos(beat)) * 1.6 * high;
    if (hover) {
      const rise = (0.5 + 0.75 * Math.abs(Math.sin(i * 7.13))) * grip * called;
      ay += (rise - at(away, o + 1)) * 60 + 2.1 - at(pace, o + 1) * 7;
    }
    if (glass.wall !== undefined && high > 0) {
      screenX ??= project(glass.view, where)[0];
      if (screenX < glass.wall) {
        const edge = Math.min(glass.wall, project(glass.view, pose.at)[0]);
        if (screenX < edge) ax += (edge - screenX) * 260;
      }
    }
    const drag = Math.exp(-(1.45 + low * 5) * step);
    const curb = Math.exp(-(1.3 + low * 7) * step);
    const righting = 2.6 + low * 34;
    pace[o] = (at(pace, o) + ax * step) * drag;
    pace[o + 1] = (at(pace, o + 1) + ay * step) * drag;
    pace[o + 2] = (at(pace, o + 2) + az * step) * drag;
    const lean = [Math.sin(beat + 0.8) * 0.75, 0, -Math.cos(beat) * 0.95];
    let energy = 0;
    for (let k = 0; k < 3; k++) {
      const want = (lean[k] ?? 0) * high;
      whirl[o + k] =
        (at(whirl, o + k) + (want - at(roll, o + k)) * righting * step) * curb;
      roll[o + k] = clamp(at(roll, o + k) + at(whirl, o + k) * step, -4, 4);
      away[o + k] = clamp(
        at(away, o + k) + at(pace, o + k) * step,
        -FARTHEST,
        FARTHEST,
      );
      energy +=
        Math.abs(at(whirl, o + k)) +
        Math.abs(at(pace, o + k)) +
        Math.abs(at(roll, o + k)) +
        Math.abs(at(away, o + k));
    }
    const floor = Math.min(0.5, Math.hypot(at(away, o), at(away, o + 2)) * 0.4);
    if (at(away, o + 1) < floor) {
      away[o + 1] = floor;
      pace[o + 1] = Math.max(0, at(pace, o + 1));
    }
    if (energy < 0.03) {
      loose[i] = 0;
      for (const list of [away, pace, roll, whirl]) list.fill(0, o, o + 3);
      return pose;
    }
    const angle = Math.hypot(at(roll, o), at(roll, o + 1), at(roll, o + 2));
    let facing: Quat = pose.facing;
    if (angle > 0.0005)
      facing = spin(
        turn(
          [
            at(roll, o) / angle,
            at(roll, o + 1) / angle,
            at(roll, o + 2) / angle,
          ],
          angle,
        ),
        facing,
      );
    const rush = Math.min(
      1,
      Math.hypot(at(pace, o), at(pace, o + 1), at(pace, o + 2)) * 0.13,
    );
    const ripple = Math.sin(beat * 4.3) * 0.2 * high;
    return {
      at: [
        pose.at[0] + at(away, o),
        pose.at[1] + at(away, o + 1),
        pose.at[2] + at(away, o + 2),
      ],
      facing,
      curl: [
        pose.curl[0] + rush * 0.7 * Math.sin(i * 4.1) + ripple,
        pose.curl[1] + rush * 0.55 * Math.cos(i * 2.9) + ripple * 0.7,
        pose.curl[2] + rush * 0.5 * Math.sin(i * 9.7),
      ],
    };
  };

  return { carry, isLoose: (i: number) => loose[i] === 1 };
};
