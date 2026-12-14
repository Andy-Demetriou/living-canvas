import { useEffect, useImperativeHandle, useRef, useState, forwardRef } from 'react';
import { isSafeImageDataUrl, type SceneParams } from '../types/scene';
import { extractBinaryStlFromGrid } from '../utils/meshExport';

export interface SnapshotOptions {
  transparent?: boolean;
  targetLongEdge?: number;
}

export interface LivingCanvasHandle {
  resetCamera: () => void;
  captureSnapshot: (maxSize?: number, options?: SnapshotOptions) => string | null;
  exportStlMesh: () => Uint8Array | null;
  recordTurntable: (durationMs?: number) => Promise<Blob | null>;
}

interface LivingCanvasProps {
  targetScene: SceneParams;
  paused: boolean;
  revealedImage: string | null;
  onCameraInteract?: () => void;
  onShaderError?: (failedSdfCode: string, errorLog: string) => void;
}

const VERTEX_SHADER = `#version 300 es
in vec2 p;
void main() {
  gl_Position = vec4(p, 0.0, 1.0);
}`;

const BLIT_VERTEX_SHADER = `#version 300 es
in vec2 p;
out vec2 vUv;
void main() {
  vUv = p * 0.5 + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}`;

const ACCUM_COMBINE_FRAGMENT = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 frag;
uniform sampler2D prevTex;
uniform sampler2D currTex;
uniform float weight;
void main() {
  vec4 prev = texture(prevTex, vUv);
  vec4 curr = texture(currTex, vUv);
  float nextA = mix(prev.a, curr.a, weight);
  vec3 nextRgb = nextA > 0.0001
    ? (prev.rgb * prev.a * (1.0 - weight) + curr.rgb * curr.a * weight) / nextA
    : vec3(0.0);
  frag = vec4(nextRgb, nextA);
}`;

const BLIT_FRAGMENT = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 frag;
uniform sampler2D srcTex;
void main() {
  frag = texture(srcTex, vUv);
}`;

function halton(index: number, base: number): number {
  let result = 0;
  let f = 1 / base;
  let i = index;
  while (i > 0) {
    result += f * (i % base);
    i = Math.floor(i / base);
    f /= base;
  }
  return result;
}

function createStudioEnvTexture(gl: WebGL2RenderingContext): WebGLTexture | null {
  const width = 512;
  const height = 256;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // Base studio cyclorama gradient (dark slate floor -> subtle horizon -> soft cool dome)
  const bgGrad = ctx.createLinearGradient(0, 0, 0, height);
  bgGrad.addColorStop(0.0, '#2a3338');
  bgGrad.addColorStop(0.38, '#1a2022');
  bgGrad.addColorStop(0.52, '#2d3331');
  bgGrad.addColorStop(0.65, '#121514');
  bgGrad.addColorStop(1.0, '#090b0b');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, width, height);

  // Overhead long diffused softbox strip
  const overhead = ctx.createRadialGradient(width * 0.38, height * 0.14, 8, width * 0.38, height * 0.14, 150);
  overhead.addColorStop(0.0, 'rgba(255, 250, 240, 0.98)');
  overhead.addColorStop(0.35, 'rgba(240, 236, 226, 0.58)');
  overhead.addColorStop(1.0, 'rgba(240, 236, 226, 0.0)');
  ctx.fillStyle = overhead;
  ctx.fillRect(0, 0, width, height);

  // Warm key softbox window (upper-left)
  ctx.save();
  ctx.translate(width * 0.22, height * 0.28);
  ctx.rotate(-0.18);
  const keyBox = ctx.createLinearGradient(-52, -32, 52, 32);
  keyBox.addColorStop(0.0, 'rgba(255, 244, 224, 0.92)');
  keyBox.addColorStop(1.0, 'rgba(255, 234, 200, 0.72)');
  ctx.fillStyle = keyBox;
  ctx.shadowColor = 'rgba(255, 240, 212, 0.75)';
  ctx.shadowBlur = 24;
  ctx.fillRect(-46, -24, 92, 48);
  ctx.restore();

  // Crisp cool architectural rim strip (right)
  ctx.save();
  ctx.translate(width * 0.78, height * 0.34);
  ctx.rotate(0.12);
  ctx.fillStyle = 'rgba(182, 216, 255, 0.85)';
  ctx.shadowColor = 'rgba(170, 210, 255, 0.65)';
  ctx.shadowBlur = 22;
  ctx.fillRect(-16, -42, 32, 84);
  ctx.restore();

  // Secondary warm floor bounce rim
  const bounce = ctx.createRadialGradient(width * 0.55, height * 0.72, 10, width * 0.55, height * 0.72, 170);
  bounce.addColorStop(0.0, 'rgba(210, 194, 172, 0.28)');
  bounce.addColorStop(1.0, 'rgba(210, 194, 172, 0.0)');
  ctx.fillStyle = bounce;
  ctx.fillRect(0, 0, width, height);

  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return tex;
}

function createMicroDetailTexture(gl: WebGL2RenderingContext): WebGLTexture | null {
  const size = 256;
  const data = new Uint8Array(size * size * 4);

  // Seamless periodic hash/value noise for hardware-filtered triplanar micro-grain & brushed striations
  const hash = (ix: number, iy: number, seed: number) => {
    const x = ((ix % size) + size) % size;
    const y = ((iy % size) + size) % size;
    let n = Math.sin(x * 12.9898 + y * 78.233 + seed * 37.719) * 43758.5453;
    return n - Math.floor(n);
  };

  const smoothNoise = (x: number, y: number, period: number, seed: number) => {
    const fx = (x / size) * period;
    const fy = (y / size) * period;
    const ix = Math.floor(fx);
    const iy = Math.floor(fy);
    const tx = fx - ix;
    const ty = fy - iy;
    const ux = tx * tx * (3 - 2 * tx);
    const uy = ty * ty * (3 - 2 * ty);
    const p = (v: number) => ((v % period) + period) % period;

    const a = hash(p(ix), p(iy), seed);
    const b = hash(p(ix + 1), p(iy), seed);
    const c = hash(p(ix), p(iy + 1), seed);
    const d = hash(p(ix + 1), p(iy + 1), seed);
    return (a * (1 - ux) + b * ux) * (1 - uy) + (c * (1 - ux) + d * ux) * uy;
  };

  const heights = new Float32Array(size * size);
  const brushed = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = y * size + x;
      const g1 = smoothNoise(x, y, 16, 1);
      const g2 = smoothNoise(x, y, 48, 2);
      const g3 = hash(x, y, 3);
      heights[idx] = g1 * 0.5 + g2 * 0.35 + g3 * 0.15;

      // Fine horizontal brushed striation for metallic surfaces
      const b1 = smoothNoise(x * 0.15, y * 1.0, 64, 4);
      const b2 = smoothNoise(x * 0.25, y * 1.0, 128, 5);
      brushed[idx] = b1 * 0.65 + b2 * 0.35;
    }
  }

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = y * size + x;
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;
      const ym = (y - 1 + size) % size;
      const yp = (y + 1) % size;

      const dx = heights[y * size + xp] - heights[y * size + xm];
      const dy = heights[yp * size + x] - heights[ym * size + x];

      data[idx * 4 + 0] = Math.round(heights[idx] * 255);
      data[idx * 4 + 1] = Math.round(brushed[idx] * 255);
      data[idx * 4 + 2] = Math.round(Math.max(0, Math.min(1, dx * 2.5 + 0.5)) * 255);
      data[idx * 4 + 3] = Math.round(Math.max(0, Math.min(1, dy * 2.5 + 0.5)) * 255);
    }
  }

  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  return tex;
}

const SDF_HELPERS_GLSL = `const float PI = 3.14159265;

mat2 rot(float a) {
  float c = cos(a);
  float s = sin(a);
  return mat2(c, -s, s, c);
}

float hash31(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}

float noise3(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hash31(i + vec3(0.0, 0.0, 0.0)), hash31(i + vec3(1.0, 0.0, 0.0)), f.x),
        mix(hash31(i + vec3(0.0, 1.0, 0.0)), hash31(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
    mix(mix(hash31(i + vec3(0.0, 0.0, 1.0)), hash31(i + vec3(1.0, 0.0, 1.0)), f.x),
        mix(hash31(i + vec3(0.0, 1.0, 1.0)), hash31(i + vec3(1.0, 1.0, 1.0)), f.x), f.y),
    f.z
  );
}

float fbm(vec3 p) {
  float v = 0.0;
  float a = 0.55;
  for (int i = 0; i < 2; i++) {
    v += a * noise3(p);
    p = p * 2.07 + vec3(17.1, 31.7, 11.3);
    a *= 0.45;
  }
  return v;
}

float smin(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (b - a) / max(k, 0.0001), 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}

float smax(float a, float b, float k) {
  return -smin(-a, -b, k);
}

vec2 opU(vec2 a, vec2 b) {
  return a.x < b.x ? a : b;
}

vec2 opSU(vec2 a, vec2 b, float k) {
  float h = clamp(0.5 + 0.5 * (b.x - a.x) / max(k, 0.0001), 0.0, 1.0);
  return vec2(mix(b.x, a.x, h) - k * h * (1.0 - h), mix(a.y, b.y, h));
}

vec2 opS(vec2 a, vec2 b) {
  return a.x > -b.x ? a : vec2(-b.x, b.y);
}

vec2 opSS(vec2 a, vec2 b, float k) {
  float h = clamp(0.5 - 0.5 * (a.x + b.x) / max(k, 0.0001), 0.0, 1.0);
  return vec2(mix(a.x, -b.x, h) + k * h * (1.0 - h), mix(a.y, b.y, h));
}

vec2 opSI(vec2 a, vec2 b, float k) {
  float h = clamp(0.5 - 0.5 * (b.x - a.x) / max(k, 0.0001), 0.0, 1.0);
  return vec2(mix(b.x, a.x, h) + k * h * (1.0 - h), mix(a.y, b.y, h));
}

vec3 opRepLim(vec3 p, float s, vec3 lima, vec3 limb) {
  return p - s * clamp(round(p / max(s, 0.001)), lima, limb);
}

float sdSphere(vec3 p, float r) {
  return length(p) - r;
}

float sdBox(vec3 p, vec3 b) {
  vec3 q = abs(p) - b;
  return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0);
}

float sdRoundBox(vec3 p, vec3 b, float r) {
  vec3 q = abs(p) - b;
  return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0) - r;
}

float sdEllipsoid(vec3 p, vec3 r) {
  vec3 rr = max(r, vec3(0.005));
  float k0 = length(p / rr);
  float k1 = length(p / (rr * rr));
  return k0 * (k0 - 1.0) / max(k1, 0.0001);
}

float sdTorus(vec3 p, vec2 t) {
  return length(vec2(length(p.xz) - t.x, p.y)) - t.y;
}

float sdCapsule(vec3 p, vec3 a, vec3 b, float r) {
  vec3 ba = b - a;
  float h = clamp(dot(p - a, ba) / max(dot(ba, ba), 0.00001), 0.0, 1.0);
  return length(p - a - ba * h) - r;
}

float sdCylinder(vec3 p, float r, float h) {
  vec2 d = abs(vec2(length(p.xz), p.y)) - vec2(r, h);
  return min(max(d.x, d.y), 0.0) + length(max(d, 0.0));
}

float sdCone(vec3 p, float r1, float r2, float h) {
  vec2 q = vec2(length(p.xz), p.y);
  vec2 k1 = vec2(r2, h);
  vec2 k2 = vec2(r2 - r1, 2.0 * h);
  vec2 ca = vec2(q.x - min(q.x, (q.y < 0.0) ? r1 : r2), abs(q.y) - h);
  vec2 cb = q - k1 + k2 * clamp(dot(k1 - q, k2) / max(dot(k2, k2), 0.0001), 0.0, 1.0);
  float s = (cb.x < 0.0 && ca.y < 0.0) ? -1.0 : 1.0;
  return s * sqrt(min(dot(ca, ca), dot(cb, cb)));
}

float sdOctahedron(vec3 p, float s) {
  p = abs(p);
  float m = p.x + p.y + p.z - s;
  vec3 q;
  if (3.0 * p.x < m) q = p.xyz;
  else if (3.0 * p.y < m) q = p.yzx;
  else if (3.0 * p.z < m) q = p.zxy;
  else return m * 0.57735027;
  float k = clamp(0.5 * (q.z - q.y + s), 0.0, s);
  return length(vec3(q.x, q.y - s + k, q.z - k));
}

float sdHexPrism(vec3 p, vec2 h) {
  const vec3 k = vec3(-0.8660254, 0.5, 0.57735);
  p = abs(p);
  p.xy -= 2.0 * min(dot(k.xy, p.xy), 0.0) * k.xy;
  vec2 d = vec2(
    length(p.xy - vec2(clamp(p.x, -k.z * h.x, k.z * h.x), h.x)) * sign(p.y - h.x),
    p.z - h.y
  );
  return min(max(d.x, d.y), 0.0) + length(max(d, 0.0));
}

float sdLink(vec3 p, float le, float r1, float r2) {
  vec3 q = vec3(p.x, max(abs(p.y) - le, 0.0), p.z);
  return length(vec2(length(q.xy) - r1, q.z)) - r2;
}`;

function buildVoxelBakeShader(sdfCode: string): string {
  return `#version 300 es
precision highp float;

out vec4 frag;

uniform float time;
uniform float turbulence;

${SDF_HELPERS_GLSL}

vec2 sdfSlot(vec3 p, float t, float turb) {
${sdfCode}
}

void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  int vx = px.x & 63;
  int vy = px.y & 63;
  int vz = (px.x >> 6) + (px.y >> 6) * 8;
  vec3 uvw = vec3(float(vx), float(vy), float(vz)) / 63.0;
  vec3 lp = (uvw * 2.0 - 1.0) * 1.42;
  float d = sdfSlot(lp, time, turbulence).x;
  float norm = clamp(d * 0.5 + 0.5, 0.0, 1.0);
  float q = floor(norm * 65535.0 + 0.5);
  float hi = floor(q / 256.0);
  float lo = q - hi * 256.0;
  frag = vec4(hi / 255.0, lo / 255.0, 0.0, 1.0);
}`;
}

function buildFragmentShader(sdfA: string, sdfB: string): string {
  return `#version 300 es
precision highp float;

out vec4 frag;

uniform vec2 res;
uniform vec2 texRes;
uniform float time;
uniform float morph;
uniform float metal;
uniform float rough;
uniform float scale;
uniform float turbulence;
uniform float yaw;
uniform float pitch;
uniform float zoom;
uniform vec3 tint;
uniform vec3 accent;
uniform vec3 light;
uniform sampler2D picture;
uniform sampler2D envMap;
uniform sampler2D detailMap;
uniform float reveal;
uniform float transparentBg;
uniform vec2 jitter;
uniform float sampleIndex;

${SDF_HELPERS_GLSL}

vec2 sdfSlotA(vec3 p, float t, float turb) {
${sdfA}
}

vec2 sdfSlotB(vec3 p, float t, float turb) {
${sdfB}
}

vec3 toLocal(vec3 p) {
  p /= max(scale, 0.25);
  p.xz = rot(yaw + time * 0.14) * p.xz;
  p.yz = rot(pitch + 0.05 * sin(time * 0.35)) * p.yz;
  return p;
}

vec2 map(vec3 p) {
  vec3 lp = toLocal(p);
  float m = smoothstep(0.0, 1.0, clamp(morph, 0.0, 1.0));
  vec2 res;
  if (m >= 0.999) {
    res = sdfSlotB(lp, time, turbulence);
  } else if (m <= 0.001) {
    res = sdfSlotA(lp, time, turbulence);
  } else {
    vec2 a = sdfSlotA(lp, time, turbulence);
    vec2 b = sdfSlotB(lp, time, turbulence);
    res = mix(a, b, m);
  }
  return vec2(res.x * scale, clamp(res.y, 0.0, 1.0));
}

vec3 calcNormal(vec3 p) {
  const float h = 0.0014;
  const vec2 k = vec2(1.0, -1.0);
  return normalize(
    k.xyy * map(p + k.xyy * h).x +
    k.yyx * map(p + k.yyx * h).x +
    k.yxy * map(p + k.yxy * h).x +
    k.xxx * map(p + k.xxx * h).x
  );
}

// Fast surface curvature (negative = concave crease, positive = convex edge)
float calcCurvature(vec3 p, vec3 n) {
  vec3 u = abs(n.y) < 0.9 ? normalize(cross(vec3(0.0, 1.0, 0.0), n)) : normalize(cross(vec3(1.0, 0.0, 0.0), n));
  vec3 v = cross(n, u);
  float e = 0.024;
  float avg = 0.25 * (map(p + u * e).x + map(p - u * e).x + map(p + v * e).x + map(p - v * e).x);
  return clamp((avg - map(p).x) / e, -1.0, 1.0);
}

// Fast hardware-filtered triplanar micro-detail lookup (zero noise math per pixel)
vec4 sampleTriplanarDetail(vec3 lp, vec3 n) {
  vec3 w = pow(abs(n), vec3(4.0));
  w /= max(w.x + w.y + w.z, 0.001);
  vec4 xTex = texture(detailMap, lp.yz * 1.45);
  vec4 yTex = texture(detailMap, lp.xz * 1.45);
  vec4 zTex = texture(detailMap, lp.xy * 1.45);
  return xTex * w.x + yTex * w.y + zTex * w.z;
}

float calcAO(vec3 pos, vec3 nor) {
  float occ = 0.0;
  float sca = 1.0;
  for (int i = 0; i < 3; i++) {
    float h = 0.025 + 0.12 * float(i);
    float d = map(pos + h * nor).x;
    occ += (h - d) * sca;
    sca *= 0.65;
  }
  return clamp(1.0 - 1.85 * occ, 0.14, 1.0);
}

float calcSoftShadow(vec3 ro, vec3 rd, float mint, float maxt, float k) {
  float res = 1.0;
  float t = mint;
  for (int i = 0; i < 12; i++) {
    float h = map(ro + rd * t).x;
    res = min(res, k * h / max(t, 0.001));
    t += clamp(h, 0.03, 0.28);
    if (res < 0.01 || t > maxt) break;
  }
  return clamp(res, 0.0, 1.0);
}

// Hardware-mipmapped equirectangular studio HDRI lookup
vec3 sampleEnvTex(vec3 r, float rgh) {
  vec2 eqUv = vec2(atan(r.z, r.x) / (2.0 * PI) + 0.5, asin(clamp(r.y, -0.999, 0.999)) / PI + 0.5);
  float lod = rgh * 6.5;
  vec3 envCol = textureLod(envMap, eqUv, lod).rgb;
  envCol = pow(envCol, vec3(1.6)) * 2.35;
  return envCol * mix(vec3(1.0), light, 0.45);
}

float D_GGX(float NoH, float a) {
  float a2 = a * a;
  float denom = NoH * NoH * (a2 - 1.0) + 1.0;
  return a2 / (PI * denom * denom + 0.0001);
}

float G_Smith(float NoV, float NoL, float rgh) {
  float r = rgh + 1.0;
  float k = (r * r) * 0.125;
  float g1 = NoV / (NoV * (1.0 - k) + k + 0.0001);
  float g2 = NoL / (NoL * (1.0 - k) + k + 0.0001);
  return g1 * g2;
}

vec3 F_Schlick(float cosTheta, vec3 F0) {
  return F0 + (1.0 - F0) * pow(clamp(1.0 - cosTheta, 0.0, 1.0), 5.0);
}

vec3 evalDirectLight(vec3 n, vec3 v, vec3 lDir, vec3 lCol, vec3 albedo, float met, float rgh) {
  vec3 h = normalize(v + lDir);
  float NoV = max(dot(n, v), 0.001);
  float NoL = max(dot(n, lDir), 0.0);
  float NoH = max(dot(n, h), 0.0);
  float VoH = max(dot(v, h), 0.0);

  vec3 F0 = mix(vec3(0.04), albedo, met);
  float a = max(rgh * rgh, 0.006);
  float D = D_GGX(NoH, a);
  float G = G_Smith(NoV, NoL, rgh);
  vec3 F = F_Schlick(VoH, F0);

  vec3 spec = (D * G * F) / (4.0 * NoV * NoL + 0.001);
  vec3 kD = (vec3(1.0) - F) * (1.0 - met);
  vec3 diff = kD * albedo / PI;

  return (diff + spec) * lCol * NoL;
}

// Secondary bounce raymarch for true self-reflections & studio bounce
vec3 traceReflectionBounce(vec3 ro, vec3 rd, vec3 keyDir, vec3 fillDir, float rgh) {
  float t = 0.025;
  for (int i = 0; i < 24; i++) {
    vec2 m = map(ro + rd * t);
    if (m.x < 0.0025) {
      vec3 hp = ro + rd * t;
      vec3 hn = calcNormal(hp);
      vec3 hAlb = mix(tint, accent, m.y);
      float ndl = max(dot(hn, keyDir), 0.0);
      float ndf = max(dot(hn, fillDir), 0.0);
      vec3 direct = hAlb * (ndl * light * 2.1 + ndf * vec3(0.55, 0.68, 0.82) * 0.75 + vec3(0.08));
      vec3 env = sampleEnvTex(reflect(rd, hn), max(rough, 0.12)) * mix(vec3(0.06), hAlb, metal);
      return direct * (1.0 - metal * 0.65) + env;
    }
    t += max(m.x * 0.85, 0.004);
    if (t > 2.8) break;
  }
  return sampleEnvTex(rd, rgh);
}

vec2 hash23(vec3 p) {
  vec2 q = vec2(
    dot(p, vec3(127.1, 311.7, 74.7)),
    dot(p, vec3(269.5, 183.3, 246.1))
  );
  return fract(sin(q) * 43758.5453);
}

vec3 sampleCone(vec3 dir, vec2 xi, float spread) {
  vec3 up = abs(dir.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  vec3 t = normalize(cross(up, dir));
  vec3 b = cross(dir, t);
  float phi = 2.0 * PI * xi.x;
  float r = spread * sqrt(xi.y);
  return normalize(dir + t * (cos(phi) * r) + b * (sin(phi) * r));
}

vec3 sampleCosineHemisphere(vec3 n, vec2 xi) {
  vec3 up = abs(n.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  vec3 t = normalize(cross(up, n));
  vec3 b = cross(n, t);
  float phi = 2.0 * PI * xi.x;
  float r = sqrt(xi.y);
  float z = sqrt(max(0.0, 1.0 - xi.y));
  return normalize(t * (cos(phi) * r) + b * (sin(phi) * r) + n * z);
}

vec3 acesFilm(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

vec2 coverUv(vec2 st, vec2 canvasSize, vec2 imageSize) {
  float canvasAspect = canvasSize.x / max(canvasSize.y, 1.0);
  float imageAspect = imageSize.x / max(imageSize.y, 1.0);
  vec2 uv = st - 0.5;
  if (canvasAspect > imageAspect) {
    uv.y *= imageAspect / canvasAspect;
  } else {
    uv.x *= canvasAspect / imageAspect;
  }
  return clamp(uv + 0.5, 0.0, 1.0);
}

void main() {
  vec2 fc = gl_FragCoord.xy + jitter;
  vec2 uv = (fc - res * 0.5) / res.y;
  uv.y += 0.04;

  vec3 ro = vec3(0.0, 0.18, 4.4 / max(zoom, 0.5));
  vec3 rd = normalize(vec3(uv * 2.75, -3.45));

  vec2 rngA = hash23(vec3(gl_FragCoord.xy, sampleIndex + 1.0));
  vec2 rngB = hash23(vec3(gl_FragCoord.yx + 13.7, sampleIndex * 1.7 + 3.1));

  // Subtle cinema lens aperture bokeh when accumulating studio samples
  if (sampleIndex > 0.5) {
    float focusDist = length(ro);
    vec3 focusPt = ro + rd * focusDist;
    float ang = 2.0 * PI * rngA.x;
    float rad = 0.014 * sqrt(rngA.y);
    ro.xy += vec2(cos(ang), sin(ang)) * rad;
    rd = normalize(focusPt - ro);
  }

  vec3 bg = mix(vec3(0.018, 0.024, 0.025), vec3(0.092, 0.108, 0.104), exp(-dot(uv, uv) * 2.3));

  float boundR = 1.75 * max(scale, 0.5);
  float b = dot(ro, rd);
  float c = dot(ro, ro) - boundR * boundR;
  float disc = b * b - c;

  float t = 0.0;
  bool hit = false;
  float matMix = 0.0;

  if (disc > 0.0) {
    float sdisc = sqrt(disc);
    t = max(0.0, -b - sdisc);
    float tMax = min(10.0, -b + sdisc);
    for (int i = 0; i < 74; i++) {
      vec2 resMap = map(ro + rd * t);
      float d = resMap.x;
      if (d < 0.0014) {
        hit = true;
        matMix = resMap.y;
        break;
      }
      t += max(d * 0.70, 0.0014);
      if (t > tMax) break;
    }
  }

  vec3 baseKeyDir = normalize(vec3(-0.65, 0.88, 0.74));
  vec3 keyDir = sampleIndex > 0.5 ? sampleCone(baseKeyDir, rngA, 0.075) : baseKeyDir;
  vec3 fillDir = normalize(vec3(0.82, 0.36, 0.42));
  vec3 rimDir = normalize(vec3(0.48, 0.52, -0.82));

  vec3 col = bg;
  if (hit) {
    vec3 p = ro + rd * t;
    vec3 v = -rd;
    vec3 geoN = calcNormal(p);
    vec3 lp = toLocal(p);
    vec3 localN = normalize(toLocal(p + geoN * 0.01) - lp);

    vec4 detail = sampleTriplanarDetail(lp, localN);
    float microVal = mix(detail.r, detail.g, metal);
    vec2 microGrad = (detail.ba - 0.5) * 2.0;

    float curv = calcCurvature(p, geoN);
    float cavity = smoothstep(-0.35, 0.05, curv);
    float edgeHighlight = smoothstep(0.08, 0.42, curv);

    // Tangent-frame perturbation anchored in object space
    vec3 upAxis = abs(geoN.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
    vec3 tang = normalize(cross(upAxis, geoN));
    vec3 bitang = cross(geoN, tang);
    float bumpStrength = mix(0.014, 0.085, rough) * (1.0 - metal * 0.45);
    vec3 n = normalize(geoN + (tang * microGrad.x + bitang * microGrad.y) * bumpStrength);

    float effRough = clamp(rough + (microVal - 0.5) * 0.11 * (0.3 + rough) - edgeHighlight * 0.04, 0.04, 0.98);
    vec4 macroDetail = sampleTriplanarDetail(lp * 0.42 + vec3(0.17, 0.31, 0.23), localN);
    float pigmentDrift = clamp(0.5 + (macroDetail.r - 0.5) * 1.45 + 0.14 * sin(lp.y * 4.5 + lp.x * 3.1), 0.0, 1.0);
    vec3 midPigment = mix(tint * vec3(0.74, 0.88, 1.08), accent * vec3(1.06, 0.92, 0.84), 0.52);
    vec3 deepCrease = tint * vec3(0.56, 0.62, 0.72);
    vec3 spectralMix = mix(tint, midPigment, smoothstep(0.05, 0.55, matMix));
    spectralMix = mix(spectralMix, accent, smoothstep(0.48, 0.96, matMix));
    spectralMix = mix(deepCrease, spectralMix, mix(0.65, 1.0, pigmentDrift));
    float fresnelRim = pow(1.0 - max(dot(geoN, v), 0.0), 3.2);
    vec3 iridTint = mix(accent, light * vec3(0.86, 0.98, 1.06), 0.45);
    spectralMix = mix(spectralMix, iridTint, fresnelRim * (1.0 - metal) * smoothstep(0.55, 0.06, rough) * 0.42);
    vec3 baseAlbedo = spectralMix * mix(0.90, 1.10, microVal) * mix(0.74, 1.08, cavity);
    baseAlbedo += edgeHighlight * mix(vec3(0.025), baseAlbedo * 0.14, metal);

    float ao = calcAO(p, geoN) * mix(0.62, 1.0, cavity);
    float shadow = calcSoftShadow(p + geoN * 0.01, keyDir, 0.02, 3.2, 9.0);

    vec3 direct = evalDirectLight(n, v, keyDir, light * 2.75, baseAlbedo, metal, effRough) * shadow;
    direct += evalDirectLight(n, v, fillDir, vec3(0.55, 0.68, 0.82) * 0.85, baseAlbedo, metal, effRough);
    direct += evalDirectLight(n, v, rimDir, vec3(0.96, 0.98, 1.0) * 1.45, baseAlbedo, metal, effRough);

    // Physical subsurface & mineral translucency for glossy non-metals
    float wrap = max(0.0, (dot(n, keyDir) + 0.45) / 1.45);
    float thickness = clamp(-map(p - geoN * 0.18).x * 4.2, 0.0, 1.0);
    float backGlow = pow(max(dot(rd, keyDir), 0.0), 3.0) * (1.0 - thickness * 0.65);
    vec3 sss = baseAlbedo * light * (0.14 * wrap + 0.24 * backGlow) * (1.0 - metal) * (0.35 + 0.65 * (1.0 - rough * 0.4));

    vec3 r = reflect(rd, n);
    vec3 traceR = sampleIndex > 0.5 ? sampleCone(r, rngB, effRough * 0.22) : r;
    float NoV = max(dot(n, v), 0.001);
    vec3 F0 = mix(vec3(0.04), baseAlbedo, metal);
    vec3 F = F_Schlick(NoV, F0);

    vec3 envSample = (metal > 0.35 || effRough < 0.32)
      ? traceReflectionBounce(p + geoN * 0.014, traceR, keyDir, fillDir, effRough)
      : sampleEnvTex(traceR, effRough);
    vec3 envSpec = envSample * mix(F, F * baseAlbedo, metal * 0.35);

    vec3 giBounce = vec3(0.085, 0.095, 0.105);
    if (sampleIndex > 0.5) {
      vec3 giDir = sampleCosineHemisphere(geoN, rngB);
      giBounce = traceReflectionBounce(p + geoN * 0.016, giDir, keyDir, fillDir, 0.78) * 0.42;
    }
    vec3 envDiff = (1.0 - metal) * (1.0 - F) * baseAlbedo * giBounce;

    // Dielectric clearcoat glaze with secondary self-reflection
    float clearcoat = smoothstep(0.52, 0.06, rough) * (1.0 - metal * 0.72) * 0.68;
    float coatF = F_Schlick(max(dot(geoN, v), 0.001), vec3(0.04)).r * clearcoat;
    vec3 coatBounce = clearcoat > 0.18
      ? traceReflectionBounce(p + geoN * 0.014, reflect(rd, geoN), keyDir, fillDir, 0.04)
      : sampleEnvTex(reflect(rd, geoN), 0.04);
    vec3 coatSpec = coatBounce * coatF;

    col = (direct + sss + envDiff) * ao + (envSpec + coatSpec) * mix(0.48, 1.0, ao);
  } else if (transparentBg < 0.5 && rd.y < -0.002 && ro.y > -1.24) {
    float tFloor = (-1.24 - ro.y) / rd.y;
    if (tFloor > 0.0 && tFloor < 12.0) {
      vec3 fp = ro + rd * tFloor;
      float r2 = dot(fp.xz, fp.xz);
      float stageFade = exp(-r2 * 0.28);
      if (stageFade > 0.015) {
        float floorSh = r2 < 2.4 ? calcSoftShadow(fp + vec3(0.0, 0.015, 0.0), keyDir, 0.03, 3.4, 6.0) : 1.0;
        vec3 floorCol = vec3(0.045, 0.054, 0.052) * (0.42 + 0.58 * floorSh);
        if (sampleIndex > 0.5 && r2 < 2.6) {
          vec3 floorRef = traceReflectionBounce(fp + vec3(0.0, 0.015, 0.0), sampleCone(reflect(rd, vec3(0.0, 1.0, 0.0)), rngB, 0.14), keyDir, fillDir, 0.35);
          floorCol += floorRef * 0.075 * floorSh;
        }
        col = mix(bg, floorCol, stageFade * 0.88);
      }
    }
  }

  col = acesFilm(col);
  col = pow(col, vec3(1.0 / 2.2));

  if (reveal > 0.001) {
    vec2 st = gl_FragCoord.xy / res;
    vec2 picUv = coverUv(st, res, texRes);
    vec3 pic = texture(picture, picUv).rgb;
    float mask = smoothstep(0.0, 0.35, reveal - length((st - 0.5) * vec2(1.0, 0.8)) * 0.45);
    col = mix(col, pic, mask);
  }

  float outAlpha = transparentBg > 0.5 ? (hit ? 1.0 : 0.0) : 1.0;
  frag = vec4(col, outAlpha);
}`;
}

export const LivingCanvas = forwardRef<LivingCanvasHandle, LivingCanvasProps>(
  function LivingCanvas({ targetScene, paused, revealedImage, onCameraInteract, onShaderError }, ref) {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const [contextError, setContextError] = useState<string | null>(null);

    const targetRef = useRef<SceneParams>(targetScene);
    const pausedRef = useRef<boolean>(paused);
    const revealedRef = useRef<string | null>(revealedImage);
    const onShaderErrorRef = useRef(onShaderError);

    const cameraTargetRef = useRef({ yaw: 0, pitch: 0.14, zoom: 1.0 });
    const cameraCurrentRef = useRef({ yaw: 0, pitch: 0.14, zoom: 1.0 });
    const dragRef = useRef<{ active: boolean; x: number; y: number }>({ active: false, x: 0, y: 0 });
    const turntableAngleRef = useRef<number>(0);
    const recordingActiveRef = useRef<boolean>(false);
    const renderFrameRef = useRef<((forceRetina?: boolean, transparent?: boolean, targetLongEdge?: number) => void) | null>(null);
    const bakeVoxelStlRef = useRef<(() => Uint8Array | null) | null>(null);

    useEffect(() => {
      targetRef.current = targetScene;
      if (targetScene.mode === '2d') {
        cameraTargetRef.current = { yaw: 0, pitch: 0, zoom: 1.15 };
      }
    }, [targetScene]);

    useEffect(() => {
      pausedRef.current = paused;
    }, [paused]);

    useEffect(() => {
      revealedRef.current = revealedImage;
    }, [revealedImage]);

    useEffect(() => {
      onShaderErrorRef.current = onShaderError;
    }, [onShaderError]);

    useImperativeHandle(ref, () => ({
      resetCamera() {
        cameraTargetRef.current = { yaw: 0, pitch: 0.14, zoom: 1.0 };
      },
      captureSnapshot(maxSize = 512, options?: SnapshotOptions): string | null {
        const canvas = canvasRef.current;
        if (!canvas || !renderFrameRef.current) return null;
        const transparent = Boolean(options?.transparent);
        const targetLongEdge = options?.targetLongEdge;
        renderFrameRef.current(true, transparent, targetLongEdge);
        try {
          let result: string;
          if (maxSize && !targetLongEdge && (canvas.width > maxSize || canvas.height > maxSize)) {
            const scale = Math.min(maxSize / canvas.width, maxSize / canvas.height);
            const offscreen = document.createElement('canvas');
            offscreen.width = Math.max(1, Math.round(canvas.width * scale));
            offscreen.height = Math.max(1, Math.round(canvas.height * scale));
            const ctx = offscreen.getContext('2d');
            if (ctx) {
              ctx.drawImage(canvas, 0, 0, offscreen.width, offscreen.height);
              result = offscreen.toDataURL('image/png');
            } else {
              result = canvas.toDataURL('image/png');
            }
          } else {
            result = canvas.toDataURL('image/png');
          }
          return result;
        } catch {
          return null;
        } finally {
          if (transparent || targetLongEdge) {
            renderFrameRef.current(true, false);
          }
        }
      },
      exportStlMesh(): Uint8Array | null {
        return bakeVoxelStlRef.current ? bakeVoxelStlRef.current() : null;
      },
      async recordTurntable(durationMs = 4000): Promise<Blob | null> {
        const canvas = canvasRef.current;
        if (!canvas || typeof MediaRecorder === 'undefined' || typeof canvas.captureStream !== 'function') {
          return null;
        }
        const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
          ? 'video/webm;codecs=vp9'
          : MediaRecorder.isTypeSupported('video/webm')
            ? 'video/webm'
            : '';
        if (!mimeType) return null;

        const stream = canvas.captureStream(30);
        const chunks: BlobPart[] = [];
        const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 6_000_000 });

        return new Promise<Blob | null>((resolve) => {
          let rafRec = 0;
          const startedAt = performance.now();
          recordingActiveRef.current = true;
          turntableAngleRef.current = 0;

          recorder.ondataavailable = (ev) => {
            if (ev.data && ev.data.size > 0) chunks.push(ev.data);
          };
          recorder.onerror = () => {
            cancelAnimationFrame(rafRec);
            recordingActiveRef.current = false;
            turntableAngleRef.current = 0;
            stream.getTracks().forEach((t) => t.stop());
            resolve(null);
          };
          recorder.onstop = () => {
            cancelAnimationFrame(rafRec);
            recordingActiveRef.current = false;
            turntableAngleRef.current = 0;
            stream.getTracks().forEach((t) => t.stop());
            renderFrameRef.current?.(false, false);
            resolve(chunks.length > 0 ? new Blob(chunks, { type: mimeType }) : null);
          };

          const stepAngle = (now: number) => {
            const elapsed = now - startedAt;
            const progress = Math.min(1, elapsed / durationMs);
            turntableAngleRef.current = progress * Math.PI * 2;
            if (progress < 1) {
              rafRec = requestAnimationFrame(stepAngle);
            } else if (recorder.state === 'recording') {
              recorder.stop();
            }
          };

          recorder.start(250);
          rafRec = requestAnimationFrame(stepAngle);
        });
      },
    }));

    useEffect(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;

      let gl: WebGL2RenderingContext | null = null;
      let rafId = 0;
      let disposed = false;

      const state = {
        metal: targetRef.current.metal,
        rough: targetRef.current.rough,
        scale: targetRef.current.scale,
        turbulence: targetRef.current.turbulence,
        color: [...targetRef.current.color] as [number, number, number],
        accent: [...targetRef.current.accent] as [number, number, number],
        light: [...targetRef.current.light] as [number, number, number],
      };

      let activeSdfCode = targetRef.current.sdfCode;
      let lastFailedSdfCode = '';
      let morph = 1.0;

      let reveal = 0;
      let lastAsset: string | null = null;
      let texSize: [number, number] = [1, 1];
      let simTime = 0;
      let lastTime = performance.now();
      let forceNextDraw = true;

      // Progressive studio raytraced accumulation (up to 32 Monte Carlo samples when paused)
      const MAX_PROGRESSIVE_SAMPLES = 32;
      let progressiveCount = 0;
      let accumReadIdx = 0;
      let accumWidth = 0;
      let accumHeight = 0;

      // Adaptive DPR controller targeting smooth 60 FPS during motion & full Retina when paused
      let adaptiveDpr = Math.min(window.devicePixelRatio || 1, 1.2);
      let avgFrameMs = 16.6;

      let program: WebGLProgram | null = null;
      let combineProg: WebGLProgram | null = null;
      let blitProg: WebGLProgram | null = null;
      let vertexBuffer: WebGLBuffer | null = null;
      let pictureTex: WebGLTexture | null = null;
      let envTex: WebGLTexture | null = null;
      let detailTex: WebGLTexture | null = null;
      let sampleTex: WebGLTexture | null = null;
      let sampleFbo: WebGLFramebuffer | null = null;
      let accumTex: [WebGLTexture | null, WebGLTexture | null] = [null, null];
      let accumFbo: [WebGLFramebuffer | null, WebGLFramebuffer | null] = [null, null];
      let uniforms: Record<string, WebGLUniformLocation | null> = {};
      let combineUniforms: {
        prevTex: WebGLUniformLocation | null;
        currTex: WebGLUniformLocation | null;
        weight: WebGLUniformLocation | null;
        posLoc: number;
      } = { prevTex: null, currTex: null, weight: null, posLoc: -1 };
      let blitUniforms: {
        srcTex: WebGLUniformLocation | null;
        posLoc: number;
      } = { srcTex: null, posLoc: -1 };

      const compileRawProgram = (
        context: WebGL2RenderingContext,
        vsSrc: string,
        fsSrc: string
      ): WebGLProgram => {
        const compileShader = (type: number, source: string) => {
          const shader = context.createShader(type);
          if (!shader) throw new Error('Shader creation failed');
          context.shaderSource(shader, source);
          context.compileShader(shader);
          if (!context.getShaderParameter(shader, context.COMPILE_STATUS)) {
            const info = context.getShaderInfoLog(shader) || 'Shader compilation error';
            context.deleteShader(shader);
            throw new Error(info);
          }
          return shader;
        };

        const vs = compileShader(context.VERTEX_SHADER, vsSrc);
        const fs = compileShader(context.FRAGMENT_SHADER, fsSrc);
        const nextProgram = context.createProgram();
        if (!nextProgram) {
          context.deleteShader(vs);
          context.deleteShader(fs);
          throw new Error('Program creation failed');
        }
        context.attachShader(nextProgram, vs);
        context.attachShader(nextProgram, fs);
        context.linkProgram(nextProgram);
        context.deleteShader(vs);
        context.deleteShader(fs);

        if (!context.getProgramParameter(nextProgram, context.LINK_STATUS)) {
          const info = context.getProgramInfoLog(nextProgram) || 'Program link failed';
          context.deleteProgram(nextProgram);
          throw new Error(info);
        }
        return nextProgram;
      };

      const compileProgram = (
        context: WebGL2RenderingContext,
        sdfA: string,
        sdfB: string
      ): { program: WebGLProgram; uniforms: Record<string, WebGLUniformLocation | null> } => {
        const nextProgram = compileRawProgram(context, VERTEX_SHADER, buildFragmentShader(sdfA, sdfB));

        const names = [
          'res',
          'texRes',
          'time',
          'morph',
          'metal',
          'rough',
          'scale',
          'turbulence',
          'yaw',
          'pitch',
          'zoom',
          'tint',
          'accent',
          'light',
          'picture',
          'envMap',
          'detailMap',
          'reveal',
          'transparentBg',
          'jitter',
          'sampleIndex',
        ];
        const nextUniforms: Record<string, WebGLUniformLocation | null> = {};
        for (const name of names) {
          nextUniforms[name] = context.getUniformLocation(nextProgram, name);
        }

        return { program: nextProgram, uniforms: nextUniforms };
      };

      const bindAttributesAndSamplers = (context: WebGL2RenderingContext, prog: WebGLProgram) => {
        context.useProgram(prog);
        context.bindBuffer(context.ARRAY_BUFFER, vertexBuffer);
        const loc = context.getAttribLocation(prog, 'p');
        if (loc >= 0) {
          context.enableVertexAttribArray(loc);
          context.vertexAttribPointer(loc, 2, context.FLOAT, false, 0, 0);
        }

        context.activeTexture(context.TEXTURE0);
        context.bindTexture(context.TEXTURE_2D, pictureTex);
        context.uniform1i(uniforms.picture, 0);

        context.activeTexture(context.TEXTURE1);
        context.bindTexture(context.TEXTURE_2D, envTex);
        context.uniform1i(uniforms.envMap, 1);

        context.activeTexture(context.TEXTURE2);
        context.bindTexture(context.TEXTURE_2D, detailTex);
        context.uniform1i(uniforms.detailMap, 2);
      };

      const releaseAccumTargets = (context: WebGL2RenderingContext) => {
        if (sampleFbo) {
          context.deleteFramebuffer(sampleFbo);
          sampleFbo = null;
        }
        if (sampleTex) {
          context.deleteTexture(sampleTex);
          sampleTex = null;
        }
        for (let i = 0; i < 2; i++) {
          if (accumFbo[i]) {
            context.deleteFramebuffer(accumFbo[i]);
            accumFbo[i] = null;
          }
          if (accumTex[i]) {
            context.deleteTexture(accumTex[i]);
            accumTex[i] = null;
          }
        }
        accumWidth = 0;
        accumHeight = 0;
      };

      const createRenderTarget = (
        context: WebGL2RenderingContext,
        w: number,
        h: number
      ): { tex: WebGLTexture; fbo: WebGLFramebuffer } | null => {
        const tex = context.createTexture();
        const fbo = context.createFramebuffer();
        if (!tex || !fbo) {
          if (tex) context.deleteTexture(tex);
          if (fbo) context.deleteFramebuffer(fbo);
          return null;
        }
        context.bindTexture(context.TEXTURE_2D, tex);
        context.texImage2D(context.TEXTURE_2D, 0, context.RGBA8, w, h, 0, context.RGBA, context.UNSIGNED_BYTE, null);
        context.texParameteri(context.TEXTURE_2D, context.TEXTURE_MIN_FILTER, context.NEAREST);
        context.texParameteri(context.TEXTURE_2D, context.TEXTURE_MAG_FILTER, context.NEAREST);
        context.texParameteri(context.TEXTURE_2D, context.TEXTURE_WRAP_S, context.CLAMP_TO_EDGE);
        context.texParameteri(context.TEXTURE_2D, context.TEXTURE_WRAP_T, context.CLAMP_TO_EDGE);

        context.bindFramebuffer(context.FRAMEBUFFER, fbo);
        context.framebufferTexture2D(context.FRAMEBUFFER, context.COLOR_ATTACHMENT0, context.TEXTURE_2D, tex, 0);
        const status = context.checkFramebufferStatus(context.FRAMEBUFFER);
        context.bindFramebuffer(context.FRAMEBUFFER, null);

        if (status !== context.FRAMEBUFFER_COMPLETE) {
          context.deleteFramebuffer(fbo);
          context.deleteTexture(tex);
          return null;
        }
        return { tex, fbo };
      };

      const ensureAccumTargets = (w: number, h: number): boolean => {
        if (!gl) return false;
        if (
          accumWidth === w &&
          accumHeight === h &&
          sampleFbo &&
          sampleTex &&
          accumFbo[0] &&
          accumFbo[1] &&
          accumTex[0] &&
          accumTex[1]
        ) {
          return true;
        }

        releaseAccumTargets(gl);
        const sample = createRenderTarget(gl, w, h);
        const acc0 = createRenderTarget(gl, w, h);
        const acc1 = createRenderTarget(gl, w, h);
        if (!sample || !acc0 || !acc1) {
          if (sample) {
            gl.deleteFramebuffer(sample.fbo);
            gl.deleteTexture(sample.tex);
          }
          if (acc0) {
            gl.deleteFramebuffer(acc0.fbo);
            gl.deleteTexture(acc0.tex);
          }
          if (acc1) {
            gl.deleteFramebuffer(acc1.fbo);
            gl.deleteTexture(acc1.tex);
          }
          return false;
        }

        sampleTex = sample.tex;
        sampleFbo = sample.fbo;
        accumTex = [acc0.tex, acc1.tex];
        accumFbo = [acc0.fbo, acc1.fbo];
        accumWidth = w;
        accumHeight = h;
        return true;
      };

      const initWebGL = (): boolean => {
        gl = canvas.getContext('webgl2', {
          alpha: true,
          premultipliedAlpha: false,
          antialias: false,
          powerPreference: 'high-performance',
        });
        if (!gl) {
          setContextError('WebGL 2 is unavailable in this browser.');
          return false;
        }
        setContextError(null);

        try {
          sampleTex = null;
          sampleFbo = null;
          accumTex = [null, null];
          accumFbo = [null, null];
          accumWidth = 0;
          accumHeight = 0;
          accumReadIdx = 0;
          progressiveCount = 0;
          gl.disable(gl.BLEND);
          vertexBuffer = gl.createBuffer();
          gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
          gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);

          gl.activeTexture(gl.TEXTURE0);
          pictureTex = gl.createTexture();
          gl.bindTexture(gl.TEXTURE_2D, pictureTex);
          gl.texImage2D(
            gl.TEXTURE_2D,
            0,
            gl.RGBA,
            1,
            1,
            0,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            new Uint8Array([14, 17, 16, 255])
          );
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

          gl.activeTexture(gl.TEXTURE1);
          envTex = createStudioEnvTexture(gl);

          gl.activeTexture(gl.TEXTURE2);
          detailTex = createMicroDetailTexture(gl);

          combineProg = compileRawProgram(gl, BLIT_VERTEX_SHADER, ACCUM_COMBINE_FRAGMENT);
          combineUniforms = {
            prevTex: gl.getUniformLocation(combineProg, 'prevTex'),
            currTex: gl.getUniformLocation(combineProg, 'currTex'),
            weight: gl.getUniformLocation(combineProg, 'weight'),
            posLoc: gl.getAttribLocation(combineProg, 'p'),
          };

          blitProg = compileRawProgram(gl, BLIT_VERTEX_SHADER, BLIT_FRAGMENT);
          blitUniforms = {
            srcTex: gl.getUniformLocation(blitProg, 'srcTex'),
            posLoc: gl.getAttribLocation(blitProg, 'p'),
          };

          const compiled = compileProgram(gl, activeSdfCode, activeSdfCode);
          program = compiled.program;
          uniforms = compiled.uniforms;
          bindAttributesAndSamplers(gl, program);
          progressiveCount = 0;
          return true;
        } catch (err) {
          console.error(err);
          setContextError('Unable to initialize the 3D WebGL2 canvas.');
          return false;
        }
      };

      const trySwapSdf = (nextSdfCode: string) => {
        if (!gl || !nextSdfCode || nextSdfCode === activeSdfCode || nextSdfCode === lastFailedSdfCode) return;

        try {
          const compiled = compileProgram(gl, activeSdfCode, nextSdfCode);
          if (program) {
            gl.deleteProgram(program);
          }
          program = compiled.program;
          uniforms = compiled.uniforms;
          bindAttributesAndSamplers(gl, program);
          activeSdfCode = nextSdfCode;
          lastFailedSdfCode = '';
          morph = 0.0;
          progressiveCount = 0;
        } catch (err) {
          lastFailedSdfCode = nextSdfCode;
          const errorLog = err instanceof Error ? err.message : 'Shader compilation failed';
          console.warn('Dynamic SDF compilation failed:', errorLog);
          onShaderErrorRef.current?.(nextSdfCode, errorLog);
        }
      };

      const renderOnce = (
        dt: number,
        forceRetina = false,
        transparentBg = false,
        targetLongEdge?: number
      ) => {
        if (!gl || !program || gl.isContextLost()) return;

        const target = targetRef.current;
        if (target.sdfCode !== activeSdfCode) {
          trySwapSdf(target.sdfCode);
        }

        if ((target.mode === 'image' || target.mode === '2d') && !forceRetina && !transparentBg && !targetLongEdge) {
          return;
        }

        if (!pausedRef.current) {
          simTime += dt;
        }

        morph = Math.min(1.0, morph + dt * 0.95);

        const winW = Math.max(window.innerWidth, 1);
        const winH = Math.max(window.innerHeight, 1);
        const maxDeviceDpr = window.devicePixelRatio || 1;
        let width: number;
        let height: number;

        if (targetLongEdge && targetLongEdge > 0) {
          const maxRb = Number(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) || 4096);
          const capped = Math.min(targetLongEdge, maxRb);
          const scaleFactor = capped / Math.max(winW, winH);
          width = Math.max(1, Math.round(winW * scaleFactor));
          height = Math.max(1, Math.round(winH * scaleFactor));
        } else {
          let dpr: number;
          if (forceRetina || pausedRef.current) {
            dpr = Math.min(maxDeviceDpr, 1.85, 1600 / winH);
          } else {
            if (avgFrameMs > 23 && adaptiveDpr > 0.85) {
              adaptiveDpr = Math.max(0.85, adaptiveDpr - 0.02);
            } else if (avgFrameMs < 17.5 && adaptiveDpr < Math.min(maxDeviceDpr, 1.4)) {
              adaptiveDpr = Math.min(Math.min(maxDeviceDpr, 1.4), adaptiveDpr + 0.01);
            }
            dpr = Math.min(adaptiveDpr, 1080 / winH);
          }
          width = Math.max(1, Math.round(winW * dpr));
          height = Math.max(1, Math.round(winH * dpr));
        }

        const prevWidth = canvas.width;
        const prevHeight = canvas.height;
        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width;
          canvas.height = height;
          gl.viewport(0, 0, width, height);
        }
        const sizeChanged = prevWidth !== width || prevHeight !== height;

        const lerpRate = pausedRef.current ? Math.min(1, dt * 8.0) : Math.min(1, dt * 2.6);

        const maxStateDiff = Math.max(
          Math.abs(target.metal - state.metal),
          Math.abs(target.rough - state.rough),
          Math.abs(target.scale - state.scale),
          Math.abs(target.turbulence - state.turbulence),
          Math.abs(target.color[0] - state.color[0]),
          Math.abs(target.color[1] - state.color[1]),
          Math.abs(target.color[2] - state.color[2]),
          Math.abs(target.accent[0] - state.accent[0]),
          Math.abs(target.accent[1] - state.accent[1]),
          Math.abs(target.accent[2] - state.accent[2]),
          Math.abs(target.light[0] - state.light[0]),
          Math.abs(target.light[1] - state.light[1]),
          Math.abs(target.light[2] - state.light[2])
        );

        state.metal += (target.metal - state.metal) * lerpRate;
        state.rough += (target.rough - state.rough) * lerpRate;
        state.scale += (target.scale - state.scale) * lerpRate;
        state.turbulence += (target.turbulence - state.turbulence) * lerpRate;
        state.color = [
          state.color[0] + (target.color[0] - state.color[0]) * lerpRate,
          state.color[1] + (target.color[1] - state.color[1]) * lerpRate,
          state.color[2] + (target.color[2] - state.color[2]) * lerpRate,
        ];
        state.accent = [
          state.accent[0] + (target.accent[0] - state.accent[0]) * lerpRate,
          state.accent[1] + (target.accent[1] - state.accent[1]) * lerpRate,
          state.accent[2] + (target.accent[2] - state.accent[2]) * lerpRate,
        ];
        state.light = [
          state.light[0] + (target.light[0] - state.light[0]) * lerpRate,
          state.light[1] + (target.light[1] - state.light[1]) * lerpRate,
          state.light[2] + (target.light[2] - state.light[2]) * lerpRate,
        ];

        const camDiff = Math.max(
          Math.abs(cameraTargetRef.current.yaw - cameraCurrentRef.current.yaw),
          Math.abs(cameraTargetRef.current.pitch - cameraCurrentRef.current.pitch),
          Math.abs(cameraTargetRef.current.zoom - cameraCurrentRef.current.zoom)
        );
        const camLerp = Math.min(1, dt * 7.5);
        cameraCurrentRef.current.yaw += (cameraTargetRef.current.yaw - cameraCurrentRef.current.yaw) * camLerp;
        cameraCurrentRef.current.pitch += (cameraTargetRef.current.pitch - cameraCurrentRef.current.pitch) * camLerp;
        cameraCurrentRef.current.zoom += (cameraTargetRef.current.zoom - cameraCurrentRef.current.zoom) * camLerp;

        const currentAsset = isSafeImageDataUrl(revealedRef.current) ? revealedRef.current : null;
        if (currentAsset !== lastAsset) {
          lastAsset = currentAsset;
          forceNextDraw = true;
          if (currentAsset) {
            const img = new Image();
            img.onload = () => {
              if (!gl || gl.isContextLost() || revealedRef.current !== currentAsset) return;
              texSize = [img.naturalWidth || 1, img.naturalHeight || 1];
              gl.activeTexture(gl.TEXTURE0);
              gl.bindTexture(gl.TEXTURE_2D, pictureTex);
              gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
              gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
              gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
              forceNextDraw = true;
            };
            img.src = currentAsset;
          }
        }

        const revealTarget = currentAsset ? 1 : 0;
        const revealDiff = Math.abs(revealTarget - reveal);
        reveal += (revealTarget - reveal) * Math.min(1, dt * 2.2);

        const isSettled =
          morph >= 0.9999 &&
          maxStateDiff < 0.0003 &&
          camDiff < 0.0003 &&
          revealDiff < 0.0005;

        const isExportPass = transparentBg || Boolean(targetLongEdge && targetLongEdge > 0);
        const shouldResetAccum =
          !pausedRef.current ||
          !isSettled ||
          sizeChanged ||
          forceRetina ||
          forceNextDraw ||
          recordingActiveRef.current ||
          isExportPass;

        if (shouldResetAccum) {
          progressiveCount = 0;
        }

        if (
          !isExportPass &&
          pausedRef.current &&
          isSettled &&
          !sizeChanged &&
          !forceRetina &&
          !forceNextDraw &&
          !recordingActiveRef.current &&
          progressiveCount >= MAX_PROGRESSIVE_SAMPLES
        ) {
          return;
        }
        forceNextDraw = false;

        const drawScenePass = (
          fbo: WebGLFramebuffer | null,
          jx: number,
          jy: number,
          sIdx: number
        ) => {
          if (!gl || !program) return;
          gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
          gl.viewport(0, 0, width, height);
          bindAttributesAndSamplers(gl, program);
          gl.uniform2f(uniforms.res, width, height);
          gl.uniform2f(uniforms.texRes, texSize[0], texSize[1]);
          gl.uniform1f(uniforms.time, simTime);
          gl.uniform1f(uniforms.morph, morph);
          gl.uniform1f(uniforms.metal, state.metal);
          gl.uniform1f(uniforms.rough, state.rough);
          gl.uniform1f(uniforms.scale, state.scale);
          gl.uniform1f(uniforms.turbulence, state.turbulence);
          gl.uniform1f(uniforms.yaw, cameraCurrentRef.current.yaw + turntableAngleRef.current);
          gl.uniform1f(uniforms.pitch, cameraCurrentRef.current.pitch);
          gl.uniform1f(uniforms.zoom, cameraCurrentRef.current.zoom);
          gl.uniform3fv(uniforms.tint, state.color);
          gl.uniform3fv(uniforms.accent, state.accent);
          gl.uniform3fv(uniforms.light, state.light);
          gl.uniform1f(uniforms.reveal, transparentBg ? 0 : reveal);
          gl.uniform1f(uniforms.transparentBg, transparentBg ? 1 : 0);
          gl.uniform2f(uniforms.jitter, jx, jy);
          gl.uniform1f(uniforms.sampleIndex, sIdx);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
        };

        const runCombinePass = (
          prevTexture: WebGLTexture,
          currTexture: WebGLTexture,
          dstFbo: WebGLFramebuffer,
          weight: number
        ) => {
          if (!gl || !combineProg) return;
          gl.bindFramebuffer(gl.FRAMEBUFFER, dstFbo);
          gl.viewport(0, 0, width, height);
          gl.useProgram(combineProg);
          gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
          if (combineUniforms.posLoc >= 0) {
            gl.enableVertexAttribArray(combineUniforms.posLoc);
            gl.vertexAttribPointer(combineUniforms.posLoc, 2, gl.FLOAT, false, 0, 0);
          }
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, prevTexture);
          gl.uniform1i(combineUniforms.prevTex, 0);
          gl.activeTexture(gl.TEXTURE1);
          gl.bindTexture(gl.TEXTURE_2D, currTexture);
          gl.uniform1i(combineUniforms.currTex, 1);
          gl.uniform1f(combineUniforms.weight, weight);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
        };

        const runBlitPass = (srcTexture: WebGLTexture) => {
          if (!gl || !blitProg) return;
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          gl.viewport(0, 0, width, height);
          gl.useProgram(blitProg);
          gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
          if (blitUniforms.posLoc >= 0) {
            gl.enableVertexAttribArray(blitUniforms.posLoc);
            gl.vertexAttribPointer(blitUniforms.posLoc, 2, gl.FLOAT, false, 0, 0);
          }
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, srcTexture);
          gl.uniform1i(blitUniforms.srcTex, 0);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
        };

        if (isExportPass && combineProg && blitProg && ensureAccumTargets(width, height) && sampleFbo && sampleTex && accumTex[0] && accumTex[1] && accumFbo[0] && accumFbo[1]) {
          const exportSamples = targetLongEdge && targetLongEdge > 2200 ? 6 : 8;
          let readIdx = 0;
          for (let s = 1; s <= exportSamples; s++) {
            const jx = halton(s, 2) - 0.5;
            const jy = halton(s, 3) - 0.5;
            drawScenePass(sampleFbo, jx, jy, s);
            const writeIdx = 1 - readIdx;
            runCombinePass(accumTex[readIdx]!, sampleTex, accumFbo[writeIdx]!, 1.0 / s);
            readIdx = writeIdx;
          }
          runBlitPass(accumTex[readIdx]!);
          progressiveCount = 0;
        } else if (
          !isExportPass &&
          pausedRef.current &&
          isSettled &&
          !recordingActiveRef.current &&
          combineProg &&
          blitProg &&
          ensureAccumTargets(width, height) &&
          sampleFbo &&
          sampleTex &&
          accumTex[0] &&
          accumTex[1] &&
          accumFbo[0] &&
          accumFbo[1]
        ) {
          const sampleNum = progressiveCount + 1;
          const jx = halton(sampleNum, 2) - 0.5;
          const jy = halton(sampleNum, 3) - 0.5;
          drawScenePass(sampleFbo, jx, jy, sampleNum);
          const writeIdx = 1 - accumReadIdx;
          runCombinePass(accumTex[accumReadIdx]!, sampleTex, accumFbo[writeIdx]!, 1.0 / sampleNum);
          runBlitPass(accumTex[writeIdx]!);
          accumReadIdx = writeIdx;
          progressiveCount = sampleNum;
        } else {
          drawScenePass(null, 0, 0, 0);
          if (pausedRef.current && isSettled && !recordingActiveRef.current) {
            progressiveCount = MAX_PROGRESSIVE_SAMPLES;
          }
        }
      };

      renderFrameRef.current = (forceRetina = false, transparent = false, targetLongEdge?: number) =>
        renderOnce(0.016, forceRetina, transparent, targetLongEdge);

      bakeVoxelStlRef.current = (): Uint8Array | null => {
        if (!gl || !program || gl.isContextLost()) return null;
        const gridSize = 64;
        const texSizePx = 512;

        let bakeTex: WebGLTexture | null = null;
        let fbo: WebGLFramebuffer | null = null;
        let bakeVs: WebGLShader | null = null;
        let bakeFs: WebGLShader | null = null;
        let bakeProg: WebGLProgram | null = null;

        try {
          bakeVs = gl.createShader(gl.VERTEX_SHADER);
          bakeFs = gl.createShader(gl.FRAGMENT_SHADER);
          if (!bakeVs || !bakeFs) return null;

          gl.shaderSource(bakeVs, VERTEX_SHADER);
          gl.compileShader(bakeVs);
          if (!gl.getShaderParameter(bakeVs, gl.COMPILE_STATUS)) return null;

          gl.shaderSource(bakeFs, buildVoxelBakeShader(activeSdfCode));
          gl.compileShader(bakeFs);
          if (!gl.getShaderParameter(bakeFs, gl.COMPILE_STATUS)) return null;

          bakeProg = gl.createProgram();
          if (!bakeProg) return null;
          gl.attachShader(bakeProg, bakeVs);
          gl.attachShader(bakeProg, bakeFs);
          gl.linkProgram(bakeProg);
          if (!gl.getProgramParameter(bakeProg, gl.LINK_STATUS)) return null;

          bakeTex = gl.createTexture();
          gl.bindTexture(gl.TEXTURE_2D, bakeTex);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, texSizePx, texSizePx, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);

          fbo = gl.createFramebuffer();
          gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
          gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, bakeTex, 0);

          gl.viewport(0, 0, texSizePx, texSizePx);
          gl.useProgram(bakeProg);
          gl.bindBuffer(gl.ARRAY_BUFFER, vertexBuffer);
          const posLoc = gl.getAttribLocation(bakeProg, 'p');
          if (posLoc >= 0) {
            gl.enableVertexAttribArray(posLoc);
            gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);
          }
          gl.uniform1f(gl.getUniformLocation(bakeProg, 'time'), simTime);
          gl.uniform1f(gl.getUniformLocation(bakeProg, 'turbulence'), state.turbulence);
          gl.drawArrays(gl.TRIANGLES, 0, 3);

          const pixels = new Uint8Array(texSizePx * texSizePx * 4);
          gl.readPixels(0, 0, texSizePx, texSizePx, gl.RGBA, gl.UNSIGNED_BYTE, pixels);

          const grid = new Float32Array(gridSize * gridSize * gridSize);
          for (let vz = 0; vz < gridSize; vz++) {
            const tileX = (vz & 7) * gridSize;
            const tileY = (vz >> 3) * gridSize;
            for (let vy = 0; vy < gridSize; vy++) {
              const py = tileY + vy;
              for (let vx = 0; vx < gridSize; vx++) {
                const px = tileX + vx;
                const pIdx = (py * texSizePx + px) * 4;
                const q = pixels[pIdx] * 256 + pixels[pIdx + 1];
                const norm = q / 65535.0;
                grid[vz * gridSize * gridSize + vy * gridSize + vx] = (norm - 0.5) * 2.0;
              }
            }
          }

          return extractBinaryStlFromGrid(grid, gridSize, 1.42);
        } catch {
          return null;
        } finally {
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          gl.viewport(0, 0, canvas.width, canvas.height);
          if (bakeProg) gl.deleteProgram(bakeProg);
          if (bakeVs) gl.deleteShader(bakeVs);
          if (bakeFs) gl.deleteShader(bakeFs);
          if (fbo) gl.deleteFramebuffer(fbo);
          if (bakeTex) gl.deleteTexture(bakeTex);
          bindAttributesAndSamplers(gl, program);
        }
      };

      const loop = (now: number) => {
        if (disposed) return;
        const rawMs = now - lastTime;
        avgFrameMs = avgFrameMs * 0.9 + Math.min(rawMs, 60) * 0.1;
        const dt = Math.min(rawMs / 1000, 0.05);
        lastTime = now;
        renderOnce(dt, false);
        rafId = requestAnimationFrame(loop);
      };

      const onContextLost = (e: Event) => {
        e.preventDefault();
        cancelAnimationFrame(rafId);
        setContextError('Graphics context paused. Restoring surface…');
      };

      const onContextRestored = () => {
        if (initWebGL()) {
          lastTime = performance.now();
          rafId = requestAnimationFrame(loop);
        }
      };

      canvas.addEventListener('webglcontextlost', onContextLost);
      canvas.addEventListener('webglcontextrestored', onContextRestored);

      if (initWebGL()) {
        rafId = requestAnimationFrame(loop);
      }

      return () => {
        disposed = true;
        cancelAnimationFrame(rafId);
        canvas.removeEventListener('webglcontextlost', onContextLost);
        canvas.removeEventListener('webglcontextrestored', onContextRestored);
        if (gl) {
          releaseAccumTargets(gl);
          if (program) gl.deleteProgram(program);
          if (combineProg) gl.deleteProgram(combineProg);
          if (blitProg) gl.deleteProgram(blitProg);
          if (vertexBuffer) gl.deleteBuffer(vertexBuffer);
          if (pictureTex) gl.deleteTexture(pictureTex);
          if (envTex) gl.deleteTexture(envTex);
          if (detailTex) gl.deleteTexture(detailTex);
        }
      };
    }, []);

    const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (e.button !== 0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      dragRef.current = { active: true, x: e.clientX, y: e.clientY };
      onCameraInteract?.();
    };

    const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (!dragRef.current.active) return;
      const dx = e.clientX - dragRef.current.x;
      const dy = e.clientY - dragRef.current.y;
      dragRef.current.x = e.clientX;
      dragRef.current.y = e.clientY;
      cameraTargetRef.current.yaw += dx * 0.0075;
      cameraTargetRef.current.pitch = Math.max(
        -1.05,
        Math.min(1.05, cameraTargetRef.current.pitch + dy * 0.006)
      );
    };

    const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (!dragRef.current.active) return;
      dragRef.current.active = false;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    };

    const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
      const next = cameraTargetRef.current.zoom - e.deltaY * 0.0012;
      cameraTargetRef.current.zoom = Math.max(0.68, Math.min(1.6, next));
      onCameraInteract?.();
    };

    const handleDoubleClick = () => {
      cameraTargetRef.current = { yaw: 0, pitch: 0.14, zoom: 1.0 };
    };

    return (
      <div className="fixed inset-0 overflow-hidden bg-[#0c0f0e]">
        <canvas
          ref={canvasRef}
          aria-label="Interactive procedural three-dimensional sculpture canvas"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onWheel={handleWheel}
          onDoubleClick={handleDoubleClick}
          className="block h-full w-full touch-none"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none fixed inset-0 bg-[radial-gradient(ellipse_at_50%_42%,transparent_40%,rgba(7,9,9,0.52)_100%)]"
        />
        {contextError && (
          <div className="fixed inset-0 z-20 flex items-center justify-center bg-[#0d100f]/95 px-6 text-center">
            <div className="max-w-md border border-white/10 bg-[#151918] p-8">
              <div className="mx-auto mb-5 h-20 w-20 rounded-full bg-gradient-to-tr from-[#2c3834] via-[#748a82] to-[#d9e2dd] opacity-85" />
              <h2 className="font-display text-xl font-semibold text-[#eef1ef]">
                WebGL 2 Canvas Unavailable
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-[#a8b0ac]">
                {contextError} Enable hardware acceleration or open in a WebGL 2 compatible browser to interact with the live 3D sculpture.
              </p>
            </div>
          </div>
        )}
      </div>
    );
  }
);
