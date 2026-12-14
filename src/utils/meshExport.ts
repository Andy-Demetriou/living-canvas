/**
 * Converts a 3D Signed Distance Field voxel grid (sampled by the GPU)
 * into a watertight binary STL mesh via Kuhn 6-tetrahedra decomposition.
 */

const TETRAHEDRA: ReadonlyArray<readonly [number, number, number, number]> = [
  [0, 5, 1, 6],
  [0, 1, 2, 6],
  [0, 2, 3, 6],
  [0, 3, 7, 6],
  [0, 7, 4, 6],
  [0, 4, 5, 6],
];

const CORNER_OFFSETS: ReadonlyArray<readonly [number, number, number]> = [
  [0, 0, 0], // 0
  [1, 0, 0], // 1
  [1, 1, 0], // 2
  [0, 1, 0], // 3
  [0, 0, 1], // 4
  [1, 0, 1], // 5
  [1, 1, 1], // 6
  [0, 1, 1], // 7
];

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

function interpEdge(p1: Vec3, p2: Vec3, v1: number, v2: number): Vec3 {
  const denom = v1 - v2;
  const t = Math.abs(denom) < 1e-6 ? 0.5 : Math.max(0, Math.min(1, v1 / denom));
  return {
    x: p1.x + (p2.x - p1.x) * t,
    y: p1.y + (p2.y - p1.y) * t,
    z: p1.z + (p2.z - p1.z) * t,
  };
}

function pushOrientedTriangle(
  tris: number[],
  a: Vec3,
  b: Vec3,
  c: Vec3,
  outwardHint: Vec3
) {
  const ux = b.x - a.x;
  const uy = b.y - a.y;
  const uz = b.z - a.z;
  const vx = c.x - a.x;
  const vy = c.y - a.y;
  const vz = c.z - a.z;

  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;

  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-8) return;

  const dot = nx * outwardHint.x + ny * outwardHint.y + nz * outwardHint.z;
  if (dot >= 0) {
    tris.push(nx / len, ny / len, nz / len, a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
  } else {
    tris.push(-nx / len, -ny / len, -nz / len, a.x, a.y, a.z, c.x, c.y, c.z, b.x, b.y, b.z);
  }
}

export function extractBinaryStlFromGrid(
  grid: Float32Array,
  gridSize: number,
  boundsRadius: number
): Uint8Array {
  const tris: number[] = [];
  const step = (boundsRadius * 2) / (gridSize - 1);
  const strideZ = gridSize * gridSize;

  const cornerPos: Vec3[] = new Array(8);
  const cornerVal = new Float32Array(8);

  for (let z = 0; z < gridSize - 1; z++) {
    const zPos = -boundsRadius + z * step;
    for (let y = 0; y < gridSize - 1; y++) {
      const yPos = -boundsRadius + y * step;
      for (let x = 0; x < gridSize - 1; x++) {
        const xPos = -boundsRadius + x * step;

        let minV = Infinity;
        let maxV = -Infinity;
        for (let c = 0; c < 8; c++) {
          const [ox, oy, oz] = CORNER_OFFSETS[c];
          const v = grid[(z + oz) * strideZ + (y + oy) * gridSize + (x + ox)];
          cornerVal[c] = v;
          if (v < minV) minV = v;
          if (v > maxV) maxV = v;
        }

        if (minV >= 0 || maxV < 0) continue;

        for (let c = 0; c < 8; c++) {
          const [ox, oy, oz] = CORNER_OFFSETS[c];
          cornerPos[c] = {
            x: xPos + ox * step,
            y: yPos + oy * step,
            z: zPos + oz * step,
          };
        }

        for (let t = 0; t < 6; t++) {
          const tet = TETRAHEDRA[t];
          const inside: number[] = [];
          const outside: number[] = [];

          for (let k = 0; k < 4; k++) {
            const idx = tet[k];
            if (cornerVal[idx] < 0) inside.push(idx);
            else outside.push(idx);
          }

          if (inside.length === 0 || inside.length === 4) continue;

          if (inside.length === 1) {
            const i0 = inside[0];
            const [o0, o1, o2] = outside;
            const p0 = interpEdge(cornerPos[i0], cornerPos[o0], cornerVal[i0], cornerVal[o0]);
            const p1 = interpEdge(cornerPos[i0], cornerPos[o1], cornerVal[i0], cornerVal[o1]);
            const p2 = interpEdge(cornerPos[i0], cornerPos[o2], cornerVal[i0], cornerVal[o2]);
            const hint = {
              x: cornerPos[o0].x + cornerPos[o1].x + cornerPos[o2].x - 3 * cornerPos[i0].x,
              y: cornerPos[o0].y + cornerPos[o1].y + cornerPos[o2].y - 3 * cornerPos[i0].y,
              z: cornerPos[o0].z + cornerPos[o1].z + cornerPos[o2].z - 3 * cornerPos[i0].z,
            };
            pushOrientedTriangle(tris, p0, p1, p2, hint);
          } else if (inside.length === 3) {
            const o0 = outside[0];
            const [i0, i1, i2] = inside;
            const p0 = interpEdge(cornerPos[o0], cornerPos[i0], cornerVal[o0], cornerVal[i0]);
            const p1 = interpEdge(cornerPos[o0], cornerPos[i1], cornerVal[o0], cornerVal[i1]);
            const p2 = interpEdge(cornerPos[o0], cornerPos[i2], cornerVal[o0], cornerVal[i2]);
            const hint = {
              x: 3 * cornerPos[o0].x - (cornerPos[i0].x + cornerPos[i1].x + cornerPos[i2].x),
              y: 3 * cornerPos[o0].y - (cornerPos[i0].y + cornerPos[i1].y + cornerPos[i2].y),
              z: 3 * cornerPos[o0].z - (cornerPos[i0].z + cornerPos[i1].z + cornerPos[i2].z),
            };
            pushOrientedTriangle(tris, p0, p1, p2, hint);
          } else {
            const [i0, i1] = inside;
            const [o0, o1] = outside;
            const p00 = interpEdge(cornerPos[i0], cornerPos[o0], cornerVal[i0], cornerVal[o0]);
            const p01 = interpEdge(cornerPos[i0], cornerPos[o1], cornerVal[i0], cornerVal[o1]);
            const p11 = interpEdge(cornerPos[i1], cornerPos[o1], cornerVal[i1], cornerVal[o1]);
            const p10 = interpEdge(cornerPos[i1], cornerPos[o0], cornerVal[i1], cornerVal[o0]);
            const hint = {
              x: (cornerPos[o0].x + cornerPos[o1].x) - (cornerPos[i0].x + cornerPos[i1].x),
              y: (cornerPos[o0].y + cornerPos[o1].y) - (cornerPos[i0].y + cornerPos[i1].y),
              z: (cornerPos[o0].z + cornerPos[o1].z) - (cornerPos[i0].z + cornerPos[i1].z),
            };
            pushOrientedTriangle(tris, p00, p01, p11, hint);
            pushOrientedTriangle(tris, p00, p11, p10, hint);
          }
        }
      }
    }
  }

  const triCount = tris.length / 12;
  const buffer = new ArrayBuffer(84 + triCount * 50);
  const view = new DataView(buffer);

  const header = 'Living Canvas Binary STL';
  for (let i = 0; i < header.length; i++) {
    view.setUint8(i, header.charCodeAt(i));
  }
  view.setUint32(80, triCount, true);

  let offset = 84;
  for (let i = 0; i < triCount; i++) {
    const base = i * 12;
    for (let j = 0; j < 12; j++) {
      view.setFloat32(offset + j * 4, tris[base + j], true);
    }
    view.setUint16(offset + 48, 0, true);
    offset += 50;
  }

  return new Uint8Array(buffer);
}
