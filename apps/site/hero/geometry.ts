export type Vec = [number, number, number];
export type Quat = [number, number, number, number];

export const clamp = (value: number, low = 0, high = 1) =>
  Math.min(high, Math.max(low, value));

export const mix = (from: number, to: number, share: number) =>
  from + (to - from) * share;

export const sub = (a: Vec, b: Vec): Vec => [
  a[0] - b[0],
  a[1] - b[1],
  a[2] - b[2],
];

export const cross = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

export const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export const unit = (a: Vec): Vec => {
  const length = Math.hypot(...a) || 1;
  return [a[0] / length, a[1] / length, a[2] / length];
};

export const turn = (axis: Vec, angle: number): Quat => {
  const s = Math.sin(angle / 2);
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angle / 2)];
};

export const spin = (a: Quat, b: Quat): Quat => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];

export const blend = (a: Quat, b: Quat, share: number): Quat => {
  const side = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3] < 0;
  const sign = side ? -1 : 1;
  const x = mix(a[0], b[0] * sign, share);
  const y = mix(a[1], b[1] * sign, share);
  const z = mix(a[2], b[2] * sign, share);
  const w = mix(a[3], b[3] * sign, share);
  const length = Math.hypot(x, y, z, w) || 1;
  return [x / length, y / length, z / length, w / length];
};

export const multiply = (a: Float32Array, b: Float32Array) => {
  const out = new Float32Array(16);
  for (let column = 0; column < 4; column++)
    for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let k = 0; k < 4; k++)
        sum += (a[k * 4 + row] ?? 0) * (b[column * 4 + k] ?? 0);
      out[column * 4 + row] = sum;
    }
  return out;
};

export const lookAt = (eye: Vec, target: Vec) => {
  const back = unit(sub(eye, target));
  const right = unit(cross([0, 1, 0], back));
  const up = cross(back, right);
  return new Float32Array([
    right[0],
    up[0],
    back[0],
    0,
    right[1],
    up[1],
    back[1],
    0,
    right[2],
    up[2],
    back[2],
    0,
    -dot(right, eye),
    -dot(up, eye),
    -dot(back, eye),
    1,
  ]);
};

export const lens = (
  height: number,
  aspect: number,
  near: number,
  far: number,
  shiftX: number,
  shiftY: number,
) =>
  new Float32Array([
    1 / (height * aspect),
    0,
    0,
    0,
    0,
    1 / height,
    0,
    0,
    -shiftX,
    -shiftY,
    -(far + near) / (far - near),
    -1,
    0,
    0,
    (-2 * far * near) / (far - near),
    0,
  ]);

export const box = (size: number, near: number, far: number) =>
  new Float32Array([
    1 / size,
    0,
    0,
    0,
    0,
    1 / size,
    0,
    0,
    0,
    0,
    -2 / (far - near),
    0,
    0,
    0,
    -(far + near) / (far - near),
    1,
  ]);

export const project = (
  matrix: Float32Array,
  point: Vec,
): [number, number, number] => {
  const at = (row: number) =>
    (matrix[row] ?? 0) * point[0] +
    (matrix[row + 4] ?? 0) * point[1] +
    (matrix[row + 8] ?? 0) * point[2] +
    (matrix[row + 12] ?? 0);
  const w = at(3) || 1;
  return [at(0) / w, at(1) / w, w];
};
