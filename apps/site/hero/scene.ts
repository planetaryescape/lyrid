import { type Air, makeBreeze, type Window } from "./breeze";
import {
  blend,
  box,
  clamp,
  lens,
  lookAt,
  mix,
  multiply,
  project,
  spin,
  sub,
  turn,
  unit,
  type Vec,
} from "./geometry";
import {
  deal,
  type Heap,
  LONG,
  type Pose,
  pileUp,
  SHEETS,
  straighten,
} from "./heap";
import { BLANK, typeset } from "./print";
import {
  castFragment,
  castVertex,
  floorFragment,
  floorVertex,
  sheetFragment,
  sheetVertex,
} from "./shaders";

const STRIDE = 12;
const FOV = Math.tan((15 * Math.PI) / 180);
const LAMP = unit([-0.72, 0.95, 0.78]);
const PAPER: Vec = [250 / 255, 248 / 255, 245 / 255];

type Trip = {
  from: Pose;
  start: number;
  length: number;
  arc: number;
  tumble: number;
};
type Stand = { eye: Vec; look: Vec; shift: [number, number] };
export type Frame = {
  left: number;
  top: number;
  width: number;
  height: number;
};

const poseAt = (poses: Pose[], index: number) => {
  const pose = poses[index];
  if (!pose) throw new Error(`No sheet ${index}`);
  return pose;
};

const smooth = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);

export const setTheScene = (
  stage: HTMLElement,
  canvas: HTMLCanvasElement,
  still: () => boolean,
  columns: () => number[],
  onSheet: (frame: Frame | undefined) => void,
  onStacks: (frames: Frame[]) => void,
) => {
  const gl = canvas.getContext("webgl2", {
    antialias: true,
    alpha: true,
    premultipliedAlpha: true,
  });
  if (!gl) return;

  const link = (vertex: string, fragment: string) => {
    const program = gl.createProgram();
    for (const [kind, source] of [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
      const shader = gl.createShader(kind);
      if (!shader) throw new Error("Could not make a shader");
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
        throw new Error(gl.getShaderInfoLog(shader) ?? "Shader failed");
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
      throw new Error(gl.getProgramInfoLog(program) ?? "Program failed");
    const spots = new Map<string, WebGLUniformLocation | null>();
    return {
      program,
      at: (name: string) => {
        if (!spots.has(name))
          spots.set(name, gl.getUniformLocation(program, name));
        return spots.get(name) ?? null;
      },
    };
  };
  const sheets = link(sheetVertex, sheetFragment);
  const floor = link(floorVertex, floorFragment);
  const caster = link(castVertex, castFragment);

  const COLUMNS = 6;
  const ROWS = 8;
  const corners: number[] = [];
  for (let row = 0; row <= ROWS; row++)
    for (let column = 0; column <= COLUMNS; column++)
      corners.push(column / COLUMNS - 0.5, (row / ROWS - 0.5) * LONG);
  const order: number[] = [];
  for (let row = 0; row < ROWS; row++)
    for (let column = 0; column < COLUMNS; column++) {
      const a = row * (COLUMNS + 1) + column;
      const b = a + COLUMNS + 1;
      order.push(a, b, a + 1, a + 1, b, b + 1);
    }

  const paperMesh = gl.createVertexArray();
  gl.bindVertexArray(paperMesh);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(corners), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(
    gl.ELEMENT_ARRAY_BUFFER,
    new Uint16Array(order),
    gl.STATIC_DRAW,
  );
  const live = gl.createBuffer();
  const data = new Float32Array(SHEETS * STRIDE);
  gl.bindBuffer(gl.ARRAY_BUFFER, live);
  gl.bufferData(gl.ARRAY_BUFFER, data.byteLength, gl.DYNAMIC_DRAW);
  for (let slot = 0; slot < 3; slot++) {
    gl.enableVertexAttribArray(slot + 1);
    gl.vertexAttribPointer(slot + 1, 4, gl.FLOAT, false, STRIDE * 4, slot * 16);
    gl.vertexAttribDivisor(slot + 1, 1);
  }
  const floorMesh = gl.createVertexArray();
  gl.bindVertexArray(floorMesh);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, -1, 1, 1, -1, 1, 1]),
    gl.STATIC_DRAW,
  );
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  const small = matchMedia("(max-width: 700px)").matches;
  const ink = gl.createTexture();
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, ink);
  const setType = () => {
    gl.activeTexture(gl.TEXTURE1);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.R8,
      gl.RED,
      gl.UNSIGNED_BYTE,
      typeset(small ? 2048 : 4096),
    );
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(
      gl.TEXTURE_2D,
      gl.TEXTURE_MIN_FILTER,
      gl.LINEAR_MIPMAP_LINEAR,
    );
    const sharp = gl.getExtension("EXT_texture_filter_anisotropic");
    if (sharp)
      gl.texParameterf(gl.TEXTURE_2D, sharp.TEXTURE_MAX_ANISOTROPY_EXT, 8);
  };

  const SHADE = small ? 1536 : 2048;
  const dark = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, dark);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, SHADE, SHADE);
  for (const [name, value] of [
    [gl.TEXTURE_MIN_FILTER, gl.LINEAR],
    [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
    [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
    [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
    [gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE],
    [gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL],
  ] as const)
    gl.texParameteri(gl.TEXTURE_2D, name, value);
  const darkRoom = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, darkRoom);
  gl.framebufferTexture2D(
    gl.FRAMEBUFFER,
    gl.DEPTH_ATTACHMENT,
    gl.TEXTURE_2D,
    dark,
    0,
  );
  gl.drawBuffers([gl.NONE]);

  let wide = true;
  let eye: Vec = [0, 5, 11];
  let look: Vec = [0, 1, 0];
  let shift: [number, number] = [0, 0];
  let view = new Float32Array(16);
  let heap: Heap = { poses: [], depth: new Float32Array(SHEETS) };
  let stacks: Pose[][] = [];
  let desk: [Stand, Stand] = [
    { eye, look, shift },
    { eye, look, shift },
  ];
  let swing = 0;
  let raised = false;
  let raiseAt = 0;
  let called: number | undefined;
  let turnTaken = 0;
  let bounds = { width: 1, height: 1 };
  let tidy = false;
  let held = SHEETS - 1;
  let first = true;
  const trips: (Trip | undefined)[] = new Array(SHEETS).fill(undefined);
  const now: Pose[] = [];
  const breeze = makeBreeze();
  const rank = new Int32Array(SHEETS);
  const group = deal();
  const slot = new Int32Array(SHEETS);
  const lean = { x: 0, y: 0, wantX: 0, wantY: 0 };
  const wind = { x: 0, y: 0, lastX: 0, lastY: 0, pushX: 0, pushY: 0, gust: 0 };
  const light = multiply(
    box(9.5, 1, 40),
    lookAt([LAMP[0] * 20 + 1, LAMP[1] * 20, LAMP[2] * 20], [1, 0, 0]),
  );

  const stand = (tidied: number) => {
    const [before, after] = desk;
    const t = smooth(tidied);
    const between = (a: Vec, b: Vec): Vec => [
      mix(a[0], b[0], t),
      mix(a[1], b[1], t),
      mix(a[2], b[2], t),
    ];
    eye = between(before.eye, after.eye);
    look = between(before.look, after.look);
    shift = [
      mix(before.shift[0], after.shift[0], t),
      mix(before.shift[1], after.shift[1], t),
    ];
  };

  const camera = () => {
    const move: Vec = [lean.x * 0.35, lean.y * 0.16, 0];
    const from: Vec = [eye[0] + move[0], eye[1] + move[1], eye[2]];
    const to: Vec = [look[0] + move[0], look[1] + move[1], look[2]];
    view = multiply(
      lens(FOV, bounds.width / bounds.height, 0.5, 60, shift[0], shift[1]),
      lookAt(from, to),
    );
    return from;
  };

  const holdUp = (): Pose => {
    const from = camera();
    const back = unit(sub(eye, look));
    const pitch = Math.asin(back[1]);
    const up: Vec = [0, Math.cos(pitch), -Math.sin(pitch)];
    const share = wide ? 0.49 : 0.68;
    const aspect = bounds.width / bounds.height;
    const byHeight = LONG / (share * 2 * FOV);
    const byWidth = 1 / ((wide ? 0.34 : 0.84) * 2 * FOV * aspect);
    const away = Math.max(byHeight, byWidth);
    const spotX = wide ? 0.5 : 0;
    const x = (spotX - shift[0]) * FOV * aspect * away;
    const y = ((wide ? 0.4 : -0.29) - shift[1]) * FOV * away;
    return {
      at: [
        from[0] + x - back[0] * away,
        from[1] + up[1] * y - back[1] * away,
        from[2] + up[2] * y - back[2] * away,
      ],
      facing: spin(
        turn([1, 0, 0], Math.PI / 2 - pitch),
        turn([0, 1, 0], 0.026),
      ),
      curl: [0, 0, 0],
    };
  };

  const goal = (i: number): Pose => {
    if (!tidy) return poseAt(heap.poses, i);
    if (i === held && raised) return holdUp();
    return poseAt(stacks[group[i] ?? 0] ?? [], slot[i] ?? 0);
  };

  const onDesk = (ndcX: number, ndcY: number): Vec => {
    const aspect = bounds.width / bounds.height;
    const back = unit(sub(eye, look));
    const pitch = Math.asin(back[1]);
    const x = (ndcX - shift[0]) * FOV * aspect;
    const y = (ndcY - shift[1]) * FOV;
    const ray: Vec = [
      x,
      y * Math.cos(pitch) - back[1],
      -y * Math.sin(pitch) - back[2],
    ];
    const reach = Math.min(40, -eye[1] / Math.min(ray[1], -0.05));
    return [eye[0] + ray[0] * reach, 0, eye[2] + ray[2] * reach];
  };

  const frameOf = (stack: Pose[]): Frame => {
    const { at } = poseAt(stack, 0);
    const top = poseAt(stack, stack.length - 1).at[1];
    const [left] = project(view, [at[0] - 0.56, 0, at[2] + 0.75]);
    const [right, low] = project(view, [at[0] + 0.56, 0, at[2] + 0.75]);
    const [, high] = project(view, [at[0], top, at[2] - 0.75]);
    return {
      left: ((left + 1) / 2) * bounds.width,
      top: ((1 - high) / 2) * bounds.height,
      width: ((right - left) / 2) * bounds.width,
      height: ((high - low) / 2) * bounds.height,
    };
  };

  const arrange = () => {
    const aspect = bounds.width / bounds.height;
    wide = matchMedia("(min-width: 1081px)").matches;
    const spread: Stand = wide
      ? { eye: [0, 5.6, 16.5], look: [0, 1.7, 0], shift: [0.34, 0.02] }
      : { eye: [0, 7.8, 22.5], look: [0, 2.1, 0], shift: [0, -0.2] };
    desk = [
      spread,
      wide ? spread : { eye: [0, 11, 9.5], look: [0, 0, 0], shift: [0, 0] },
    ];
    stand(0);
    camera();
    heap = pileUp(
      wide
        ? { x: 1.5, z: -0.8, wide: 2.5, deep: 1.7 }
        : { x: 0, z: -0.4, wide: 2.15, deep: 2.1 },
      (point) => {
        const [x, y] = project(view, point);
        const [, near] = project(view, [point[0], 0, point[2] + 0.95]);
        if (near < -0.93) return false;
        return !wide || x > (y > -0.75 ? 0.12 : 0);
      },
    );
    const byHeight = heap.poses
      .map((pose, i) => [pose.at[1], i] as const)
      .sort((a, b) => b[0] - a[0]);
    byHeight.forEach(([, i], place) => {
      rank[i] = place;
    });
    const filled = [0, 0, 0, 0];
    for (const [, i] of byHeight) {
      const pile = group[i] ?? 0;
      slot[i] = filled[pile] ?? 0;
      filled[pile] = (filled[pile] ?? 0) + 1;
    }
    stand(1);
    camera();
    const places = wide ? [0.15, 0.387, 0.623, 0.86] : columns();
    stacks = filled.map((count, pile) =>
      straighten(onDesk(places[pile] ?? 0, wide ? -0.5 : 0.55), count),
    );
    onStacks(stacks.map(frameOf));
    stand(swing);
    camera();
  };

  const resting = () => {
    raised = tidy;
    swing = tidy ? 1 : 0;
    stand(swing);
    camera();
    for (let i = 0; i < SHEETS; i++) {
      trips[i] = undefined;
      now[i] = goal(i);
    }
  };

  const send = (time: number) => {
    for (let i = 0; i < SHEETS; i++) {
      const place = (rank[i] ?? 0) / SHEETS;
      const chosen = tidy && i === held;
      trips[i] = {
        from: poseAt(now, i),
        start:
          time +
          (chosen
            ? 480
            : tidy
              ? place * 1000 + Math.sin(i * 12.9) * 70 + 70
              : (1 - place) * 700 + Math.abs(Math.sin(i * 7.3)) * 160),
        length: chosen ? 900 : 760 + Math.abs(Math.sin(i * 3.1)) * 320,
        arc: 1.1 + Math.abs(Math.sin(i * 5.7)) * 1.5,
        tumble: i % 3 === 0 ? 1 : 0,
      };
    }
  };

  const buriedIn = (i: number) =>
    (stacks[group[i] ?? 0]?.length ?? 0) - 1 - (slot[i] ?? 0);

  let neat = 0;
  let awake = 0;
  let last = 0;
  let seen = true;
  let shown = false;

  const settleSheet = (time: number, step: number) => {
    let busy = tidy && !raised;
    if (busy && time >= raiseAt) {
      raised = true;
      trips[held] = {
        from: poseAt(now, held),
        start: time,
        length: 1050,
        arc: 0.5,
        tumble: 1,
      };
    }
    const front = wind.gust ? (time - wind.gust) / 1000 : 9;
    const air: Air = {
      from: [wind.lastX, wind.lastY],
      to: [wind.x, wind.y],
      push: [wind.pushX, wind.pushY],
      wave: front < 3 ? front * 5.4 - 5.2 : undefined,
    };
    const back = unit(sub(eye, look));
    const pitch = Math.asin(back[1]);
    const glass: Window = {
      view,
      across: (FOV * bounds.width) / bounds.height,
      tall: FOV,
      up: [0, Math.cos(pitch), -Math.sin(pitch)],
      wall: wide ? 0.14 : undefined,
    };
    for (let i = 0; i < SHEETS; i++) {
      const trip = trips[i];
      const end = goal(i);
      let pose = end;
      let flutter = 0;
      if (trip) {
        const t = clamp((time - trip.start) / trip.length);
        if (t < 1) busy = true;
        else trips[i] = undefined;
        const e = smooth(t);
        const air = Math.sin(Math.PI * e);
        const { from } = trip;
        flutter = air;
        const side = Math.sin(i * 1.7) * air * 0.7;
        let facing = blend(from.facing, end.facing, e);
        if (trip.tumble)
          facing = spin(
            facing,
            turn(unit([1, 0, Math.sin(i)]), e * Math.PI * 2 * (i % 2 ? 1 : -1)),
          );
        else if (air > 0.001)
          facing = spin(
            facing,
            turn(
              unit([Math.sin(i), 0.4, Math.cos(i)]),
              air * 1.1 * Math.sin(i * 2.3),
            ),
          );
        pose = {
          at: [
            mix(from.at[0], end.at[0], e) + side,
            mix(from.at[1], end.at[1], e) + air * trip.arc,
            mix(from.at[2], end.at[2], e) + side * 0.6,
          ],
          facing,
          curl: [
            mix(from.curl[0], end.curl[0], e) + air * 0.55 * Math.sin(i * 4.1),
            mix(from.curl[1], end.curl[1], e) + air * 0.4 * Math.cos(i * 2.9),
            mix(from.curl[2], end.curl[2], e) + air * 0.5 * Math.sin(i * 9.7),
          ],
        };
      }
      now[i] = pose;
      let grip = 0;
      if (!trip) {
        if (!tidy) grip = 1 - clamp((heap.depth[i] ?? 0) / 2.4);
        else if (i !== held)
          grip = buriedIn(i) < 14 ? 0.6 - buriedIn(i) * 0.03 : 0;
      }
      if (!still())
        pose = breeze.carry(
          i,
          pose,
          grip,
          called === group[i] ? (tidy ? 0.3 : 1) : 0,
          air,
          glass,
          time,
          step,
        );
      if (breeze.isLoose(i)) busy = true;
      const { facing } = pose;
      const o = i * STRIDE;
      data[o] = pose.at[0];
      data[o + 1] = pose.at[1];
      data[o + 2] = pose.at[2];
      const buried =
        clamp((heap.depth[i] ?? 0) / 0.5) *
        (tidy ? 0 : 1) *
        (breeze.isLoose(i) ? 0.4 : 1) *
        (1 - flutter);
      data[o + 3] = (i === held && raised ? BLANK : i % 31) + buried * 0.95;
      data[o + 4] = facing[0];
      data[o + 5] = facing[1];
      data[o + 6] = facing[2];
      data[o + 7] = facing[3];
      data[o + 8] = pose.curl[0];
      data[o + 9] = pose.curl[1];
      data[o + 10] = pose.curl[2];
      data[o + 11] = 1;
    }
    if (front < 3) busy = true;
    return busy;
  };

  const report = (time: number) => {
    const trip = trips[held];
    const ready = raised && (!trip || time > trip.start + trip.length * 0.8);
    if (!ready) {
      if (shown) onSheet(undefined);
      shown = false;
      return;
    }
    const pose = holdUp();
    const [x, y, w] = project(view, pose.at);
    const height = (LONG / (2 * FOV * w)) * bounds.height;
    const width = height / LONG;
    onSheet({
      left: ((x + 1) / 2) * bounds.width - width / 2,
      top: ((1 - y) / 2) * bounds.height - height / 2,
      width,
      height,
    });
    shown = true;
  };

  const draw = (from: Vec) => {
    gl.bindBuffer(gl.ARRAY_BUFFER, live);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.disable(gl.BLEND);

    gl.bindFramebuffer(gl.FRAMEBUFFER, darkRoom);
    gl.viewport(0, 0, SHADE, SHADE);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.useProgram(caster.program);
    gl.uniformMatrix4fv(caster.at("light"), false, light);
    gl.bindVertexArray(paperMesh);
    gl.drawElementsInstanced(
      gl.TRIANGLES,
      order.length,
      gl.UNSIGNED_SHORT,
      0,
      SHEETS,
    );

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(sheets.program);
    gl.uniformMatrix4fv(sheets.at("view"), false, view);
    gl.uniformMatrix4fv(sheets.at("light"), false, light);
    gl.uniform3fv(sheets.at("lamp"), LAMP);
    gl.uniform3fv(sheets.at("eye"), from);
    gl.uniform3fv(sheets.at("paper"), PAPER);
    gl.uniform2f(sheets.at("haze"), wide ? 18 : 23, wide ? 27 : 32);
    gl.uniform1f(sheets.at("neat"), neat);
    gl.uniform1i(sheets.at("shadow"), 0);
    gl.uniform1i(sheets.at("ink"), 1);
    gl.drawElementsInstanced(
      gl.TRIANGLES,
      order.length,
      gl.UNSIGNED_SHORT,
      0,
      SHEETS,
    );

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.useProgram(floor.program);
    gl.uniformMatrix4fv(floor.at("view"), false, view);
    gl.uniformMatrix4fv(floor.at("light"), false, light);
    gl.uniform3fv(floor.at("lamp"), LAMP);
    gl.uniform1i(floor.at("shadow"), 0);
    gl.bindVertexArray(floorMesh);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.depthMask(true);
  };

  const frame = (time: number) => {
    awake = 0;
    const step = Math.min(0.033, (time - last) / 1000 || 0.016);
    last = time;
    const ease = 1 - Math.exp(-5 * step);
    lean.x += (lean.wantX - lean.x) * ease;
    lean.y += (lean.wantY - lean.y) * ease;
    neat += ((tidy ? 1 : 0) - neat) * (1 - Math.exp(-2.4 * step));
    if (still()) neat = tidy ? 1 : 0;
    const target = tidy ? 1 : 0;
    swing += clamp(target - swing, -step / 1.25, step / 1.25);
    stand(swing);
    const catchUp = 1 - Math.exp(-22 * step);
    wind.pushX += ((wind.x - wind.lastX) / step - wind.pushX) * catchUp;
    wind.pushY += ((wind.y - wind.lastY) / step - wind.pushY) * catchUp;
    const from = camera();
    let busy = settleSheet(time, step);
    wind.lastX = wind.x;
    wind.lastY = wind.y;
    report(time);
    draw(from);
    busy ||=
      Math.abs(target - neat) > 0.01 ||
      swing !== target ||
      Math.abs(wind.pushX) + Math.abs(wind.pushY) > 0.02 ||
      Math.abs(lean.wantX - lean.x) + Math.abs(lean.wantY - lean.y) > 0.002;
    if (busy) wake();
  };
  const wake = () => {
    if (!awake && seen && !gl.isContextLost())
      awake = requestAnimationFrame(frame);
  };

  const measure = () => {
    const size = stage.getBoundingClientRect();
    if (!size.width || !size.height) return;
    const changed =
      Math.abs(size.width - bounds.width) > 1 ||
      Math.abs(size.height - bounds.height) > 1;
    if (!changed && !first) return;
    bounds = { width: size.width, height: size.height };
    const dense = Math.min(devicePixelRatio, 2);
    canvas.width = Math.round(size.width * dense);
    canvas.height = Math.round(size.height * dense);
    arrange();
    resting();
    if (first && !still()) wind.gust = performance.now() + 350;
    first = false;
    wake();
  };

  let felt = -1000;
  stage.parentElement?.addEventListener("pointermove", (event) => {
    if (still()) return;
    const size = stage.getBoundingClientRect();
    const x = ((event.clientX - size.left) / size.width) * 2 - 1;
    const y = 1 - ((event.clientY - size.top) / size.height) * 2;
    if (event.pointerType !== "touch") {
      lean.wantX = clamp(x, -1, 1);
      lean.wantY = clamp(y, -1, 1);
    }
    if (event.timeStamp - felt > 160) {
      wind.lastX = x;
      wind.lastY = y;
    }
    felt = event.timeStamp;
    wind.x = x;
    wind.y = y;
    wake();
  });
  new IntersectionObserver(([entry]) => {
    seen = entry?.isIntersecting ?? false;
    if (seen) wake();
  }).observe(stage);
  canvas.addEventListener("webglcontextlost", () => {
    onSheet(undefined);
    stage.dispatchEvent(new Event("lost"));
  });

  setType();
  measure();
  new ResizeObserver(measure).observe(stage);

  const change = () => {
    onSheet(undefined);
    shown = false;
    wind.gust = 0;
    raised = false;
    if (still()) resting();
    else {
      const time = performance.now();
      raiseAt = time + 1500;
      send(time);
    }
    wake();
  };
  return {
    handOver: (pile: number) => {
      const back = held;
      const next = group.findIndex(
        (owner, i) => owner === pile && buriedIn(i) === 1 + (turnTaken % 9),
      );
      turnTaken++;
      called = undefined;
      held = next;
      if (!tidy) {
        tidy = true;
        change();
        return;
      }
      onSheet(undefined);
      shown = false;
      if (still()) resting();
      else if (raised) {
        const time = performance.now();
        trips[back] = {
          from: poseAt(now, back),
          start: time,
          length: 800,
          arc: 0.5,
          tumble: 1,
        };
        trips[next] = {
          from: poseAt(now, next),
          start: time + 260,
          length: 950,
          arc: 0.9,
          tumble: 1,
        };
      }
      wake();
    },
    beckon: (pile: number | undefined) => {
      if (still()) return;
      called = pile;
      wake();
    },
    messUp: () => {
      if (!tidy) return;
      tidy = false;
      change();
    },
  };
};
