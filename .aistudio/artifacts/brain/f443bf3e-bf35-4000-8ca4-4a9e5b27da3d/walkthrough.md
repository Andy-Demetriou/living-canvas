# Security Summary

**Reviewed Files**: 11
**Issues Resolved**: 4

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Unbounded GLSL & Loop Guard Bypass | `server.ts`, `src/types/scene.ts` | 93–168, 259–299 | GLSL snippets accepted from AI responses or `localStorage` studies allowed comments, `#` directives, nested `for` loops, or client-side bypasses via saved studies. | Medium | Fixed | Stripped comments before validation, blocked `#` preprocessor tokens and reserved shader symbols, restricted `for` loops to constant bounds (`<= 20`) with no nesting, and enforced identical validation in `clampSceneParams`. |
| Unvalidated Stored Image URLs | `src/App.tsx`, `src/components/LivingCanvas.tsx` | 20–39, 938 | `thumbnailDataUrl` loaded from browser storage and `revealedImage` could render arbitrary URL strings into `<img>` `src` attributes without strict scheme validation. | Medium | Fixed | Added `isSafeImageDataUrl` requiring `data:image/(png|jpeg|webp);base64,...` within size limits before storing, loading, or rendering image previews. |
| Missing API Rate Limiting & Payload Caps | `server.ts` | 24–54, 210–254 | `/api/interpret` and `/api/repair-sdf` lacked per-IP rate limits, base64 image length bounds, `currentSdfCode`/`history` length caps, and request timeouts, and returned raw upstream error strings. | Medium | Fixed | Added bounded per-IP sliding-window rate limiting, 45-second Gemini request timeouts, strict size/type sanitization on all forwarded context fields, security response headers, and generic 5xx error messages. |
| Redundant Idle GPU & Animation Loop Work | `src/components/LivingCanvas.tsx`, `src/components/LivingCursor.tsx` | 954–968, 130–205 | When paused and settled, the WebGL2 renderer continued raymarching at high Retina resolution every frame, and the cursor `requestAnimationFrame` loop ran continuously even when hidden or paused. | Low | Fixed | Added convergence checks so paused Retina frames draw once and idle at ~0% GPU until interaction, and put the cursor loop to sleep when hidden or paused-settled. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| API Keys & Secrets | `server.ts` | `GEMINI_API_KEY` is read strictly on the server via `process.env` and never bundled into client code or exposed in responses. |
| Dependency Security | `package.json`, `bun.lock` | `bun audit` checked all 261 packages and confirmed 0 known vulnerabilities. |
| Safe Rendering | `src/App.tsx`, `src/components/StudioPanels.tsx` | All user prompts, study titles, and notes use React text interpolation with zero raw HTML sinks (`dangerouslySetInnerHTML` / `innerHTML`). |
| Response Headers | `server.ts` | Express sets `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, and `Permissions-Policy`, while disabling `X-Powered-By` and preserving iframe compatibility. |

## PoC Verification

### 1. GLSL Nested Loop & Preprocessor Injection Guardrail

#### Summary
| Field | Value |
|---|---|
| Issue Type | Malformed or Expensive Shader Body |
| Impact | Medium |
| Affected File | `server.ts:93` & `src/types/scene.ts:259` |
| Test Scenario | A tampered study in `localStorage` or malformed AI output containing `/* #version 300 es */ for (int i = 0; i < 16; i++) { for (int j = 0; j < 16; j++) {} } return vec2(0.5, 0.0);` |

#### How It Was Fixed
Both `sanitizeSdfCode` (server) and `sanitizeClientSdfCode` (client) strip comments first, reject any `#` preprocessor directive, reject nested `for` loops, and allow only bounded single-level `for` loops (`<= 20` iterations).

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Input enters `sanitizeSdfCode` (`server.ts:93`) or `clampSceneParams` (`src/types/scene.ts:300`) | Comments are stripped and code body is normalized |
| 2 | Loop validator checks `for` nesting depth at `server.ts:144` and `safeLoopRegex` count match | Nested loop is detected and `undefined` is returned |
| 3 | Final result | **Blocked Safely** — falls back to last valid geometry / default scene |

### 2. Unvalidated Stored Image URI Guardrail

#### Summary
| Field | Value |
|---|---|
| Issue Type | Untrusted Image Data URI |
| Impact | Medium |
| Affected File | `src/App.tsx:33` & `src/types/scene.ts:254` |
| Test Scenario | A tampered `localStorage` study entry with `thumbnailDataUrl: "javascript:alert(1)"` or `"data:image/svg+xml;base64,..."` |

#### How It Was Fixed
`loadStudies` and `LivingCanvas` validate every image string through `isSafeImageDataUrl`, allowing only `data:image/png;base64,...`, `data:image/jpeg;base64,...`, or `data:image/webp;base64,...` within size limits.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Stored study JSON is parsed in `loadStudies` (`src/App.tsx:21`) | Record passes to study sanitizer |
| 2 | `isSafeImageDataUrl(item.thumbnailDataUrl)` (`src/types/scene.ts:254`) tests against strict base64 raster MIME regex | Returns `false` for non-raster or script schemes |
| 3 | Final result | **Blocked Safely** — `thumbnailDataUrl` is discarded (`undefined`) and `StudioPanels` renders the safe CSS gradient fallback |

### 3. API Input Bounds, Headers, and Rate Limiting

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Abuse & Payload Bounds |
| Impact | Medium |
| Affected File | `server.ts:24`, `server.ts:210` |
| Test Scenario | Sending oversized `history` arrays, invalid `image` URIs, or hitting `/api/unknown` |

#### How It Was Fixed
Added `rateLimitApi` per-IP window limiting, `parseDataUrl` byte-length caps, `history`/`currentScene` clamping, and a JSON `404` handler for unknown `/api/*` paths.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Request hits `/api/*` in `server.ts` | Security headers applied; `rateLimitApi` checks per-IP quota |
| 2 | Payload reaches `parseDataUrl` / `clamp` / `clampRgb` (`server.ts:74-91`, `210`) | Oversized or non-finite inputs are rejected (`400`) or clamped |
| 3 | Final result | **Handled Safely** |
