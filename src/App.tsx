import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUp, Loader2, Plus, X } from 'lucide-react';
import { LivingCanvas, type LivingCanvasHandle } from './components/LivingCanvas';
import { LivingCursor } from './components/LivingCursor';
import { StudioPanels, type ActivePanel } from './components/StudioPanels';
import { Surface2DStage } from './components/Surface2DStage';
import {
  clampSceneParams,
  COMMERCIAL_PLANS,
  DEFAULT_SCENE,
  isSafeImageDataUrl,
  PLANAR_FRAME_SDF,
  type InterpretResponse,
  type PlanTier,
  type SavedStudy,
  type SceneParams,
  type ScenePreset,
  type SurfacePreference,
} from './types/scene';
import { buildStandaloneEmbedHtml } from './utils/embedExport';

const STORAGE_KEY = 'living-canvas-studies-v2';
const COMMERCIAL_KEY = 'living-canvas-commercial-v1';

interface CommercialUsageState {
  tier: PlanTier;
  dateKey: string;
  aiUsedToday: number;
}

function getTodayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function loadCommercialState(): CommercialUsageState {
  const today = getTodayKey();
  try {
    const raw = localStorage.getItem(COMMERCIAL_KEY);
    if (!raw) return { tier: 'free', dateKey: today, aiUsedToday: 0 };
    const parsed = JSON.parse(raw) as Partial<CommercialUsageState>;
    const tier: PlanTier =
      parsed.tier === 'pro' || parsed.tier === 'agency' || parsed.tier === 'free' ? parsed.tier : 'free';
    const sameDay = parsed.dateKey === today;
    const used =
      sameDay && typeof parsed.aiUsedToday === 'number' && Number.isFinite(parsed.aiUsedToday)
        ? Math.max(0, Math.min(9999, Math.floor(parsed.aiUsedToday)))
        : 0;
    return { tier, dateKey: today, aiUsedToday: used };
  } catch {
    return { tier: 'free', dateKey: today, aiUsedToday: 0 };
  }
}

function loadStudies(): SavedStudy[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .slice(0, 24)
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map((item) => ({
        id: typeof item.id === 'string' ? item.id.slice(0, 64) : `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        title: typeof item.title === 'string' ? item.title.slice(0, 80) : 'Saved Study',
        prompt: typeof item.prompt === 'string' ? item.prompt.slice(0, 400) : '',
        createdAt: typeof item.createdAt === 'string' ? item.createdAt.slice(0, 40) : new Date().toISOString(),
        scene: clampSceneParams(
          item.scene && typeof item.scene === 'object' ? (item.scene as Partial<SceneParams>) : {},
          DEFAULT_SCENE
        ),
        thumbnailDataUrl: isSafeImageDataUrl(item.thumbnailDataUrl) ? item.thumbnailDataUrl : undefined,
      }));
  } catch {
    return [];
  }
}

export default function App() {
  const canvasHandleRef = useRef<LivingCanvasHandle | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [scene, setScene] = useState<SceneParams>(DEFAULT_SCENE);
  const [studyTitle, setStudyTitle] = useState<string>('Ethereal Entity');
  const [statusNote, setStatusNote] = useState<string>('');

  const [paused, setPaused] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.matchMedia('(prefers-reduced-motion: reduce)').matches : false
  );
  const [activePanel, setActivePanel] = useState<ActivePanel>(null);

  const [prompt, setPrompt] = useState<string>('');
  const [attachedImage, setAttachedImage] = useState<string | null>(null);
  const [revealedImage, setRevealedImage] = useState<string | null>(null);
  const [history, setHistory] = useState<string[]>([]);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

  const lastValidSdfRef = useRef<string>(DEFAULT_SCENE.sdfCode);
  const lastValid3dSdfRef = useRef<string>(DEFAULT_SCENE.sdfCode);
  const lastPromptRef = useRef<string>('');
  const repairAttemptedForSdfRef = useRef<string>('');

  const [studies, setStudies] = useState<SavedStudy[]>(() => loadStudies());
  const [commercial, setCommercial] = useState<CommercialUsageState>(() => loadCommercialState());
  const [surfacePreference, setSurfacePreference] = useState<SurfacePreference>('auto');
  const [isHyperRendering, setIsHyperRendering] = useState<boolean>(false);
  const [isRecordingVideo, setIsRecordingVideo] = useState<boolean>(false);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(studies));
    } catch {
      // Ignore storage quota overflow
    }
  }, [studies]);

  useEffect(() => {
    try {
      localStorage.setItem(COMMERCIAL_KEY, JSON.stringify(commercial));
    } catch {
      // Ignore storage quota overflow
    }
  }, [commercial]);

  const togglePanel = (panel: Exclude<ActivePanel, null>) => {
    setActivePanel((prev) => (prev === panel ? null : panel));
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > 5_000_000 || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      setStatusNote('Choose a PNG, JPEG, or WebP image under 5 MB.');
      e.target.value = '';
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      if (isSafeImageDataUrl(reader.result)) {
        setAttachedImage(reader.result);
      } else {
        setStatusNote('Could not read that image file.');
      }
    };
    reader.readAsDataURL(file);
  };

  const clearAttachedImage = () => {
    setAttachedImage(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const submitPrompt = useCallback(
    async (overridePrompt?: string) => {
      const trimmed = (overridePrompt ?? prompt).trim();
      const submittedImage = attachedImage;
      if ((!trimmed && !submittedImage) || isSubmitting) return;

      const activePlan = COMMERCIAL_PLANS[commercial.tier];
      const today = getTodayKey();
      const usedToday = commercial.dateKey === today ? commercial.aiUsedToday : 0;
      if (activePlan.dailySculptLimit !== null && usedToday >= activePlan.dailySculptLimit) {
        setStatusNote('Daily Starter limit reached — switch to Pro in Export to continue.');
        setActivePanel('export');
        return;
      }

      lastValidSdfRef.current = scene.sdfCode;
      if (scene.mode !== '2d' && scene.sdfCode !== PLANAR_FRAME_SDF) {
        lastValid3dSdfRef.current = scene.sdfCode;
      }
      lastPromptRef.current = trimmed;
      repairAttemptedForSdfRef.current = '';

      setPrompt('');
      clearAttachedImage();
      setIsSubmitting(true);
      setStatusNote(trimmed ? `Morphing “${trimmed}”…` : 'Interpreting reference image…');

      try {
        const response = await fetch('/api/interpret', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            prompt: trimmed,
            image: submittedImage,
            scene,
            history,
            surfacePreference,
          }),
        });

        const data = (await response.json()) as InterpretResponse;
        if (!response.ok) {
          throw new Error(data.error || 'Unable to transform right now.');
        }

        if (data.scene) {
          setScene((prev) => {
            const next = clampSceneParams(data.scene!, prev);
            if (next.mode !== '2d' && next.sdfCode !== PLANAR_FRAME_SDF) {
              lastValid3dSdfRef.current = next.sdfCode;
            }
            return next;
          });
        }
        if (data.title) {
          setStudyTitle(data.title);
        }
        if (data.revealUploadedImage && submittedImage) {
          setRevealedImage(submittedImage);
        } else if (data.scene) {
          setRevealedImage(null);
        }

        setCommercial((prev) => ({
          ...prev,
          dateKey: today,
          aiUsedToday: (prev.dateKey === today ? prev.aiUsedToday : 0) + 1,
        }));
        setStatusNote(data.message || 'Surface transformed.');
        if (trimmed) {
          setHistory((prev) => [...prev, trimmed].slice(-8));
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Unable to reach the sculpting service.';
        setStatusNote(message);
      } finally {
        setIsSubmitting(false);
      }
    },
    [attachedImage, commercial.aiUsedToday, commercial.dateKey, commercial.tier, history, isSubmitting, prompt, scene, surfacePreference]
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void submitPrompt();
  };

  const handleShaderError = useCallback(async (failedSdfCode: string, errorLog: string) => {
    if (repairAttemptedForSdfRef.current === failedSdfCode) {
      setScene((prev) => ({ ...prev, sdfCode: lastValidSdfRef.current }));
      setStatusNote('Kept previous geometry after a shader syntax conflict.');
      return;
    }

    repairAttemptedForSdfRef.current = failedSdfCode;
    setStatusNote('Refining 3D surface geometry…');

    try {
      const res = await fetch('/api/repair-sdf', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: lastPromptRef.current,
          failedSdfCode,
          errorLog,
        }),
      });

      if (!res.ok) throw new Error('Repair failed');
      const data = (await res.json()) as { sdfCode?: string };
      if (data.sdfCode) {
        repairAttemptedForSdfRef.current = data.sdfCode;
        setScene((prev) => ({ ...prev, sdfCode: data.sdfCode! }));
        setStatusNote('Sculpture refined and rendered.');
      } else {
        throw new Error('No repaired geometry');
      }
    } catch {
      setScene((prev) => ({ ...prev, sdfCode: lastValidSdfRef.current }));
      setStatusNote('Could not compile that shape; try describing it another way.');
    }
  }, []);

  const handleSelectPreset = (preset: ScenePreset) => {
    lastValidSdfRef.current = preset.scene.sdfCode;
    if (preset.scene.mode !== '2d' && preset.scene.sdfCode !== PLANAR_FRAME_SDF) {
      lastValid3dSdfRef.current = preset.scene.sdfCode;
    }
    setScene(preset.scene);
    setStudyTitle(preset.name);
    setRevealedImage(null);
    setStatusNote(preset.promptHint);
  };

  const handleFoldTo3D = () => {
    const restoreSdf =
      lastValid3dSdfRef.current && lastValid3dSdfRef.current !== PLANAR_FRAME_SDF
        ? lastValid3dSdfRef.current
        : DEFAULT_SCENE.sdfCode;
    lastValidSdfRef.current = restoreSdf;
    setScene((prev) => ({
      ...prev,
      mode: '3d',
      surfaceHtml: undefined,
      imageDataUrl: undefined,
      sdfCode: restoreSdf,
      shape: restoreSdf === DEFAULT_SCENE.sdfCode ? 0 : prev.shape,
    }));
    setStatusNote('Folded back into 3D form.');
  };

  const handleHyperRealRender = useCallback(async () => {
    if (isHyperRendering || isSubmitting) return;
    const activePlan = COMMERCIAL_PLANS[commercial.tier];
    const today = getTodayKey();
    const usedToday = commercial.dateKey === today ? commercial.aiUsedToday : 0;
    if (activePlan.dailySculptLimit !== null && usedToday >= activePlan.dailySculptLimit) {
      setStatusNote('Daily Starter limit reached — switch to Pro in Export to continue.');
      setActivePanel('export');
      return;
    }

    const snapshotDataUrl =
      scene.mode === 'image' && scene.imageDataUrl
        ? scene.imageDataUrl
        : canvasHandleRef.current?.captureSnapshot(1280) ?? null;

    if (!snapshotDataUrl) {
      setStatusNote('Unable to capture current view for Hyper-Real render.');
      return;
    }

    if (scene.mode !== '2d' && scene.mode !== 'image' && scene.sdfCode !== PLANAR_FRAME_SDF) {
      lastValid3dSdfRef.current = scene.sdfCode;
    }

    setIsHyperRendering(true);
    setStatusNote('Rendering 2K hyper-realistic studio study…');

    try {
      const response = await fetch('/api/hyper-real', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          snapshotDataUrl,
          prompt: lastPromptRef.current || studyTitle,
          title: studyTitle,
          aspectRatio: scene.aspectRatio ?? '4:3',
          imageSize: '2K',
          style:
            scene.mode === 'image'
              ? '2K ultra-detailed fine art render with luminous pigments and crisp realism'
              : 'hyper-realistic studio photograph with authentic physical materials, global illumination, and micro-detail',
        }),
      });
      const data = (await response.json()) as {
        imageDataUrl?: string;
        aspectRatio?: SceneParams['aspectRatio'];
        message?: string;
        error?: string;
      };
      if (!response.ok || !data.imageDataUrl) {
        throw new Error(data.error || 'Hyper-real render failed.');
      }

      setScene((prev) =>
        clampSceneParams(
          {
            mode: 'image',
            imageDataUrl: data.imageDataUrl,
            aspectRatio: data.aspectRatio ?? prev.aspectRatio ?? '4:3',
          },
          prev
        )
      );
      setCommercial((prev) => ({
        ...prev,
        dateKey: today,
        aiUsedToday: (prev.dateKey === today ? prev.aiUsedToday : 0) + 1,
      }));
      setStatusNote(data.message || 'Rendered 2K hyper-realistic study.');
      setActivePanel(null);
    } catch (err) {
      setStatusNote(err instanceof Error ? err.message : 'Unable to render 2K study right now.');
    } finally {
      setIsHyperRendering(false);
    }
  }, [commercial.aiUsedToday, commercial.dateKey, commercial.tier, isHyperRendering, isSubmitting, scene.aspectRatio, scene.imageDataUrl, scene.mode, scene.sdfCode, studyTitle]);

  const handleSaveStudy = () => {
    const thumbnail =
      scene.mode === 'image' && scene.imageDataUrl
        ? scene.imageDataUrl
        : canvasHandleRef.current?.captureSnapshot(320) ?? undefined;
    const newStudy: SavedStudy = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      title: studyTitle,
      prompt: history[history.length - 1] || studyTitle,
      createdAt: new Date().toISOString(),
      scene: structuredClone(scene),
      thumbnailDataUrl: thumbnail,
    };
    setStudies((prev) => [newStudy, ...prev].slice(0, 24));
    setStatusNote(`Saved "${studyTitle}" to Studies.`);
    setActivePanel('studies');
  };

  const handleLoadStudy = (study: SavedStudy) => {
    const clamped = clampSceneParams(study.scene, DEFAULT_SCENE);
    lastValidSdfRef.current = clamped.sdfCode;
    if (clamped.mode !== '2d' && clamped.sdfCode !== PLANAR_FRAME_SDF) {
      lastValid3dSdfRef.current = clamped.sdfCode;
    }
    setScene(clamped);
    setStudyTitle(study.title);
    setRevealedImage(null);
    setStatusNote(`Loaded "${study.title}".`);
  };

  const handleDeleteStudy = (id: string) => {
    setStudies((prev) => prev.filter((item) => item.id !== id));
  };

  const safeFileSlug = studyTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'living-canvas';

  const triggerBlobDownload = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleExportPng = (opts?: { transparent?: boolean; targetLongEdge?: number }) => {
    const transparent = Boolean(opts?.transparent);
    const targetLongEdge = opts?.targetLongEdge ?? 1920;
    const dataUrl = canvasHandleRef.current?.captureSnapshot(targetLongEdge, {
      transparent,
      targetLongEdge,
    });
    if (!dataUrl) {
      setStatusNote('Unable to capture canvas image.');
      return;
    }
    const link = document.createElement('a');
    link.href = dataUrl;
    link.download = `${safeFileSlug}${transparent ? '-cutout-4k' : ''}.png`;
    link.click();
    setStatusNote(transparent ? 'Exported 4K transparent PNG cutout.' : 'Exported studio PNG render.');
  };

  const handleExportStl = () => {
    const stlBytes = canvasHandleRef.current?.exportStlMesh();
    if (!stlBytes || stlBytes.byteLength <= 84) {
      setStatusNote('Unable to extract 3D mesh for this shape.');
      return;
    }
    const copy = new Uint8Array(stlBytes.byteLength);
    copy.set(stlBytes);
    triggerBlobDownload(new Blob([copy.buffer], { type: 'model/stl' }), `${safeFileSlug}.stl`);
    setStatusNote('Exported watertight 3D mesh (.STL).');
  };

  const handleExportTurntable = async () => {
    if (isRecordingVideo) return;
    setIsRecordingVideo(true);
    setStatusNote('Recording 360° studio turntable…');
    try {
      const blob = await canvasHandleRef.current?.recordTurntable(4000);
      if (!blob) {
        setStatusNote('Turntable video recording is unavailable in this browser.');
        return;
      }
      triggerBlobDownload(blob, `${safeFileSlug}-turntable.webm`);
      setStatusNote('Exported 360° turntable video (.WebM).');
    } finally {
      setIsRecordingVideo(false);
    }
  };

  const handleDownloadEmbed = () => {
    if (scene.mode === 'image' && scene.imageDataUrl) {
      const link = document.createElement('a');
      link.href = scene.imageDataUrl;
      link.download = `${safeFileSlug}-2d.png`;
      link.click();
      setStatusNote('Downloaded flat 2D studio artwork (.PNG).');
      return;
    }
    const plan = COMMERCIAL_PLANS[commercial.tier];
    const html = buildStandaloneEmbedHtml(studyTitle, scene, {
      whiteLabel: plan.whiteLabelEmbed,
    });
    const is2D = scene.mode === '2d' && Boolean(scene.surfaceHtml);
    triggerBlobDownload(
      new Blob([html], { type: 'text/html;charset=utf-8' }),
      `${safeFileSlug}-${is2D ? 'website' : 'embed'}.html`
    );
    setStatusNote(is2D ? 'Downloaded standalone 2D website (.HTML).' : 'Downloaded interactive 3D HTML embed.');
  };

  const handleCopyEmbed = async (): Promise<boolean> => {
    const plan = COMMERCIAL_PLANS[commercial.tier];
    const html = buildStandaloneEmbedHtml(studyTitle, scene, {
      whiteLabel: plan.whiteLabelEmbed,
    });
    const escapedAttr = html.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
    const escapedTitle = studyTitle.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
    const iframeCode = `<iframe title="${escapedTitle}" srcdoc="${escapedAttr}" style="width:100%;height:560px;border:0;border-radius:14px;" loading="lazy"></iframe>`;
    try {
      await navigator.clipboard.writeText(iframeCode);
      setStatusNote('Copied interactive HTML embed snippet.');
      return true;
    } catch {
      setStatusNote('Clipboard access blocked — use Download HTML instead.');
      return false;
    }
  };

  const handleChangePlanTier = (tier: PlanTier) => {
    setCommercial((prev) => ({ ...prev, tier }));
    setStatusNote(`Previewing ${COMMERCIAL_PLANS[tier].label} (${COMMERCIAL_PLANS[tier].price}).`);
  };

  const sceneRgbCss = scene.color.map((c) => Math.round(c * 255)).join(', ');

  const targetCanvasScene = useMemo(
    () =>
      isSubmitting
        ? { ...scene, turbulence: Math.min(1, scene.turbulence + 0.35) }
        : scene,
    [isSubmitting, scene]
  );

  return (
    <div
      data-paused={paused ? 'true' : 'false'}
      style={{ '--scene-rgb': sceneRgbCss } as React.CSSProperties}
      className="relative h-screen w-screen overflow-hidden bg-[#0c0f0e] text-[#eef1ef] select-none"
    >
      <LivingCanvas
        ref={canvasHandleRef}
        targetScene={targetCanvasScene}
        paused={paused}
        revealedImage={revealedImage}
        onShaderError={handleShaderError}
      />

      <Surface2DStage
        mode={scene.mode ?? '3d'}
        title={studyTitle}
        surfaceHtml={scene.surfaceHtml}
        imageDataUrl={scene.imageDataUrl}
        aspectRatio={scene.aspectRatio}
        whiteLabel={COMMERCIAL_PLANS[commercial.tier].whiteLabelEmbed}
        isUpgrading={isHyperRendering}
        onFoldTo3D={handleFoldTo3D}
        onDownloadAsset={handleDownloadEmbed}
        onUpgradeHyperReal={() => void handleHyperRealRender()}
      />

      <LivingCursor paused={paused} />

      <header className="fixed top-4 inset-x-0 z-20 flex items-center justify-center px-3 pointer-events-none">
        <nav aria-label="Studio controls" className="pointer-events-auto flex flex-wrap items-center justify-center gap-2 sm:gap-3">
          <button
            type="button"
            onClick={() => togglePanel('presets')}
            style={{ animationDelay: '0s' }}
            className={`living-btn px-3.5 py-2 text-xs font-medium text-[#d4dcd8] whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-white ${
              activePanel === 'presets' ? 'living-btn-active' : ''
            }`}
          >
            Presets
          </button>
          <button
            type="button"
            onClick={() => togglePanel('materials')}
            style={{ animationDelay: '-1.6s' }}
            className={`living-btn px-3.5 py-2 text-xs font-medium text-[#d4dcd8] whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-white ${
              activePanel === 'materials' ? 'living-btn-active' : ''
            }`}
          >
            Materials
          </button>
          <button
            type="button"
            onClick={() => togglePanel('studies')}
            style={{ animationDelay: '-3.2s' }}
            className={`living-btn px-3.5 py-2 text-xs font-medium text-[#d4dcd8] whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-white ${
              activePanel === 'studies' ? 'living-btn-active' : ''
            }`}
          >
            Studies{studies.length > 0 ? ` (${studies.length})` : ''}
          </button>
          <button
            type="button"
            onClick={() => togglePanel('export')}
            style={{ animationDelay: '-4.0s' }}
            className={`living-btn px-3.5 py-2 text-xs font-medium text-[#d4dcd8] whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-white ${
              activePanel === 'export' ? 'living-btn-active' : ''
            }`}
          >
            Export
          </button>
          {(scene.mode ?? '3d') === '3d' && (
            <>
              <button
                type="button"
                onClick={() => setPaused((p) => !p)}
                style={{ animationDelay: '-4.8s' }}
                className="living-btn px-3.5 py-2 text-xs font-medium text-[#d4dcd8] whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-white"
              >
                {paused ? 'Resume' : 'Pause'}
              </button>
              <button
                type="button"
                disabled={isHyperRendering || isSubmitting}
                onClick={() => void handleHyperRealRender()}
                className="living-btn px-3.5 py-2 text-xs font-medium text-[#eef1ef] whitespace-nowrap shrink-0 disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-white"
              >
                {isHyperRendering ? 'Rendering 2K…' : 'Hyper-Real 2K'}
              </button>
            </>
          )}
          <button
            type="button"
            onClick={handleSaveStudy}
            style={{ animationDelay: '-2.4s' }}
            className="living-btn-primary px-4 py-2 text-xs font-semibold whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-white"
          >
            Save
          </button>
        </nav>
      </header>

      <StudioPanels
        activePanel={activePanel}
        onClose={() => setActivePanel(null)}
        scene={scene}
        onChangeScene={(next) => {
          lastValidSdfRef.current = next.sdfCode;
          if (next.mode !== '2d' && next.mode !== 'image' && next.sdfCode !== PLANAR_FRAME_SDF) {
            lastValid3dSdfRef.current = next.sdfCode;
          }
          setScene(next);
          setRevealedImage(null);
        }}
        onSelectPreset={handleSelectPreset}
        onResetCamera={() => canvasHandleRef.current?.resetCamera()}
        onExportPng={handleExportPng}
        onExportStl={handleExportStl}
        onExportTurntable={() => void handleExportTurntable()}
        onDownloadEmbed={handleDownloadEmbed}
        onCopyEmbed={handleCopyEmbed}
        onHyperRealRender={() => void handleHyperRealRender()}
        isHyperRendering={isHyperRendering}
        isRecordingVideo={isRecordingVideo}
        planTier={commercial.tier}
        onChangePlanTier={handleChangePlanTier}
        aiUsedToday={commercial.dateKey === getTodayKey() ? commercial.aiUsedToday : 0}
        studies={studies}
        onLoadStudy={handleLoadStudy}
        onDeleteStudy={handleDeleteStudy}
      />

      {/* Floating Prompt Dock */}
      <main className="fixed bottom-6 left-1/2 z-20 w-[min(680px,calc(100%-32px))] -translate-x-1/2 text-center">
        {revealedImage && (
          <div className="mb-3">
            <button
              type="button"
              onClick={() => setRevealedImage(null)}
              className="living-btn px-4 py-2 text-xs font-medium text-[#eef1ef] focus-visible:outline-2 focus-visible:outline-white"
            >
              Return to 3D
            </button>
          </div>
        )}

        <div className="mb-2 flex items-center justify-between gap-3 px-1">
          <p
            role="status"
            aria-live="polite"
            className="min-h-[16px] truncate text-left text-xs tracking-wide text-[#c4ccc8] drop-shadow-[0_2px_8px_rgba(0,0,0,0.9)]"
          >
            {statusNote}
          </p>

          <div
            role="group"
            aria-label="Target render surface"
            className="inline-flex shrink-0 items-center gap-0.5 rounded-lg border border-white/12 bg-[#121615]/88 p-0.5 backdrop-blur-md"
          >
            {(
              [
                { id: 'auto', label: 'Auto' },
                { id: '3d', label: '3D' },
                { id: 'image', label: '2D Art' },
                { id: '2d', label: '2D Web' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setSurfacePreference(opt.id)}
                className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-white ${
                  surfacePreference === opt.id
                    ? 'bg-[#e6ece8] text-[#111513]'
                    : 'text-[#aeb7b2] hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {attachedImage && (
          <div className="mb-2.5 flex items-center justify-center gap-2">
            <img
              src={attachedImage}
              alt="Attached reference"
              className="h-12 w-12 rounded-lg border border-white/15 object-cover"
            />
            <button
              type="button"
              onClick={clearAttachedImage}
              aria-label="Remove attached image"
              className="living-orb flex h-8 w-8 items-center justify-center border border-white/15 bg-[#1b201e] text-[#e6ece8] hover:bg-[#2a312e] focus-visible:outline-2 focus-visible:outline-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        <form
          onSubmit={handleSubmit}
          className="living-dock flex items-center gap-3 px-3.5 py-2.5"
        >
          <label
            aria-label="Attach reference image"
            title="Attach reference image"
            style={{ animationDelay: '-1s' }}
            className="living-orb relative flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center border border-white/10 bg-white/5 text-[#d4dbd7] hover:bg-white/15 hover:text-white focus-within:outline-2 focus-within:outline-white"
          >
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={handleFileChange}
              className="sr-only"
            />
            <Plus className="h-5 w-5" />
          </label>

          <textarea
            rows={1}
            value={prompt}
            disabled={isSubmitting || isHyperRendering}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void submitPrompt();
              }
            }}
            aria-label="Describe a 3D form, flat 2D painting, or 2D website"
            placeholder={
              surfacePreference === 'image'
                ? 'Paint or photograph anything onto the flat 2D canvas…'
                : surfacePreference === '2d'
                  ? 'Describe an interactive 2D website or interface…'
                  : 'Form anything — a 3D sculpture, hyper-real painting, or 2D website…'
            }
            className="max-h-24 flex-1 min-w-0 resize-none border-0 bg-transparent py-2 text-[15px] text-white placeholder:text-[#98a19c] focus:outline-none select-text disabled:opacity-60"
          />

          <button
            type="submit"
            disabled={isSubmitting || isHyperRendering || (!prompt.trim() && !attachedImage)}
            aria-label={isSubmitting ? 'Sculpting' : 'Send prompt'}
            style={{ animationDelay: '-3.5s' }}
            className="living-orb flex h-10 w-10 shrink-0 items-center justify-center bg-[#e6ece8] text-[#111513] hover:bg-white disabled:cursor-not-allowed disabled:opacity-55 focus-visible:outline-2 focus-visible:outline-white"
          >
            {isSubmitting || isHyperRendering ? <Loader2 className="h-5 w-5 animate-spin" /> : <ArrowUp className="h-5 w-5" />}
          </button>
        </form>
      </main>
    </div>
  );
}
