const place = `
layout(location=0) in vec2 spot;
layout(location=1) in vec4 where;
layout(location=2) in vec4 facing;
layout(location=3) in vec4 curl;
vec3 swing(vec4 q, vec3 v){ return v + 2.0*cross(q.xyz, cross(q.xyz, v) + q.w*v); }
void lay(out vec3 world, out vec3 normal){
  float x = spot.x, z = spot.y;
  float y = curl.x*x*x + curl.y*z*z + curl.z*x*z;
  vec3 n = normalize(vec3(-(2.0*curl.x*x + curl.z*z), 1.0, -(2.0*curl.y*z + curl.z*x)));
  world = where.xyz + swing(facing, vec3(x, y, z)*curl.w);
  normal = swing(facing, n);
}`;

const shade = `
uniform highp sampler2DShadow shadow;
uniform vec3 lamp;
const vec2 taps[12] = vec2[12](vec2(-.326,-.406),vec2(-.840,-.074),vec2(-.696,.457),vec2(-.203,.621),vec2(.962,-.195),vec2(.473,-.480),vec2(.519,.767),vec2(.185,-.893),vec2(.507,.064),vec2(.896,.412),vec2(-.322,-.933),vec2(-.792,-.598));
float lit(vec3 p, float blur, float bias){
  if(any(lessThan(p, vec3(0.0))) || any(greaterThan(p, vec3(1.0)))) return 1.0;
  float a = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898,78.233)))*43758.5453)*6.2831;
  mat2 r = mat2(cos(a), sin(a), -sin(a), cos(a));
  float s = 0.0;
  for(int i=0;i<12;i++) s += texture(shadow, vec3(p.xy + r*taps[i]*blur, p.z - bias));
  return s/12.0;
}`;

export const sheetVertex = `#version 300 es
precision highp float;
${place}
uniform mat4 view;
uniform mat4 light;
out vec3 normal;
out vec3 world;
out vec3 shine;
out vec2 print;
flat out float page;
void main(){
  lay(world, normal);
  gl_Position = view*vec4(world, 1.0);
  shine = (light*vec4(world, 1.0)).xyz*0.5 + 0.5;
  print = vec2(spot.x + 0.5, spot.y/1.414 + 0.5);
  page = where.w;
}`;

export const sheetFragment = `#version 300 es
precision highp float;
${shade}
uniform sampler2D ink;
uniform vec3 eye;
uniform vec3 paper;
uniform vec2 haze;
uniform float neat;
in vec3 normal;
in vec3 world;
in vec3 shine;
in vec2 print;
flat in float page;
out vec4 colour;
void main(){
  vec3 look = normalize(eye - world);
  vec3 n = normalize(normal);
  bool front = dot(n, look) > 0.0;
  vec3 facing = front ? n : -n;
  float sun = dot(facing, lamp);
  float cell = floor(mod(page, 32.0));
  float buried = fract(page);
  vec2 spot = clamp(print, 0.004, 0.996);
  vec2 uv = (vec2(mod(cell, 8.0), floor(cell/8.0)) + spot)/vec2(8.0, 4.0);
  vec2 dx = dFdx(print)/vec2(8.0, 4.0);
  vec2 dy = dFdy(print)/vec2(8.0, 4.0);
  float mark = textureGrad(ink, uv, dx, dy).r;
  if(!front) mark *= 0.2;
  float open = lit(shine, 0.0024, 0.0016 + 0.002*(1.0 - abs(sun)));
  float direct = max(sun, 0.0)*open;
  float through = max(-sun, 0.0)*0.34*open;
  float sky = 0.5 + 0.5*facing.y;
  vec3 shadowed = vec3(0.755, 0.715, 0.672);
  vec3 bright = vec3(1.0, 0.985, 0.955);
  vec3 light = shadowed*mix(0.80, 1.06, sky)*(1.0 - 0.17*buried) + bright*(direct*0.44 + through);
  float level = dot(light, vec3(0.3, 0.55, 0.15));
  float tone = level < 0.78 ? level : 0.78 + 0.195*(1.0 - exp(-(level - 0.78)/0.195));
  vec3 tint = mix(vec3(1.05, 1.0, 0.945), vec3(1.004, 1.0, 0.99), smoothstep(0.7, 1.0, level));
  float edge = min(min(print.x, 1.0 - print.x), min(print.y, 1.0 - print.y)*1.414);
  float rim = 1.0 - smoothstep(0.012, 0.05, edge);
  vec3 sheet = tone*tint*(1.0 - rim*(0.04 + 0.3*neat*fract(cell*0.618)));
  sheet = mix(sheet, vec3(0.125, 0.114, 0.106)*(0.75 + 0.35*light), mark*0.88);
  if(cell > 30.5) sheet = mix(vec3(1.0), vec3(0.125, 0.114, 0.106), mark*0.88);
  float far = smoothstep(haze.x, haze.y, length(eye - world));
  colour = vec4(mix(sheet, paper, far), 1.0);
}`;

export const floorVertex = `#version 300 es
precision highp float;
layout(location=0) in vec2 spot;
uniform mat4 view;
uniform mat4 light;
out vec3 shine;
out vec2 ground;
void main(){
  vec3 world = vec3(spot.x*30.0, 0.0, spot.y*22.0);
  ground = world.xz;
  gl_Position = view*vec4(world, 1.0);
  shine = (light*vec4(world, 1.0)).xyz*0.5 + 0.5;
}`;

export const floorFragment = `#version 300 es
precision highp float;
${shade}
in vec3 shine;
in vec2 ground;
out vec4 colour;
void main(){
  float near = 1.0 - lit(shine, 0.004, 0.0012);
  float wide = 1.0 - lit(shine, 0.02, 0.0012);
  float dark = near*0.24 + wide*0.2;
  dark *= 1.0 - smoothstep(7.0, 12.0, length(ground));
  colour = vec4(vec3(0.27, 0.19, 0.13)*dark, dark);
}`;

export const castVertex = `#version 300 es
precision highp float;
${place}
uniform mat4 light;
void main(){
  vec3 world; vec3 normal;
  lay(world, normal);
  gl_Position = light*vec4(world, 1.0);
}`;

export const castFragment = `#version 300 es
precision highp float;
void main(){}`;
