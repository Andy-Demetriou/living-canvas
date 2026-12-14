export type SceneMode = '3d' | '2d' | 'image';
export type SurfacePreference = 'auto' | '3d' | 'image' | '2d';
export type AspectRatioOption = '1:1' | '4:3' | '3:2' | '16:9' | '3:4' | '9:16';

export interface SceneParams {
  shape: number;
  metal: number;
  rough: number;
  scale: number;
  turbulence: number;
  color: [number, number, number];
  accent: [number, number, number];
  light: [number, number, number];
  sdfCode: string;
  mode?: SceneMode;
  surfaceHtml?: string;
  imageDataUrl?: string;
  aspectRatio?: AspectRatioOption;
  textureDataUrl?: string;
}

export interface ScenePreset {
  id: string;
  name: string;
  subtitle: string;
  promptHint: string;
  scene: SceneParams;
}

export interface SavedStudy {
  id: string;
  title: string;
  prompt: string;
  createdAt: string;
  scene: SceneParams;
  thumbnailDataUrl?: string;
}

export interface InterpretResponse {
  title?: string;
  message: string;
  scene?: Partial<SceneParams>;
  revealUploadedImage?: boolean;
  error?: string;
}

export type PlanTier = 'free' | 'pro' | 'agency';

export interface PlanConfig {
  id: PlanTier;
  label: string;
  price: string;
  dailySculptLimit: number | null;
  allows4kTransparent: boolean;
  allowsStlMesh: boolean;
  allowsVideoLoop: boolean;
  whiteLabelEmbed: boolean;
  licenseLabel: string;
}

export const COMMERCIAL_PLANS: Record<PlanTier, PlanConfig> = {
  free: {
    id: 'free',
    label: 'Starter',
    price: '$0',
    dailySculptLimit: 10,
    allows4kTransparent: false,
    allowsStlMesh: false,
    allowsVideoLoop: false,
    whiteLabelEmbed: false,
    licenseLabel: 'Personal',
  },
  pro: {
    id: 'pro',
    label: 'Pro Studio',
    price: '$19/mo',
    dailySculptLimit: null,
    allows4kTransparent: true,
    allowsStlMesh: true,
    allowsVideoLoop: true,
    whiteLabelEmbed: true,
    licenseLabel: 'Commercial',
  },
  agency: {
    id: 'agency',
    label: 'Agency',
    price: '$79/mo',
    dailySculptLimit: null,
    allows4kTransparent: true,
    allowsStlMesh: true,
    allowsVideoLoop: true,
    whiteLabelEmbed: true,
    licenseLabel: 'Client Rights',
  },
};

export const PLANAR_FRAME_SDF = `vec2 frame = vec2(sdRoundBox(p, vec3(1.12, 0.72, 0.03), 0.04), 0.0);
vec2 bezel = vec2(sdRoundBox(p - vec3(0.0, 0.0, 0.025), vec3(1.04, 0.64, 0.015), 0.02), 1.0);
return opSS(frame, bezel, 0.015);`;

export const BUILTIN_SHAPES: Array<{ label: string; shortLabel: string; sdfCode: string }> = [
  {
    label: 'Ethereal Entity',
    shortLabel: 'Ethereal',
    sdfCode: `float drift = t * (0.14 + 0.18 * turb);
vec3 q = p;
q.xz = rot(q.y * 1.35 + drift) * q.xz;
q.xy = rot(0.32 * sin(drift * 1.4 + q.z * 1.5)) * q.xy;
float env = sdEllipsoid(p * vec3(1.12, 0.86, 1.12), vec3(0.76, 0.94, 0.76));
float gyroid = abs(dot(sin(q * 2.75 + drift), cos(q.yzx * 2.35 - drift * 0.8))) - 0.15;
float veil = smax(env, gyroid * 0.13, 0.085);
vec3 r1 = p;
r1.xy = rot(0.62 + drift * 0.7) * r1.xy;
r1.yz = rot(0.44 + 0.22 * sin(drift * 1.3)) * r1.yz;
float ribbonA = abs(sdTorus(r1, vec2(0.74, 0.13))) - 0.022;
float sliceA = abs(r1.y + 0.13 * sin(r1.x * 3.1 - r1.z * 2.6 + drift * 1.6)) - 0.042;
ribbonA = smax(ribbonA, sliceA, 0.024);
vec3 r2 = p;
r2.yz = rot(-0.78 - drift * 0.55) * r2.yz;
float ribbonB = sdTorus(r2, vec2(0.54, 0.026 + 0.012 * sin(r2.x * 4.2 + r2.z * 3.8 - drift * 2.0)));
float core = sdOctahedron(q, 0.20) - 0.03 * (fbm(q * 3.0 + drift) - 0.5);
vec2 form = opSU(vec2(veil, clamp(0.35 + gyroid * 1.6, 0.0, 0.7)), vec2(ribbonA, 0.88), 0.10);
form = opSU(form, vec2(ribbonB, 0.96), 0.055);
return opSU(form, vec2(core, 0.62), 0.075);`,
  },
  {
    label: 'Orbit Ring',
    shortLabel: 'Ring',
    sdfCode: `vec3 p1 = p;
p1.xy = rot(0.35 + sin(t * 0.4) * 0.08 * turb) * p1.xy;
vec2 outer = vec2(sdTorus(p1, vec2(0.84, 0.12)), 0.0);
vec3 notchP = opRepLim(vec3(atan(p1.z, p1.x) * 0.84, length(p1.xz) - 0.84, p1.y), 0.22, vec3(-6.0, 0.0, 0.0), vec3(6.0, 0.0, 0.0));
outer = opSS(outer, vec2(sdBox(notchP, vec3(0.02, 0.06, 0.15)), 0.0), 0.015);
vec3 p2 = p;
p2.yz = rot(0.95 + t * 0.25) * p2.yz;
vec2 inner = vec2(sdTorus(p2, vec2(0.58, 0.075)), 1.0);
vec2 core = vec2(sdOctahedron(p, 0.26) - 0.04, 1.0);
vec2 res = opSU(outer, inner, 0.04);
return opSU(res, core, 0.05);`,
  },
  {
    label: 'Botanical Flower',
    shortLabel: 'Flower',
    sdfCode: `vec2 res = vec2(10.0, 0.0);
for (int i = 0; i < 6; i++) {
  vec3 q = p;
  q.xz = rot(float(i) * 1.0472) * q.xz;
  q.y -= 0.22 * sin(q.x * 2.4 + t * 0.35 * turb) - 0.08 * q.x;
  float rib = 0.014 * sin(q.z * 28.0);
  float d = sdEllipsoid(q - vec3(0.54, 0.02, 0.0), vec3(0.58, 0.10, 0.24)) + rib;
  res = opSU(res, vec2(d, 0.0), 0.10);
}
for (int j = 0; j < 6; j++) {
  vec3 q = p;
  q.xz = rot(float(j) * 1.0472 + 0.5236) * q.xz;
  q.y -= 0.18 + 0.16 * sin(q.x * 3.0);
  float d = sdEllipsoid(q - vec3(0.32, 0.0, 0.0), vec3(0.36, 0.08, 0.16));
  res = opSU(res, vec2(d, 0.25), 0.07);
}
vec2 calyx = vec2(sdCone(p - vec3(0.0, -0.18, 0.0), 0.08, 0.24, 0.14), 1.0);
vec2 stem = vec2(sdCapsule(p, vec3(0.0, -0.25, 0.0), vec3(0.08, -0.95, -0.05), 0.055), 1.0);
vec2 stamen = vec2(sdSphere(p - vec3(0.0, 0.12, 0.0), 0.18) + 0.018 * sin(p.x * 35.0) * sin(p.z * 35.0), 1.0);
res = opSU(res, stamen, 0.06);
return opSU(res, opSU(calyx, stem, 0.06), 0.07);`,
  },
  {
    label: 'Lounge Chair',
    shortLabel: 'Chair',
    sdfCode: `vec3 sp = p - vec3(0.0, -0.08, 0.04);
vec2 seatShell = vec2(sdRoundBox(sp, vec3(0.62, 0.06, 0.50), 0.08), 0.0);
vec2 cushion = vec2(sdEllipsoid(sp - vec3(0.0, 0.09, -0.02), vec3(0.56, 0.10, 0.44)), 0.2);
vec3 bp = p - vec3(0.0, 0.42, 0.42);
bp.yz = rot(-0.24) * bp.yz;
vec2 back = vec2(sdRoundBox(bp, vec3(0.58, 0.48, 0.06), 0.09), 0.0);
vec2 seam = vec2(sdCapsule(bp - vec3(0.0, 0.0, -0.06), vec3(-0.35, -0.30, 0.0), vec3(-0.35, 0.30, 0.0), 0.03), 0.3);
vec3 armP = p;
armP.x = abs(armP.x);
vec2 arms = vec2(sdCapsule(armP, vec3(0.60, 0.16, -0.28), vec3(0.56, 0.30, 0.34), 0.075), 0.0);
vec2 stem = vec2(sdCylinder(p - vec3(0.0, -0.48, 0.04), 0.07, 0.36), 1.0);
vec3 legP = p - vec3(0.0, -0.84, 0.04);
legP.xz = abs(legP.xz);
vec2 legs = vec2(sdCapsule(legP, vec3(0.0, 0.04, 0.0), vec3(0.46, -0.10, 0.46), 0.04), 1.0);
vec2 shell = opSU(opSU(seatShell, cushion, 0.06), opSU(back, arms, 0.10), 0.12);
shell = opSU(shell, seam, 0.04);
return opSU(shell, opSU(stem, legs, 0.06), 0.06);`,
  },
  {
    label: 'Twisted Arch',
    shortLabel: 'Arch',
    sdfCode: `vec3 ap = p;
ap.xz = rot(ap.y * (1.15 + turb * 0.6)) * ap.xz;
float ring = length(vec2(length(ap.xy) - 0.66, ap.z)) - 0.20;
float groove = length(vec2(length(ap.xy) - 0.66, abs(ap.z) - 0.14)) - 0.06;
float arch = max(max(ring, -groove), -(ap.y + 0.24));
vec2 step1 = vec2(sdRoundBox(p - vec3(0.0, -0.38, 0.0), vec3(0.76, 0.08, 0.28), 0.04), 1.0);
vec2 step2 = vec2(sdRoundBox(p - vec3(0.0, -0.52, 0.0), vec3(0.92, 0.07, 0.36), 0.04), 1.0);
vec2 plinth = opSU(step1, step2, 0.04);
return opSU(vec2(arch, 0.0), plinth, 0.10);`,
  },
  {
    label: 'Faceted Prism',
    shortLabel: 'Prism',
    sdfCode: `vec3 pp = p;
pp.y *= 0.80;
float mainCryst = sdOctahedron(pp, 0.92) - 0.03;
vec3 sp = p;
sp.xz = rot(0.7854) * sp.xz;
float sub1 = sdHexPrism(sp - vec3(0.42, -0.18, 0.0), vec2(0.24, 0.46)) - 0.02;
float sub2 = sdHexPrism(sp - vec3(-0.38, -0.26, 0.28), vec2(0.18, 0.36)) - 0.02;
vec2 cluster = opU(vec2(mainCryst, 0.0), opU(vec2(sub1, 0.25), vec2(sub2, 0.45)));
vec2 halo = vec2(sdTorus(p.xzy, vec2(0.66, 0.045)), 1.0);
return opSU(cluster, halo, 0.04);`,
  },
];

export const DEFAULT_SCENE: SceneParams = {
  shape: 0,
  metal: 0.24,
  rough: 0.14,
  scale: 0.98,
  turbulence: 0.38,
  color: [0.56, 0.68, 0.72],
  accent: [0.9, 0.84, 0.96],
  light: [0.95, 0.97, 1.0],
  sdfCode: BUILTIN_SHAPES[0].sdfCode,
  mode: '3d',
};

const STUDIO_2D_SITE_HTML = `<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: "Plus Jakarta Sans", system-ui, sans-serif; background: #f5f3ee; color: #161816; line-height: 1.55; }
  .wrap { max-width: 1040px; margin: 0 auto; padding: 28px 28px 56px; }
  header { display: flex; align-items: center; justify-content: space-between; gap: 24px; padding-bottom: 22px; border-bottom: 1px solid rgba(22,24,22,0.1); }
  .brand { font-weight: 700; font-size: 16px; letter-spacing: -0.02em; }
  nav { display: flex; gap: 24px; font-size: 13px; color: #575b56; }
  nav a { color: inherit; text-decoration: none; }
  nav a:hover { color: #161816; }
  .cta { background: #161816; color: #f5f3ee; border: 0; padding: 10px 18px; border-radius: 8px; font-size: 13px; font-weight: 600; cursor: pointer; }
  .hero { display: grid; grid-template-columns: 1.2fr 0.8fr; gap: 36px; align-items: end; padding: 48px 0 40px; border-bottom: 1px solid rgba(22,24,22,0.1); }
  h1 { font-size: clamp(32px, 5vw, 56px); line-height: 1.02; letter-spacing: -0.03em; font-weight: 600; }
  .lead { margin-top: 16px; font-size: 16px; color: #4a4e49; max-width: 46ch; }
  .tabs { display: flex; gap: 8px; margin: 28px 0 18px; }
  .tab { padding: 8px 14px; border-radius: 6px; border: 1px solid rgba(22,24,22,0.15); background: transparent; font-size: 13px; cursor: pointer; color: #4a4e49; }
  .tab.active { background: #161816; color: #f5f3ee; border-color: #161816; }
  .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 20px; }
  .card { background: #ebe7de; border-radius: 10px; padding: 22px; border: 1px solid rgba(22,24,22,0.08); }
  .num { font-family: ui-monospace, monospace; font-size: 12px; color: #6b6e68; }
  .card h3 { margin-top: 10px; font-size: 17px; font-weight: 600; }
  .card p { margin-top: 8px; font-size: 14px; color: #4a4e49; }
  @media (max-width: 720px) { .hero, .grid { grid-template-columns: 1fr; } nav { display: none; } }
</style>
<div class="wrap">
  <header>
    <div class="brand">Kestrel Architecture</div>
    <nav><a href="#work">Works</a><a href="#practice">Practice</a><a href="#notes">Monographs</a></nav>
    <button class="cta" id="bookBtn">Schedule Studio Visit</button>
  </header>
  <section class="hero">
    <div>
      <h1>Timber, basalt, and daylight calibrated to climate.</h1>
      <p class="lead">We design civic pavilions and coastal residences across the Pacific Northwest with passive thermal mass and local mass timber.</p>
    </div>
    <svg viewBox="0 0 320 200" aria-label="Architectural elevation diagram" style="width:100%;border-radius:10px;background:#1c211e">
      <rect x="34" y="54" width="252" height="106" fill="none" stroke="#d4ccc0" stroke-width="1.5"/>
      <line x1="34" y1="98" x2="286" y2="98" stroke="#9d968a" stroke-width="1"/>
      <rect x="86" y="72" width="64" height="88" fill="rgba(212,204,192,0.16)" stroke="#d4ccc0" stroke-width="1.2"/>
      <circle cx="236" cy="76" r="18" fill="none" stroke="#d4b475" stroke-width="1.5"/>
    </svg>
  </section>
  <div class="tabs">
    <button class="tab active" data-cat="all">All Projects</button>
    <button class="tab" data-cat="civic">Civic</button>
    <button class="tab" data-cat="residential">Residential</button>
  </div>
  <section class="grid" id="cards">
    <article class="card" data-cat="civic"><div class="num">01 / Civic</div><h3>Astoria Maritime Hall</h3><p>Cross-laminated Douglas fir roof truss framing unobstructed Columbia River daylight.</p></article>
    <article class="card" data-cat="residential"><div class="num">02 / Residential</div><h3>Bainbridge Cliff House</h3><p>Poured basalt plinth anchored into coastal granite with cedar rain-screen louvers.</p></article>
    <article class="card" data-cat="civic"><div class="num">03 / Civic</div><h3>Hood River Conservatory</h3><p>Passive-cooled botanical atrium with automated clerestory louvers and rain cisterns.</p></article>
  </section>
</div>
<script>
  document.querySelectorAll('.tab').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const cat = btn.dataset.cat;
      document.querySelectorAll('.card').forEach(c => {
        c.style.display = (cat === 'all' || c.dataset.cat === cat) ? 'block' : 'none';
      });
    });
  });
  document.getElementById('bookBtn').addEventListener('click', (e) => {
    e.target.textContent = 'Inquiry Noted ✓';
  });
</script>`;

const STUDIO_2D_SYNTH_HTML = `<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: "Plus Jakarta Sans", system-ui, sans-serif; background: #0d1110; color: #edf2ef; padding: 28px; }
  .rack { max-width: 920px; margin: 0 auto; border: 1px solid rgba(255,255,255,0.12); border-radius: 14px; padding: 24px; background: #141917; }
  .top { display: flex; justify-content: space-between; align-items: center; padding-bottom: 18px; border-bottom: 1px solid rgba(255,255,255,0.08); }
  h1 { font-size: 18px; font-weight: 600; letter-spacing: -0.02em; }
  .readout { font-family: ui-monospace, monospace; font-size: 13px; color: #d6b672; font-variant-numeric: tabular-nums; }
  .scope { margin: 20px 0; background: #0b0e0d; border: 1px solid rgba(255,255,255,0.08); border-radius: 10px; padding: 14px; }
  .controls { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; margin-top: 18px; }
  .mod { background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.08); border-radius: 10px; padding: 14px; }
  label { display: flex; justify-content: space-between; font-size: 12px; color: #9ea8a3; margin-bottom: 10px; }
  input[type=range] { width: 100%; accent-color: #d6b672; cursor: pointer; }
  .pads { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-top: 18px; }
  .pad { padding: 14px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.12); background: #1b221f; color: #edf2ef; font-size: 12px; font-weight: 600; cursor: pointer; text-align: left; }
  .pad.on { background: #e8ece9; color: #111513; border-color: #e8ece9; }
</style>
<div class="rack">
  <div class="top">
    <h1>Harmonic Lattice Instrument</h1>
    <div class="readout" id="hz">220 Hz · Sine + Fold</div>
  </div>
  <div class="scope">
    <svg viewBox="0 0 600 130" style="width:100%;height:130px;display:block">
      <path id="wave" d="" fill="none" stroke="#d6b672" stroke-width="2.5" stroke-linecap="round"/>
    </svg>
  </div>
  <div class="controls">
    <div class="mod"><label><span>Frequency</span><span id="fVal">3.0</span></label><input id="f" type="range" min="1" max="8" step="0.2" value="3"></div>
    <div class="mod"><label><span>Wavefold</span><span id="wVal">0.4</span></label><input id="w" type="range" min="0" max="1" step="0.05" value="0.4"></div>
    <div class="mod"><label><span>Damping</span><span id="dVal">0.2</span></label><input id="d" type="range" min="0" max="0.8" step="0.05" value="0.2"></div>
  </div>
  <div class="pads">
    <button class="pad on" data-mode="sine">01 · Pure</button>
    <button class="pad" data-mode="harm">02 · Fifths</button>
    <button class="pad" data-mode="fold">03 · Folded</button>
    <button class="pad" data-mode="bell">04 · Metallic</button>
  </div>
</div>
<script>
  const wave = document.getElementById('wave'), f = document.getElementById('f'), w = document.getElementById('w'), d = document.getElementById('d');
  let mode = 'sine';
  function draw() {
    const fv = +f.value, wv = +w.value, dv = +d.value;
    document.getElementById('fVal').textContent = fv.toFixed(1);
    document.getElementById('wVal').textContent = wv.toFixed(2);
    document.getElementById('dVal').textContent = dv.toFixed(2);
    document.getElementById('hz').textContent = Math.round(fv * 73.3) + ' Hz · ' + mode;
    let pts = '';
    for (let x = 0; x <= 600; x += 4) {
      const t = (x / 600) * Math.PI * 2 * fv;
      let y = Math.sin(t);
      if (mode === 'harm') y = 0.65 * Math.sin(t) + 0.35 * Math.sin(t * 1.5);
      if (mode === 'fold') y = Math.sin(t + wv * 2.5 * Math.sin(t * 2));
      if (mode === 'bell') y = Math.sin(t) * Math.cos(t * 2.41);
      y *= Math.exp(-dv * (x / 600) * 2.5) * (1 + wv * 0.2);
      const py = 65 - Math.max(-1, Math.min(1, y)) * 48;
      pts += (x === 0 ? 'M' : 'L') + x + ' ' + py.toFixed(1) + ' ';
    }
    wave.setAttribute('d', pts);
  }
  [f, w, d].forEach(el => el.addEventListener('input', draw));
  document.querySelectorAll('.pad').forEach(p => p.addEventListener('click', () => {
    document.querySelectorAll('.pad').forEach(x => x.classList.remove('on'));
    p.classList.add('on');
    mode = p.dataset.mode;
    draw();
  }));
  draw();
</script>`;

export const STUDIO_PRESETS: ScenePreset[] = [
  {
    id: 'ethereal-entity',
    name: 'Ethereal Entity',
    subtitle: '3D Veil · Translucent Mineral',
    promptHint: 'Suspended minimal-surface veil and drifting rings ready to form into anything',
    scene: { ...DEFAULT_SCENE },
  },
  {
    id: 'editorial-website',
    name: 'Editorial Website',
    subtitle: '2D Web · Interactive Studio Site',
    promptHint: 'Morphs into a live interactive 2D architectural website',
    scene: {
      shape: -1,
      metal: 0.2,
      rough: 0.35,
      scale: 1.0,
      turbulence: 0.1,
      color: [0.96, 0.95, 0.93],
      accent: [0.14, 0.16, 0.15],
      light: [0.98, 0.97, 0.94],
      sdfCode: PLANAR_FRAME_SDF,
      mode: '2d',
      surfaceHtml: STUDIO_2D_SITE_HTML,
    },
  },
  {
    id: 'synth-interface',
    name: 'Harmonic Interface',
    subtitle: '2D App · Interactive Waveform Synth',
    promptHint: 'Morphs into a live 2D interactive harmonic instrument UI',
    scene: {
      shape: -1,
      metal: 0.45,
      rough: 0.25,
      scale: 1.0,
      turbulence: 0.12,
      color: [0.12, 0.15, 0.14],
      accent: [0.84, 0.71, 0.45],
      light: [0.95, 0.94, 0.9],
      sdfCode: PLANAR_FRAME_SDF,
      mode: '2d',
      surfaceHtml: STUDIO_2D_SYNTH_HTML,
    },
  },
  {
    id: 'gold-blossom',
    name: 'Gilded Blossom',
    subtitle: '3D Sculpture · Brushed Brass',
    promptHint: 'Multi-layered brushed brass blossom with fluted petals',
    scene: {
      shape: 2,
      metal: 0.92,
      rough: 0.24,
      scale: 1.02,
      turbulence: 0.3,
      color: [0.95, 0.72, 0.32],
      accent: [0.98, 0.88, 0.62],
      light: [1.0, 0.92, 0.8],
      sdfCode: BUILTIN_SHAPES[2].sdfCode,
      mode: '3d',
    },
  },
  {
    id: 'cobalt-lounger',
    name: 'Cobalt Shell',
    subtitle: '3D Product · Matte Ceramic',
    promptHint: 'Sculpted cobalt lounge shell with brushed steel pedestal',
    scene: {
      shape: 3,
      metal: 0.08,
      rough: 0.74,
      scale: 0.96,
      turbulence: 0.15,
      color: [0.22, 0.44, 0.86],
      accent: [0.84, 0.86, 0.89],
      light: [0.94, 0.96, 1.0],
      sdfCode: BUILTIN_SHAPES[3].sdfCode,
      mode: '3d',
    },
  },
  {
    id: 'emerald-prism',
    name: 'Jade Monolith',
    subtitle: '3D Mineral · Crystal Cluster',
    promptHint: 'Faceted emerald crystal cluster with brass halo',
    scene: {
      shape: 5,
      metal: 0.42,
      rough: 0.22,
      scale: 0.98,
      turbulence: 0.2,
      color: [0.18, 0.72, 0.5],
      accent: [0.92, 0.78, 0.45],
      light: [0.88, 0.98, 0.92],
      sdfCode: BUILTIN_SHAPES[5].sdfCode,
      mode: '3d',
    },
  },
];

export function isSafeImageDataUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  return /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(value) && value.length <= 18_000_000;
}

const VALID_ASPECT_RATIOS = new Set<AspectRatioOption>(['1:1', '4:3', '3:2', '16:9', '3:4', '9:16']);

export function normalizeAspectRatio(value: unknown): AspectRatioOption {
  return typeof value === 'string' && VALID_ASPECT_RATIOS.has(value as AspectRatioOption)
    ? (value as AspectRatioOption)
    : '4:3';
}

export function sanitizeSurfaceHtml(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  let html = raw.trim();
  if (!html) return undefined;

  html = html
    .replace(/^```(?:html|xml|svg)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();

  if (html.length < 16 || html.length > 36000) return undefined;

  // Disallow remote scripts/frames/objects and exfiltration/navigation APIs
  const forbidden =
    /(<script[^>]+src\s*=|<iframe\b|<object\b|<embed\b|<base\b|<meta[^>]+http-equiv\s*=\s*["']?refresh|window\s*\.\s*(?:top|parent|opener)|document\s*\.\s*cookie|\b(?:localStorage|sessionStorage|indexedDB|XMLHttpRequest|WebSocket|EventSource|sendBeacon|importScripts)\b|\bfetch\s*\()/i;
  if (forbidden.test(html)) return undefined;

  return html;
}

export function sanitizeClientSdfCode(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const code = raw
    .trim()
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, '')
    .trim();

  if (code.length < 12 || code.length > 4500) return undefined;
  if (code.includes('#')) return undefined;

  const forbidden =
    /\b(uniform|attribute|varying|in|out|inout|layout|buffer|shared|struct|discard|gl_FragCoord|gl_Position|gl_FragColor|frag|texture|textureLod|texelFetch|image|dFdx|dFdy|fwidth|while|do|switch|goto|void|main|sdfSlotA|sdfSlotB|toLocal|map|calcNormal|calcAO|calcSoftShadow|sampleEnvTex|sampleTriplanarDetail|evalDirectLight)\b/;
  if (forbidden.test(code)) return undefined;

  const allForCount = (code.match(/\bfor\b/g) || []).length;
  if (allForCount > 4) return undefined;
  const safeLoopRegex =
    /\bfor\s*\(\s*(?:int\s+)?([A-Za-z_]\w*)\s*=\s*(-?\d+)\s*;\s*\1\s*(<=|<)\s*(-?\d+)\s*;\s*(?:\+\+\s*\1|\1\s*\+\+|\1\s*\+=\s*1)\s*\)/g;
  const safeMatches = [...code.matchAll(safeLoopRegex)];
  if (safeMatches.length !== allForCount) return undefined;
  for (const m of safeMatches) {
    const start = Number(m[2]);
    const op = m[3];
    const end = Number(m[4]);
    const iters = op === '<=' ? end - start + 1 : end - start;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < -10 || end > 20 || iters < 1 || iters > 20) {
      return undefined;
    }
  }

  let braces = 0;
  let parens = 0;
  for (const ch of code) {
    if (ch === '{') braces++;
    else if (ch === '}') braces--;
    else if (ch === '(') parens++;
    else if (ch === ')') parens--;
    if (braces < 0 || parens < 0) return undefined;
  }
  if (braces !== 0 || parens !== 0) return undefined;
  if (!/\breturn\s+/.test(code)) return undefined;

  return code;
}

export function clampSceneParams(input: Partial<SceneParams>, fallback: SceneParams): SceneParams {
  const clamp = (v: unknown, min: number, max: number, d: number) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : d;

  const clampRgb = (v: unknown, d: [number, number, number]): [number, number, number] => {
    if (Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n))) {
      return [
        Math.max(0, Math.min(1, v[0])),
        Math.max(0, Math.min(1, v[1])),
        Math.max(0, Math.min(1, v[2])),
      ];
    }
    return d;
  };

  const safeSdf = sanitizeClientSdfCode(input.sdfCode);
  const safeHtml = sanitizeSurfaceHtml(input.surfaceHtml);
  const safeImage = isSafeImageDataUrl(input.imageDataUrl) ? input.imageDataUrl : undefined;
  const safeTexture = isSafeImageDataUrl(input.textureDataUrl) ? input.textureDataUrl : undefined;

  let mode: SceneMode;
  if (input.mode === 'image' && (safeImage || fallback.imageDataUrl)) {
    mode = 'image';
  } else if (input.mode === '2d' && (safeHtml || fallback.surfaceHtml)) {
    mode = '2d';
  } else if (input.mode === '3d') {
    mode = '3d';
  } else {
    mode = fallback.mode ?? '3d';
  }

  return {
    shape: clamp(input.shape, -1, 5, fallback.shape),
    metal: clamp(input.metal, 0, 1, fallback.metal),
    rough: clamp(input.rough, 0.04, 1, fallback.rough),
    scale: clamp(input.scale, 0.5, 1.3, fallback.scale),
    turbulence: clamp(input.turbulence, 0, 1, fallback.turbulence),
    color: clampRgb(input.color, fallback.color),
    accent: clampRgb(input.accent, fallback.accent),
    light: clampRgb(input.light, fallback.light),
    sdfCode: safeSdf ?? fallback.sdfCode,
    mode,
    surfaceHtml: mode === '2d' ? safeHtml ?? fallback.surfaceHtml : undefined,
    imageDataUrl: mode === 'image' ? safeImage ?? fallback.imageDataUrl : undefined,
    aspectRatio: normalizeAspectRatio(input.aspectRatio ?? fallback.aspectRatio),
    textureDataUrl: mode === '3d' ? safeTexture ?? fallback.textureDataUrl : undefined,
  };
}
