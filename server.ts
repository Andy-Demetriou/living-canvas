import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '18mb' }));

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});

const RATE_WINDOW_MS = 60_000;
const RATE_MAX_REQUESTS = 24;
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

function rateLimitApi(req: express.Request, res: express.Response, next: express.NextFunction) {
  const now = Date.now();
  if (rateBuckets.size > 1000) {
    for (const [key, bucket] of rateBuckets) {
      if (bucket.resetAt <= now) rateBuckets.delete(key);
    }
    if (rateBuckets.size > 1000) rateBuckets.clear();
  }

  const clientKey = req.ip || 'local';
  const current = rateBuckets.get(clientKey);
  if (!current || current.resetAt <= now) {
    rateBuckets.set(clientKey, { count: 1, resetAt: now + RATE_WINDOW_MS });
    next();
    return;
  }

  if (current.count >= RATE_MAX_REQUESTS) {
    const retryAfterSec = Math.max(1, Math.ceil((current.resetAt - now) / 1000));
    res.setHeader('Retry-After', String(retryAfterSec));
    res.status(429).json({ error: 'Too many requests. Please wait a moment and try again.' });
    return;
  }

  current.count += 1;
  next();
}

function getAiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
      timeout: 90_000,
    },
  });
}

function parseDataUrl(dataUrl: unknown): { mimeType: string; data: string } | null {
  if (typeof dataUrl !== 'string') return null;
  const match = dataUrl.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!match || match[2].length > 18_000_000) return null;
  return { mimeType: match[1], data: match[2] };
}

type ValidAspectRatio = '1:1' | '4:3' | '3:2' | '16:9' | '3:4' | '9:16';
const VALID_RATIOS = new Set<ValidAspectRatio>(['1:1', '4:3', '3:2', '16:9', '3:4', '9:16']);

function sanitizeAspectRatio(value: unknown, fallback: ValidAspectRatio = '4:3'): ValidAspectRatio {
  return typeof value === 'string' && VALID_RATIOS.has(value as ValidAspectRatio)
    ? (value as ValidAspectRatio)
    : fallback;
}

async function generateNanoBananaRender(
  ai: GoogleGenAI,
  opts: {
    prompt: string;
    aspectRatio: ValidAspectRatio;
    imageSize?: '1K' | '2K';
    referenceImage?: { mimeType: string; data: string } | null;
  }
): Promise<{ dataUrl: string; caption?: string }> {
  const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
  if (opts.referenceImage) {
    parts.push({ inlineData: opts.referenceImage });
  }
  parts.push({ text: opts.prompt });

  const response = await ai.models.generateContent({
    model: 'gemini-nano-banana-3',
    contents: { parts },
    config: {
      imageConfig: {
        aspectRatio: opts.aspectRatio,
        imageSize: opts.imageSize ?? '1K',
      },
    },
  });

  let dataUrl = '';
  let caption = '';
  for (const part of response.candidates?.[0]?.content?.parts ?? []) {
    if (part.thought) continue;
    if (part.inlineData?.data && !dataUrl) {
      const mime = part.inlineData.mimeType ?? 'image/png';
      dataUrl = `data:${mime};base64,${part.inlineData.data}`;
    } else if (part.text) {
      caption += part.text;
    }
  }

  if (!dataUrl) {
    throw new Error('Image model returned no image output.');
  }
  return { dataUrl, caption: caption.trim() };
}

function formatGeminiError(err: unknown, fallbackMessage: string): { status: number; error: string } {
  const status = typeof (err as { status?: unknown })?.status === 'number' ? (err as { status: number }).status : 502;
  const rawMessage = err instanceof Error ? err.message : '';
  if (status === 400 || status === 403) {
    return { status, error: 'Check your Gemini API key in Settings > Secrets and try again.' };
  }
  if (status === 429) {
    const isFreeQuota = /FreeTier|limit:\s*0|per day/i.test(rawMessage);
    return {
      status: 429,
      error: isFreeQuota
        ? 'API quota reached or billing required — select a paid Gemini API key in Settings > Secrets.'
        : 'Rate limit reached. Please wait a moment and try again.',
    };
  }
  return { status, error: fallbackMessage };
}

function clamp(value: unknown, min: number, max: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return Math.max(min, Math.min(max, value));
}

function clampRgb(value: unknown): [number, number, number] | undefined {
  if (!Array.isArray(value) || value.length !== 3 || !value.every((n) => typeof n === 'number' && Number.isFinite(n))) {
    return undefined;
  }
  return [
    Math.max(0, Math.min(1, value[0])),
    Math.max(0, Math.min(1, value[1])),
    Math.max(0, Math.min(1, value[2])),
  ];
}

function sanitizeSurfaceHtml(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  let html = raw.trim();
  if (!html) return undefined;

  html = html
    .replace(/^```(?:html|xml|svg)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();

  if (html.length < 16 || html.length > 36000) return undefined;

  const forbidden =
    /(<script[^>]+src\s*=|<iframe\b|<object\b|<embed\b|<base\b|<meta[^>]+http-equiv\s*=\s*["']?refresh|window\s*\.\s*(?:top|parent|opener)|document\s*\.\s*cookie|\b(?:localStorage|sessionStorage|indexedDB|XMLHttpRequest|WebSocket|EventSource|sendBeacon|importScripts)\b|\bfetch\s*\()/i;
  if (forbidden.test(html)) return undefined;

  return html;
}

function sanitizeSdfCode(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  let code = raw.trim();
  if (!code) return undefined;

  code = code
    .replace(/^```(?:glsl|c|cpp)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();

  // Strip comments so hidden tokens or braces inside comments cannot bypass checks
  code = code
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, '')
    .trim();

  // Strip accidental function wrapper if Gemini wrote `vec2 sdfSlot(...) { ... }`
  const wrapperMatch = code.match(/^vec2\s+\w+\s*\([^)]*\)\s*\{([\s\S]*)\}$/);
  if (wrapperMatch) {
    code = wrapperMatch[1].trim();
  }

  if (code.length < 12 || code.length > 4500) return undefined;
  if (code.includes('#')) return undefined;

  const forbidden =
    /\b(uniform|attribute|varying|in|out|inout|layout|buffer|shared|struct|discard|gl_FragCoord|gl_Position|gl_FragColor|frag|texture|textureLod|texelFetch|image|dFdx|dFdy|fwidth|while|do|switch|goto|void|main|sdfSlotA|sdfSlotB|toLocal|map|calcNormal|calcAO|calcSoftShadow|sampleEnvTex|sampleTriplanarDetail|evalDirectLight)\b/;
  if (forbidden.test(code)) return undefined;

  // Verify every `for` loop uses a safe constant upper bound <= 20 and forbid nested loops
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

  // Verify balanced braces and parentheses and reject nested `for` loops
  let braces = 0;
  let parens = 0;
  let loopBraceDepth: number | null = null;
  let loopSawBrace = false;
  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    if (loopBraceDepth === null && code.startsWith('for', i) && !/\w/.test(code[i - 1] ?? '') && !/\w/.test(code[i + 3] ?? '')) {
      loopBraceDepth = braces;
      loopSawBrace = false;
    } else if (loopBraceDepth !== null && (braces > loopBraceDepth || !loopSawBrace) && code.startsWith('for', i) && !/\w/.test(code[i - 1] ?? '') && !/\w/.test(code[i + 3] ?? '')) {
      // Reject nested loop unless we are still inside the for(...) header (impossible to match 'for' safely)
      return undefined;
    }

    if (ch === '{') {
      braces++;
      if (loopBraceDepth !== null && braces > loopBraceDepth) {
        loopSawBrace = true;
      }
    } else if (ch === '}') {
      braces--;
      if (loopBraceDepth !== null && braces <= loopBraceDepth) {
        loopBraceDepth = null;
        loopSawBrace = false;
      }
    } else if (ch === '(') {
      parens++;
    } else if (ch === ')') {
      parens--;
    } else if (ch === ';' && loopBraceDepth !== null && !loopSawBrace && parens === 0) {
      loopBraceDepth = null;
    }
    if (braces < 0 || parens < 0) return undefined;
  }
  if (braces !== 0 || parens !== 0) return undefined;

  if (!/\breturn\s+/.test(code)) return undefined;

  return code;
}

const SDF_LIBRARY_SPEC = `You write the GLSL ES 3.00 body of:
vec2 sdfSlot(vec3 p, float t, float turb) {
  ...
  return vec2(distance, matMix);
}

Coordinate space: centered at vec3(0.0), fitting comfortably within radius 1.15. +Y is up, +Z faces the viewer.
"t" is elapsed seconds; "turb" (0.0..1.0) controls subtle motion/organic undulation.
"matMix" (0.0..1.0) blends primary "color" (0.0) and secondary "accent" (1.0), and intermediate values (0.2..0.7) create natural tonal gradients.

Available helpers (ONLY call these + standard GLSL math like sin, cos, abs, length, clamp, mix, min, max, dot, smoothstep, pow):
- mat2 rot(float a)
- float noise3(vec3 p) // 3D smooth value noise in 0.0..1.0
- float fbm(vec3 p) // 3-octave 3D fractal noise in 0.0..1.0 (ideal for rocks, bark, terrain, organic relief)
- float smin(float a, float b, float k)
- float smax(float a, float b, float k)
- vec2 opU(vec2 a, vec2 b) // union
- vec2 opSU(vec2 a, vec2 b, float k) // smooth union preserving matMix
- vec2 opS(vec2 a, vec2 b) // subtract b from a
- vec2 opSS(vec2 a, vec2 b, float k) // smooth subtract b from a
- vec2 opSI(vec2 a, vec2 b, float k) // smooth intersection
- vec3 opRepLim(vec3 p, float s, vec3 lima, vec3 limb) // finite repetition (e.g. piano keys, stairs, ribs)
- float sdSphere(vec3 p, float r)
- float sdBox(vec3 p, vec3 b)
- float sdRoundBox(vec3 p, vec3 b, float r)
- float sdEllipsoid(vec3 p, vec3 r)
- float sdTorus(vec3 p, vec2 t) // XZ plane; t.x = major radius, t.y = tube radius
- float sdCapsule(vec3 p, vec3 a, vec3 b, float r)
- float sdCylinder(vec3 p, float r, float h) // vertical along Y, radius r, half-height h
- float sdCone(vec3 p, float r1, float r2, float h) // vertical along Y from -h (r1) to +h (r2)
- float sdOctahedron(vec3 p, float s)
- float sdHexPrism(vec3 p, vec2 h) // hexagonal prism: h.x = radius, h.y = depth along Z
- float sdLink(vec3 p, float le, float r1, float r2) // elongated ring/link along Y

STRICT GLSL ES 3.00 RULES:
1. Output ONLY the statements inside the function body, ending with "return vec2(d, m);". Do NOT include "vec2 sdfSlot(...) {" or outer braces.
2. ALWAYS include a decimal point on every float literal (e.g. 0.0, 1.0, 2.0, never bare 0 or 1 in float expressions or function args like clamp(x, 0.0, 1.0)). Only use integers for "for (int i = 0; i < N; i++)" with N <= 16.
3. Layer 3 levels of detail: (a) primary sculpted silhouette, (b) secondary structural features (panels, limbs, keys, windows, stems, bezels, cutouts), and (c) fine surface relief (grooves, chamfers, fbm() terrain/rock displacement, opRepLim() repeating ribs/details).
4. Keep any fbm() displacement gentle (<= 0.16 * (fbm(...) - 0.5)) so the raymarcher stays crisp and artifact-free.`;

app.post('/api/interpret', rateLimitApi, async (req, res) => {
  const body = req.body ?? {};
  const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
  const imagePart = parseDataUrl(body.image);
  const currentScene = body.scene && typeof body.scene === 'object' ? body.scene : {};
  const surfacePreference =
    body.surfacePreference === '3d' || body.surfacePreference === 'image' || body.surfacePreference === '2d'
      ? body.surfacePreference
      : 'auto';
  const requestedAspectRatio = sanitizeAspectRatio(
    body.aspectRatio ?? currentScene.aspectRatio,
    '4:3'
  );
  const history = Array.isArray(body.history)
    ? body.history
        .filter((h: unknown): h is string => typeof h === 'string')
        .map((h: string) => h.trim().slice(0, 240))
        .filter(Boolean)
        .slice(-8)
    : [];

  if (!prompt && !imagePart) {
    res.status(400).json({ error: 'Provide a description or attach a valid PNG, JPEG, or WebP image.' });
    return;
  }
  if (prompt.length > 4000) {
    res.status(400).json({ error: 'Prompt must be under 4000 characters.' });
    return;
  }

  const ai = getAiClient();
  if (!ai) {
    res.status(503).json({
      error: 'Gemini API key is not configured. Check Settings > Secrets to enable AI sculpting.',
    });
    return;
  }

  const currentMode =
    currentScene.mode === 'image' ? 'image' : currentScene.mode === '2d' ? '2d' : '3d';
  const existing2dImage = currentMode === 'image' ? parseDataUrl(currentScene.imageDataUrl) : null;

  // Fast direct path when user explicitly selected Flat 2D Art/Photo mode
  if (surfacePreference === 'image') {
    try {
      const refImg = imagePart ?? existing2dImage;
      const isHyper = /\b(hyper[- ]?real|photoreal|8k|4k|ultra[- ]?detail|cinematic|studio photo)\b/i.test(prompt);
      const artPrompt = refImg
        ? `${prompt || 'Transform and enrich this artwork with rich pigments, fine brushwork, and lifelike detail.'}`
        : `${prompt}. Full-bleed rectangular composition, rich pigment depth, authentic fine detail, natural lighting, no mockup borders or text watermarks.`;
      const rendered = await generateNanoBananaRender(ai, {
        prompt: artPrompt,
        aspectRatio: requestedAspectRatio,
        imageSize: isHyper ? '2K' : '1K',
        referenceImage: refImg,
      });
      res.json({
        title: (prompt || '2D Studio Canvas').slice(0, 42),
        message: isHyper ? 'Rendered 2K hyper-realistic 2D artwork.' : 'Rendered flat 2D studio artwork.',
        revealUploadedImage: false,
        scene: {
          mode: 'image',
          imageDataUrl: rendered.dataUrl,
          aspectRatio: requestedAspectRatio,
        },
      });
      return;
    } catch (err: unknown) {
      console.error('Nano Banana direct /api/interpret error:', err);
      const formatted = formatGeminiError(err, 'Unable to render 2D artwork right now.');
      res.status(formatted.status).json({ error: formatted.error });
      return;
    }
  }

  const systemInstruction = `You are the creative engine for Living Canvas — programmable matter that transforms into ANY medium across 3 native engines:
1. "mode": "3d" — A real-time sculpted 3D object/environment in our multi-pigment WebGL2 studio raymarcher.
2. "mode": "image" — A flat rectangular 2D artwork rendered with Nano Banana (oil painting, watercolor, ink drawing, illustration, photograph, hyper-realistic 2D scene, botanical study, portrait, poster art).
3. "mode": "2d" — A flat rectangular live interactive 2D website, web app, UI, dashboard, or audio/visual tool.

Decide "mode" (respecting surfacePreference="${surfacePreference}" if not "auto"):
- Choose "mode": "image" whenever the user asks for a painting, drawing, sketch, illustration, watercolor, oil/acrylic art, portrait, photograph, hyper-realistic 2D render, anime/comic/concept art, collage, or 2D visual artwork — OR when currentMode is "image" and they ask to edit/refine the artwork unless switching to 3D or a website!
- Choose "mode": "2d" whenever the user asks for a website, landing page, web app, UI, dashboard, portfolio, menu, pricing page, interactive interface — OR when currentMode is "2d" and they edit layout/copy/colors/controls.
- Choose "mode": "3d" for any 3D object, sculpture, architecture, product, vehicle, creature, terrain, or when folding back to 3D.

=== WHEN mode === "image" ===
Set "surfaceHtml": "" and keep "sdfCode" minimal ("return vec2(sdRoundBox(p, vec3(0.6), 0.05), 0.0);").
Write "imagePrompt": a vivid, richly detailed art-direction prompt describing composition, pigments/palette, brushstrokes or photographic lens/lighting, surface textures, and fine detail (full-bleed 2D canvas, no frames or borders).
Choose "aspectRatio": one of "1:1", "4:3", "3:2", "16:9", "3:4", "9:16".
Set "imageSize": "2K" if user asks for hyper-realistic/photorealistic/high-detail, otherwise "1K".

=== WHEN mode === "3d" ===
Set "surfaceHtml": "" and write richly detailed, multi-pigment GLSL SDF geometry:
${SDF_LIBRARY_SPEC}

Note on 3D color & detail: Use varied matMix values across 0.0..1.0 (0.0 primary pigment, 0.35 warm/organic secondary blend, 0.68 deep metallic/mineral trim, 1.0 bright accent) and combine crisp sub-parts + fbm() surface relief so every 3D model looks richly colored and sculpted.

Example 1 ("alpine mountain landscape"):
float terrainN = fbm(p * 2.4 + vec3(1.2, 0.0, 0.7)) - 0.5;
vec2 plinth = vec2(sdCylinder(p - vec3(0.0, -0.38, 0.0), 0.94, 0.08), 0.72);
vec2 rock = vec2(sdCone(p - vec3(0.0, -0.54, 0.0), 0.25, 0.92, 0.12) + terrainN * 0.08, 0.15);
vec2 base = opSU(plinth, rock, 0.05);
float ridge1 = sdCone(p - vec3(-0.18, 0.16, -0.18), 0.52, 0.03, 0.54) + terrainN * 0.14;
float ridge2 = sdCone(p - vec3(0.32, 0.04, -0.22), 0.42, 0.03, 0.40) + terrainN * 0.12;
vec2 peaks = opSU(vec2(ridge1, smoothstep(0.18, 0.42, p.y)), vec2(ridge2, smoothstep(0.16, 0.38, p.y)), 0.10);
vec2 valley = vec2(sdCapsule(p, vec3(-0.08, -0.14, -0.02), vec3(0.15, -0.26, 0.85), 0.13), 0.88);
vec2 res = opSS(opSU(base, peaks, 0.10), valley, 0.06);
return res;

Example 2 ("vintage camera"):
vec2 body = vec2(sdRoundBox(p, vec3(0.68, 0.44, 0.24), 0.06), 0.0);
vec2 topPlate = vec2(sdRoundBox(p - vec3(0.0, 0.36, 0.0), vec3(0.66, 0.12, 0.22), 0.04), 0.72);
vec2 res = opSU(body, topPlate, 0.02);
vec3 lp = p - vec3(0.0, -0.02, 0.34);
lp.yz = rot(1.5708) * lp.yz;
vec2 barrel = vec2(sdCylinder(lp, 0.28, 0.18), 0.82);
vec2 glass = vec2(sdSphere(p - vec3(0.0, -0.02, 0.42), 0.22), 0.96);
return opU(opSU(res, barrel, 0.02), glass);

=== WHEN mode === "2d" ===
1. Set "sdfCode" to "return vec2(sdRoundBox(p, vec3(1.12, 0.72, 0.03), 0.04), 0.0);".
2. Write "surfaceHtml": a complete, self-contained responsive HTML + <style> + optional inline <script> fragment (<= 24,000 chars) representing the requested 2D website, app UI, dashboard, or interactive canvas!
   - NEVER use external URLs (no unsplash/picsum/external images, no <script src>, no fetch(), no localStorage, no <iframe>).
   - Use crisp editorial typography, rich multi-color inline <svg> or <canvas> illustrations/diagrams, CSS grid/flex, curated palettes, and real working local JavaScript interactivity!

Material & behavior rules:
1. "color", "accent", "light" are calibrated RGB [0..1] arrays.
2. In 3D mode, if the user ONLY asks for a finish/color/scale/lighting change, keep "currentSdfCode" verbatim.
3. If an image is attached, inspect it carefully to build a 3D form, edit it into a 2D artwork, or design a 2D page inspired by it.
4. Keep "title" to 2-4 words and "message" under 120 characters.`;

  const userContext = JSON.stringify({
    prompt: prompt || 'Transform into a form inspired by the attached reference image.',
    currentMode,
    surfacePreference,
    requestedAspectRatio,
    currentScene: {
      metal: clamp(currentScene.metal, 0, 1),
      rough: clamp(currentScene.rough, 0.04, 1),
      scale: clamp(currentScene.scale, 0.5, 1.3),
      turbulence: clamp(currentScene.turbulence, 0, 1),
      color: clampRgb(currentScene.color),
      accent: clampRgb(currentScene.accent),
      light: clampRgb(currentScene.light),
    },
    currentSdfCode: typeof currentScene.sdfCode === 'string' ? currentScene.sdfCode.slice(0, 4500) : undefined,
    currentSurfaceHtml:
      currentMode === '2d' && typeof currentScene.surfaceHtml === 'string'
        ? currentScene.surfaceHtml.slice(0, 12000)
        : undefined,
    recentHistory: history,
    hasAttachedImage: Boolean(imagePart || existing2dImage),
  });

  const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
  if (imagePart) {
    parts.push({ inlineData: imagePart });
  } else if (existing2dImage) {
    parts.push({ inlineData: existing2dImage });
  }
  parts.push({ text: userContext });

  try {
    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: { parts },
      config: {
        systemInstruction,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING, description: 'Short 2-4 word title.' },
            message: { type: Type.STRING, description: 'Concise studio note describing the 3D form, 2D artwork, or 2D surface.' },
            revealUploadedImage: {
              type: Type.BOOLEAN,
              description: 'True only if the user explicitly asked to display the raw attached photo unchanged.',
            },
            imagePrompt: {
              type: Type.STRING,
              description: 'Rich art-direction prompt for Nano Banana when mode is "image"; empty string otherwise.',
            },
            aspectRatio: {
              type: Type.STRING,
              description: 'One of "1:1", "4:3", "3:2", "16:9", "3:4", "9:16" when mode is "image".',
            },
            imageSize: {
              type: Type.STRING,
              description: '"2K" for hyper-realistic or high-detail 2D renders, "1K" otherwise.',
            },
            scene: {
              type: Type.OBJECT,
              properties: {
                mode: {
                  type: Type.STRING,
                  description: '"3d" for sculpted 3D object, "image" for flat 2D painting/drawing/photo, or "2d" for interactive website/UI.',
                },
                sdfCode: { type: Type.STRING, description: 'Valid GLSL ES 3.00 body returning vec2(distance, matMix).' },
                surfaceHtml: {
                  type: Type.STRING,
                  description: 'Self-contained HTML + CSS + inline SVG/JS when mode is "2d"; empty string otherwise.',
                },
                metal: { type: Type.NUMBER },
                rough: { type: Type.NUMBER },
                scale: { type: Type.NUMBER },
                turbulence: { type: Type.NUMBER },
                color: { type: Type.ARRAY, items: { type: Type.NUMBER } },
                accent: { type: Type.ARRAY, items: { type: Type.NUMBER } },
                light: { type: Type.ARRAY, items: { type: Type.NUMBER } },
              },
              required: ['mode', 'sdfCode', 'surfaceHtml', 'metal', 'rough', 'color', 'accent', 'light'],
            },
          },
          required: ['title', 'message', 'scene'],
        },
      },
    });

    const rawText = (response.text ?? '').trim();
    const parsed = JSON.parse(rawText);

    const rawScene = parsed.scene && typeof parsed.scene === 'object' ? parsed.scene : {};
    const cleanScene: Record<string, unknown> = {};

    const requestedMode =
      surfacePreference !== 'auto'
        ? surfacePreference
        : rawScene.mode === 'image'
          ? 'image'
          : rawScene.mode === '2d'
            ? '2d'
            : '3d';

    const metal = clamp(rawScene.metal, 0, 1);
    const rough = clamp(rawScene.rough, 0.04, 1);
    const scale = clamp(rawScene.scale, 0.5, 1.3);
    const turbulence = clamp(rawScene.turbulence, 0, 1);
    const color = clampRgb(rawScene.color);
    const accent = clampRgb(rawScene.accent);
    const light = clampRgb(rawScene.light);

    if (requestedMode === 'image') {
      const aspectRatio = sanitizeAspectRatio(parsed.aspectRatio ?? requestedAspectRatio, requestedAspectRatio);
      const imageSize = parsed.imageSize === '2K' ? '2K' : '1K';
      const refImg = imagePart ?? existing2dImage;
      const artPrompt =
        typeof parsed.imagePrompt === 'string' && parsed.imagePrompt.trim().length > 8
          ? parsed.imagePrompt.trim()
          : `${prompt || 'Hyper-realistic detailed artwork'}, rich pigments, authentic lighting, full-bleed flat 2D composition.`;

      const rendered = await generateNanoBananaRender(ai, {
        prompt: artPrompt,
        aspectRatio,
        imageSize,
        referenceImage: refImg,
      });

      cleanScene.mode = 'image';
      cleanScene.imageDataUrl = rendered.dataUrl;
      cleanScene.aspectRatio = aspectRatio;
      if (color !== undefined) cleanScene.color = color;
      if (accent !== undefined) cleanScene.accent = accent;
      if (light !== undefined) cleanScene.light = light;

      res.json({
        title: typeof parsed.title === 'string' ? parsed.title.slice(0, 60) : '2D Artwork',
        message: typeof parsed.message === 'string' ? parsed.message.slice(0, 220) : 'Rendered on flat 2D surface.',
        revealUploadedImage: false,
        scene: cleanScene,
      });
      return;
    }

    let sdfCode = sanitizeSdfCode(rawScene.sdfCode);
    let surfaceHtml = sanitizeSurfaceHtml(rawScene.surfaceHtml);

    if (requestedMode === '2d' && !surfaceHtml) {
      const surfaceRes = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: JSON.stringify({
          prompt: prompt || 'Interactive 2D website',
          title: parsed.title,
          currentSurfaceHtml:
            currentMode === '2d' && typeof currentScene.surfaceHtml === 'string'
              ? currentScene.surfaceHtml.slice(0, 10000)
              : undefined,
        }),
        config: {
          systemInstruction:
            'Generate a complete, responsive, self-contained HTML + <style> + optional inline <script> fragment for this 2D website or interactive UI. NEVER use external URLs, <script src>, <iframe>, fetch(), or localStorage. Use inline <svg> or <canvas> visuals, curated typography, rich colors, and real interactive DOM controls.',
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              surfaceHtml: { type: Type.STRING },
            },
            required: ['surfaceHtml'],
          },
        },
      });
      const surfaceParsed = JSON.parse((surfaceRes.text ?? '').trim());
      surfaceHtml = sanitizeSurfaceHtml(surfaceParsed.surfaceHtml);
      if (!surfaceHtml) {
        res.status(422).json({ error: 'Unable to build that 2D surface. Try describing the layout again.' });
        return;
      }
    }

    const nextMode = requestedMode === '2d' && surfaceHtml ? '2d' : '3d';

    if (nextMode === '3d' && !sdfCode && typeof rawScene.sdfCode === 'string' && rawScene.sdfCode.trim()) {
      const fixRes = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `Rewrite this GLSL SDF body so it strictly obeys every rule and compiles cleanly in GLSL ES 3.00 for "${prompt}":\n${rawScene.sdfCode.slice(0, 3500)}\n\n${SDF_LIBRARY_SPEC}`,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              sdfCode: { type: Type.STRING },
            },
            required: ['sdfCode'],
          },
        },
      });
      const fixedParsed = JSON.parse((fixRes.text ?? '').trim());
      sdfCode = sanitizeSdfCode(fixedParsed.sdfCode);
    }

    cleanScene.mode = nextMode;
    if (nextMode === '2d' && surfaceHtml) {
      cleanScene.surfaceHtml = surfaceHtml;
    }
    if (sdfCode && nextMode === '3d') {
      cleanScene.sdfCode = sdfCode;
      cleanScene.shape = -1;
    }
    if (metal !== undefined) cleanScene.metal = metal;
    if (rough !== undefined) cleanScene.rough = rough;
    if (scale !== undefined) cleanScene.scale = scale;
    if (turbulence !== undefined) cleanScene.turbulence = turbulence;
    if (color !== undefined) cleanScene.color = color;
    if (accent !== undefined) cleanScene.accent = accent;
    if (light !== undefined) cleanScene.light = light;

    res.json({
      title: typeof parsed.title === 'string' ? parsed.title.slice(0, 60) : nextMode === '2d' ? '2D Surface' : 'Custom Form',
      message: typeof parsed.message === 'string' ? parsed.message.slice(0, 220) : 'Surface transformed.',
      revealUploadedImage: Boolean(parsed.revealUploadedImage && imagePart),
      scene: cleanScene,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unable to reach Gemini scene interpreter.';
    console.error('Gemini /api/interpret error:', message);
    const formatted = formatGeminiError(err, 'Unable to transform right now. Please try again.');
    res.status(formatted.status).json({ error: formatted.error });
  }
});

app.post('/api/hyper-real', rateLimitApi, async (req, res) => {
  const body = req.body ?? {};
  const snapshotPart = parseDataUrl(body.snapshotDataUrl);
  const prompt = typeof body.prompt === 'string' ? body.prompt.trim().slice(0, 1200) : '';
  const title = typeof body.title === 'string' ? body.title.trim().slice(0, 80) : 'Studio Subject';
  const style = typeof body.style === 'string' ? body.style.trim().slice(0, 120) : 'hyper-realistic studio photograph';
  const aspectRatio = sanitizeAspectRatio(body.aspectRatio, '4:3');
  const imageSize = body.imageSize === '1K' ? '1K' : '2K';

  if (!snapshotPart && !prompt) {
    res.status(400).json({ error: 'Provide a scene snapshot or description to render.' });
    return;
  }

  const ai = getAiClient();
  if (!ai) {
    res.status(503).json({ error: 'Gemini API key is not configured.' });
    return;
  }

  try {
    const renderPrompt = snapshotPart
      ? `Re-imagine this exact 3D composition and silhouette ("${prompt || title}") as a ${style}. Preserve the exact camera angle, proportions, and dark studio mood while adding extraordinarily realistic physical textures, micro-surface imperfections, rich pigments, brushed/carved material grain, global illumination, subsurface scattering, and razor-sharp photographic detail.`
      : `${prompt || title}, ${style}, museum-grade physical materials, intricate detail, studio global illumination, crisp composition.`;

    const rendered = await generateNanoBananaRender(ai, {
      prompt: renderPrompt,
      aspectRatio,
      imageSize,
      referenceImage: snapshotPart,
    });

    res.json({
      title,
      imageDataUrl: rendered.dataUrl,
      aspectRatio,
      message: `Rendered ${imageSize} hyper-realistic studio study.`,
    });
  } catch (err: unknown) {
    console.error('Gemini /api/hyper-real error:', err);
    const formatted = formatGeminiError(err, 'Hyper-real render failed. Please try again.');
    res.status(formatted.status).json({ error: formatted.error });
  }
});

app.post('/api/repair-sdf', rateLimitApi, async (req, res) => {
  const body = req.body ?? {};
  const failedSdfCode = typeof body.failedSdfCode === 'string' ? body.failedSdfCode.slice(0, 5000) : '';
  const errorLog = typeof body.errorLog === 'string' ? body.errorLog.slice(0, 1500) : '';
  const prompt = typeof body.prompt === 'string' ? body.prompt.slice(0, 500) : '';

  if (!failedSdfCode || !errorLog) {
    res.status(400).json({ error: 'Missing GLSL snippet or error log.' });
    return;
  }

  const ai = getAiClient();
  if (!ai) {
    res.status(503).json({ error: 'Gemini API key is not configured.' });
    return;
  }

  try {
    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: `Fix the GLSL ES 3.00 compile error in this SDF body for "${prompt}".
Compiler error:
${errorLog}

Broken sdfCode:
${failedSdfCode}

Follow these rules strictly:
${SDF_LIBRARY_SPEC}`,
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            sdfCode: { type: Type.STRING },
          },
          required: ['sdfCode'],
        },
      },
    });

    const parsed = JSON.parse((response.text ?? '').trim());
    const fixed = sanitizeSdfCode(parsed.sdfCode);
    if (!fixed) {
      res.status(422).json({ error: 'Unable to produce valid GLSL.' });
      return;
    }
    res.json({ sdfCode: fixed });
  } catch {
    res.status(502).json({ error: 'GLSL repair failed.' });
  }
});

async function start() {
  app.all('/api/*', (_req, res) => {
    res.status(404).json({ error: 'Endpoint not found.' });
  });

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Living Canvas running on http://0.0.0.0:${PORT}`);
  });
}

start();
