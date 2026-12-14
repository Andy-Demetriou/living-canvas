import { Box, Check, Code2, Copy, Download, Film, Image, Lock, RotateCcw, Sparkles, Trash2, X } from 'lucide-react';
import {
  BUILTIN_SHAPES,
  COMMERCIAL_PLANS,
  STUDIO_PRESETS,
  type PlanTier,
  type SavedStudy,
  type SceneParams,
  type ScenePreset,
} from '../types/scene';

export type ActivePanel = 'materials' | 'presets' | 'studies' | 'export' | null;

function rgbToHex(rgb: [number, number, number]): string {
  return (
    '#' +
    rgb
      .map((c) =>
        Math.round(Math.max(0, Math.min(1, c)) * 255)
          .toString(16)
          .padStart(2, '0')
      )
      .join('')
  );
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  return [
    Number.isFinite(r) ? r : 0.72,
    Number.isFinite(g) ? g : 0.78,
    Number.isFinite(b) ? b : 0.76,
  ];
}

interface StudioPanelsProps {
  activePanel: ActivePanel;
  onClose: () => void;
  scene: SceneParams;
  onChangeScene: (next: SceneParams) => void;
  onSelectPreset: (preset: ScenePreset) => void;
  onResetCamera: () => void;
  onExportPng: (opts?: { transparent?: boolean; targetLongEdge?: number }) => void;
  onExportStl: () => void;
  onExportTurntable: () => void;
  onDownloadEmbed: () => void;
  onCopyEmbed: () => Promise<boolean>;
  onHyperRealRender: () => void;
  isHyperRendering: boolean;
  isRecordingVideo: boolean;
  planTier: PlanTier;
  onChangePlanTier: (tier: PlanTier) => void;
  aiUsedToday: number;
  studies: SavedStudy[];
  onLoadStudy: (study: SavedStudy) => void;
  onDeleteStudy: (id: string) => void;
}

export function StudioPanels({
  activePanel,
  onClose,
  scene,
  onChangeScene,
  onSelectPreset,
  onResetCamera,
  onExportPng,
  onExportStl,
  onExportTurntable,
  onDownloadEmbed,
  onCopyEmbed,
  onHyperRealRender,
  isHyperRendering,
  isRecordingVideo,
  planTier,
  onChangePlanTier,
  aiUsedToday,
  studies,
  onLoadStudy,
  onDeleteStudy,
}: StudioPanelsProps) {
  if (!activePanel) return null;

  const is2D = scene.mode === '2d' && Boolean(scene.surfaceHtml);
  const isImage = scene.mode === 'image' && Boolean(scene.imageDataUrl);
  const isFlat2D = is2D || isImage;
  const activeShapeName = isImage
    ? 'Flat 2D Artwork'
    : is2D
      ? '2D Surface'
      : scene.shape >= 0 && BUILTIN_SHAPES[Math.round(scene.shape)]
        ? BUILTIN_SHAPES[Math.round(scene.shape)].label
        : 'Custom Form';
  const currentPlan = COMMERCIAL_PLANS[planTier];

  return (
    <aside
      aria-label="Studio tools"
      className="fixed top-16 right-4 sm:right-6 z-20 w-[min(352px,calc(100vw-32px))] max-h-[calc(100vh-190px)] overflow-y-auto rounded-xl border border-white/10 bg-[#121514]/88 p-5 text-[#eef1ef] backdrop-blur-xl shadow-[0_24px_60px_rgba(0,0,0,0.55)]"
    >
      <div className="mb-4 flex items-center justify-between gap-4 border-b border-white/10 pb-3">
        <h2 className="font-display text-sm font-semibold tracking-tight text-[#eef1ef]">
          {activePanel === 'materials' && 'Material & Form'}
          {activePanel === 'presets' && 'Curated Presets'}
          {activePanel === 'studies' && 'Saved Studies'}
          {activePanel === 'export' && 'Export & Plans'}
        </h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close panel"
          className="living-orb flex h-8 w-8 items-center justify-center border border-white/10 bg-white/5 text-[#9ca5a0] hover:bg-white/15 hover:text-white focus-visible:outline-2 focus-visible:outline-white"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {activePanel === 'materials' && (
        <div className="space-y-5">
          <div>
            <div className="mb-2 flex items-center justify-between text-xs text-[#a4ada8]">
              <span>Base Forms</span>
              <span className="font-mono text-[#eef1ef]">{activeShapeName}</span>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {BUILTIN_SHAPES.map((item, idx) => {
                const isActive = !isFlat2D && scene.shape === idx;
                return (
                  <button
                    key={item.shortLabel}
                    type="button"
                    onClick={() =>
                      onChangeScene({
                        ...scene,
                        mode: '3d',
                        surfaceHtml: undefined,
                        imageDataUrl: undefined,
                        shape: idx,
                        sdfCode: item.sdfCode,
                      })
                    }
                    className={`px-2.5 py-2 text-xs font-medium whitespace-nowrap focus-visible:outline-2 focus-visible:outline-white ${
                      isActive
                        ? 'living-btn-primary'
                        : 'living-btn text-[#b8c0bc] hover:text-white'
                    }`}
                  >
                    {item.shortLabel}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-3.5 border-t border-white/10 pt-4">
            <SliderField
              label="Metalness"
              value={scene.metal}
              min={0}
              max={1}
              step={0.01}
              onChange={(v) => onChangeScene({ ...scene, metal: v })}
            />
            <SliderField
              label="Roughness"
              value={scene.rough}
              min={0.04}
              max={1}
              step={0.01}
              onChange={(v) => onChangeScene({ ...scene, rough: v })}
            />
            <SliderField
              label="Scale"
              value={scene.scale}
              min={0.5}
              max={1.3}
              step={0.01}
              onChange={(v) => onChangeScene({ ...scene, scale: v })}
            />
            <SliderField
              label="Surface Motion"
              value={scene.turbulence}
              min={0}
              max={1}
              step={0.01}
              onChange={(v) => onChangeScene({ ...scene, turbulence: v })}
            />
          </div>

          <div className="grid grid-cols-2 gap-3 border-t border-white/10 pt-4">
            <ColorField
              label="Primary Tint"
              value={scene.color}
              onChange={(rgb) => onChangeScene({ ...scene, color: rgb })}
            />
            <ColorField
              label="Accent Tint"
              value={scene.accent}
              onChange={(rgb) => onChangeScene({ ...scene, accent: rgb })}
            />
            <div className="col-span-2">
              <ColorField
                label="Key Light"
                value={scene.light}
                onChange={(rgb) => onChangeScene({ ...scene, light: rgb })}
              />
            </div>
          </div>

          <div className="flex items-center gap-2.5 border-t border-white/10 pt-4">
            <button
              type="button"
              onClick={onResetCamera}
              className="living-btn flex flex-1 items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-[#d8dfdb] whitespace-nowrap focus-visible:outline-2 focus-visible:outline-white"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reset View
            </button>
            <button
              type="button"
              onClick={() =>
                is2D ? onDownloadEmbed() : onExportPng({ transparent: false, targetLongEdge: 1600 })
              }
              className="living-btn flex flex-1 items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-[#d8dfdb] whitespace-nowrap focus-visible:outline-2 focus-visible:outline-white"
            >
              <Download className="h-3.5 w-3.5" />
              {is2D ? 'Export HTML' : 'Export PNG'}
            </button>
          </div>
        </div>
      )}

      {activePanel === 'presets' && (
        <div className="divide-y divide-white/8">
          {STUDIO_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => onSelectPreset(preset)}
              className="group flex w-full items-center gap-3 py-3 text-left transition-colors hover:text-white focus-visible:outline-2 focus-visible:outline-white"
            >
              <span
                aria-hidden="true"
                className="h-7 w-7 shrink-0 rounded-lg border border-white/20"
                style={{
                  background: `radial-gradient(circle at 30% 30%, ${rgbToHex(preset.scene.light)}, ${rgbToHex(
                    preset.scene.color
                  )} 68%, #0f1312 100%)`,
                }}
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-[#eef1ef] group-hover:text-white">
                  {preset.name}
                </span>
                <span className="block truncate text-xs text-[#9ca5a0]">{preset.subtitle}</span>
              </span>
            </button>
          ))}
        </div>
      )}

      {activePanel === 'studies' && (
        <div>
          {studies.length === 0 ? (
            <p className="py-6 text-center text-xs leading-relaxed text-[#9ca5a0]">
              No saved studies yet. Prompt any 3D form or 2D website, then click Save.
            </p>
          ) : (
            <div className="divide-y divide-white/8">
              {studies.map((study) => (
                <div key={study.id} className="flex items-center gap-3 py-3">
                  <button
                    type="button"
                    onClick={() => onLoadStudy(study)}
                    className="flex min-w-0 flex-1 items-center gap-3 text-left focus-visible:outline-2 focus-visible:outline-white"
                  >
                    {study.thumbnailDataUrl ? (
                      <img
                        src={study.thumbnailDataUrl}
                        alt={study.title}
                        referrerPolicy="no-referrer"
                        className="h-11 w-11 shrink-0 rounded-md border border-white/10 object-cover"
                      />
                    ) : (
                      <div
                        className="h-11 w-11 shrink-0 rounded-md border border-white/10"
                        style={{
                          background: `radial-gradient(circle at 30% 30%, ${rgbToHex(
                            study.scene.light
                          )}, ${rgbToHex(study.scene.color)})`,
                        }}
                      />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-[#eef1ef] hover:text-white">
                        {study.title}
                      </span>
                      <span className="block truncate text-xs text-[#9ca5a0]">
                        {study.scene.mode === 'image'
                          ? 'Flat 2D Artwork'
                          : study.scene.mode === '2d'
                            ? '2D Website'
                            : study.scene.shape >= 0 && BUILTIN_SHAPES[Math.round(study.scene.shape)]
                              ? BUILTIN_SHAPES[Math.round(study.scene.shape)].label
                              : '3D Form'}{' '}
                        ·{' '}
                        {new Date(study.createdAt).toLocaleDateString(undefined, {
                          month: 'short',
                          day: 'numeric',
                        })}
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteStudy(study.id)}
                    aria-label={`Delete ${study.title}`}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-[#8c9590] transition-colors hover:bg-white/10 hover:text-[#eef1ef] focus-visible:outline-2 focus-visible:outline-white"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {activePanel === 'export' && (
        <div className="space-y-4">
          {!is2D && (
            <div className="space-y-2">
              <ExportActionRow
                icon={<Sparkles className="h-4 w-4" />}
                title={isHyperRendering ? 'Rendering 2K Hyper-Real…' : '2K Hyper-Real Studio Render'}
                subtitle={isImage ? 'Re-render flat 2D artwork at 2K fidelity' : 'Photorealistic 2K render from current 3D view'}
                unlocked
                disabled={isHyperRendering}
                onClick={onHyperRealRender}
              />
              {!isImage && (
                <>
                  <ExportActionRow
                    icon={<Image className="h-4 w-4" />}
                    title="Studio PNG"
                    subtitle="1080p raytraced cyclorama render"
                    unlocked
                    onClick={() => onExportPng({ transparent: false, targetLongEdge: 1920 })}
                  />
                  <ExportActionRow
                    icon={<Sparkles className="h-4 w-4" />}
                    title="4K Transparent Cutout"
                    subtitle="3840px alpha PNG for Figma & decks"
                    unlocked={currentPlan.allows4kTransparent}
                    onClick={() =>
                      currentPlan.allows4kTransparent
                        ? onExportPng({ transparent: true, targetLongEdge: 3840 })
                        : onChangePlanTier('pro')
                    }
                  />
                  <ExportActionRow
                    icon={<Film className="h-4 w-4" />}
                    title={isRecordingVideo ? 'Recording 360° Spin…' : '360° Turntable Video'}
                    subtitle="4s looping WebM clip"
                    unlocked={currentPlan.allowsVideoLoop}
                    disabled={isRecordingVideo}
                    onClick={() =>
                      currentPlan.allowsVideoLoop ? onExportTurntable() : onChangePlanTier('pro')
                    }
                  />
                  <ExportActionRow
                    icon={<Box className="h-4 w-4" />}
                    title="3D Print / CAD Mesh (.STL)"
                    subtitle="Watertight geometry for Blender & slicers"
                    unlocked={currentPlan.allowsStlMesh}
                    onClick={() =>
                      currentPlan.allowsStlMesh ? onExportStl() : onChangePlanTier('pro')
                    }
                  />
                </>
              )}
            </div>
          )}

          {!isImage && (
            <div className={!is2D ? 'border-t border-white/10 pt-3.5' : ''}>
              <div className="mb-2 flex items-center justify-between text-xs text-[#a4ada8]">
                <span>{is2D ? 'Interactive 2D Website' : 'Interactive 3D Embed'}</span>
                <span className="font-mono text-[#d8dfdb]">
                  {currentPlan.whiteLabelEmbed ? 'White-Label' : 'With Badge'}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onDownloadEmbed}
                  className="living-btn flex flex-1 items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-[#d8dfdb] whitespace-nowrap focus-visible:outline-2 focus-visible:outline-white"
                >
                  <Code2 className="h-3.5 w-3.5" />
                  Download HTML
                </button>
                <button
                  type="button"
                  onClick={() => void onCopyEmbed()}
                  className="living-btn flex flex-1 items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-[#d8dfdb] whitespace-nowrap focus-visible:outline-2 focus-visible:outline-white"
                >
                  <Copy className="h-3.5 w-3.5" />
                  Copy Embed
                </button>
              </div>
            </div>
          )}

          <div className="border-t border-white/10 pt-3.5">
            <div className="mb-2 flex items-center justify-between text-xs">
              <span className="text-[#a4ada8]">Plan Tier Preview</span>
              <span className="font-mono text-[#eef1ef]">
                {currentPlan.dailySculptLimit === null
                  ? 'Unlimited AI'
                  : `${Math.max(0, currentPlan.dailySculptLimit - aiUsedToday)}/${currentPlan.dailySculptLimit} left today`}
              </span>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {(['free', 'pro', 'agency'] as PlanTier[]).map((tier, idx) => {
                const plan = COMMERCIAL_PLANS[tier];
                const active = planTier === tier;
                return (
                  <button
                    key={tier}
                    type="button"
                    onClick={() => onChangePlanTier(tier)}
                    style={{ animationDelay: `${-idx * 0.9}s` }}
                    className={`flex flex-col items-center px-2 py-2 text-center focus-visible:outline-2 focus-visible:outline-white ${
                      active ? 'living-btn-primary' : 'living-btn text-[#c8d0cc] hover:text-white'
                    }`}
                  >
                    <span className="text-[11px] font-semibold leading-tight">{plan.label}</span>
                    <span className="mt-0.5 text-[10px] opacity-80">{plan.price}</span>
                  </button>
                );
              })}
            </div>
            <div className="mt-2.5 flex items-center justify-between text-[11px] text-[#9ca5a0]">
              <span>License: {currentPlan.licenseLabel}</span>
              <span className="flex items-center gap-1 text-[#d4dcd8]">
                <Check className="h-3 w-3" />
                Local Tier Preview
              </span>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}

interface ExportActionRowProps {
  icon: React.ReactNode;
  title: string;
  subtitle: string;
  unlocked: boolean;
  disabled?: boolean;
  onClick: () => void;
}

function ExportActionRow({ icon, title, subtitle, unlocked, disabled, onClick }: ExportActionRowProps) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="flex w-full items-center gap-3 rounded-lg border border-white/10 bg-white/[0.04] px-3 py-2.5 text-left transition-colors hover:border-white/25 hover:bg-white/[0.09] disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-white"
    >
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-white/8 text-[#e5ece8]">
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-xs font-semibold text-[#eef1ef]">{title}</span>
        <span className="block truncate text-[11px] text-[#9ca5a0]">{subtitle}</span>
      </span>
      <span className="shrink-0 text-[#c4ccc8]">
        {unlocked ? <Download className="h-3.5 w-3.5" /> : <Lock className="h-3.5 w-3.5 text-[#d8b878]" />}
      </span>
    </button>
  );
}

interface SliderFieldProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
}

function SliderField({ label, value, min, max, step, onChange }: SliderFieldProps) {
  return (
    <label className="block">
      <div className="mb-1.5 flex items-center justify-between text-xs">
        <span className="text-[#a4ada8]">{label}</span>
        <span className="font-mono text-[#eef1ef] tabular-nums">{value.toFixed(2)}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="studio-range"
      />
    </label>
  );
}

interface ColorFieldProps {
  label: string;
  value: [number, number, number];
  onChange: (rgb: [number, number, number]) => void;
}

function ColorField({ label, value, onChange }: ColorFieldProps) {
  const hex = rgbToHex(value);
  return (
    <label className="block cursor-pointer">
      <span className="mb-1.5 block text-xs text-[#a4ada8]">{label}</span>
      <div className="flex items-center gap-2 rounded-md border border-white/10 bg-white/5 px-2.5 py-1.5">
        <input
          type="color"
          value={hex}
          onChange={(e) => onChange(hexToRgb(e.target.value))}
          className="h-5 w-6 cursor-pointer border-0 bg-transparent p-0"
          aria-label={label}
        />
        <span className="font-mono text-xs uppercase text-[#d8dfdb] tabular-nums">{hex}</span>
      </div>
    </label>
  );
}
