import { useMemo } from 'react';
import { Box, Download, Sparkles } from 'lucide-react';
import type { AspectRatioOption, SceneMode } from '../types/scene';
import { buildSandboxedSurfaceDoc } from '../utils/embedExport';

interface Surface2DStageProps {
  mode: SceneMode;
  title: string;
  surfaceHtml?: string;
  imageDataUrl?: string;
  aspectRatio?: AspectRatioOption;
  whiteLabel: boolean;
  isUpgrading?: boolean;
  onFoldTo3D: () => void;
  onDownloadAsset: () => void;
  onUpgradeHyperReal?: () => void;
}

const ASPECT_STYLE_MAP: Record<AspectRatioOption, string> = {
  '1:1': '1 / 1',
  '4:3': '4 / 3',
  '3:2': '3 / 2',
  '16:9': '16 / 9',
  '3:4': '3 / 4',
  '9:16': '9 / 16',
};

export function Surface2DStage({
  mode,
  title,
  surfaceHtml,
  imageDataUrl,
  aspectRatio = '4:3',
  whiteLabel,
  isUpgrading = false,
  onFoldTo3D,
  onDownloadAsset,
  onUpgradeHyperReal,
}: Surface2DStageProps) {
  const isWeb2D = mode === '2d' && Boolean(surfaceHtml);
  const isImage2D = mode === 'image' && Boolean(imageDataUrl);
  const active = isWeb2D || isImage2D;

  const doc = useMemo(() => {
    if (!surfaceHtml) return '';
    return buildSandboxedSurfaceDoc(title, surfaceHtml, { whiteLabel });
  }, [surfaceHtml, title, whiteLabel]);

  if (!active) return null;

  return (
    <section
      aria-label={isImage2D ? 'Flat 2D rectangular artwork surface' : 'Interactive 2D rectangular surface'}
      className="fixed inset-0 z-10 flex items-center justify-center bg-[#090b0a]/94 px-4 pt-16 pb-28 sm:px-8"
    >
      <div
        className={`flex max-h-full flex-col overflow-hidden rounded-lg border border-white/15 bg-[#111413] shadow-[0_32px_96px_rgba(0,0,0,0.82)] ${
          isWeb2D ? 'h-full w-full max-w-[1140px]' : 'w-auto max-w-[min(1080px,94vw)]'
        }`}
      >
        <div className="flex items-center justify-between gap-4 border-b border-white/10 bg-[#151918] px-4 py-2.5 text-xs">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="truncate font-medium text-[#eef1ef]">{title}</span>
            <span aria-hidden="true" className="text-[#5e6661]">·</span>
            <span className="shrink-0 text-[#98a29c]">
              {isImage2D ? `Flat 2D (${aspectRatio})` : 'Flat 2D Web'}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {isImage2D && onUpgradeHyperReal && (
              <button
                type="button"
                disabled={isUpgrading}
                onClick={onUpgradeHyperReal}
                className="flex items-center gap-1.5 rounded-lg border border-white/14 bg-white/8 px-3 py-1.5 text-xs font-medium text-[#eef1ef] whitespace-nowrap transition-colors hover:border-white/30 hover:bg-white/14 disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-white"
              >
                <Sparkles className="h-3.5 w-3.5" />
                {isUpgrading ? 'Rendering 2K…' : '2K Hyper-Real'}
              </button>
            )}
            <button
              type="button"
              onClick={onDownloadAsset}
              className="flex items-center gap-1.5 rounded-lg border border-white/12 bg-white/5 px-3 py-1.5 text-xs font-medium text-[#dce2de] whitespace-nowrap transition-colors hover:border-white/25 hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-white"
            >
              <Download className="h-3.5 w-3.5" />
              {isImage2D ? 'PNG' : 'HTML'}
            </button>
            <button
              type="button"
              onClick={onFoldTo3D}
              className="flex items-center gap-1.5 rounded-lg bg-[#e6ece8] px-3 py-1.5 text-xs font-semibold text-[#111513] whitespace-nowrap transition-colors hover:bg-white focus-visible:outline-2 focus-visible:outline-white"
            >
              <Box className="h-3.5 w-3.5" />
              Fold to 3D
            </button>
          </div>
        </div>

        {isWeb2D ? (
          <iframe
            title={title || 'Interactive 2D Surface'}
            sandbox="allow-scripts"
            srcDoc={doc}
            className="h-full w-full flex-1 border-0 bg-[#f5f3ee]"
          />
        ) : (
          <div className="flex min-h-0 flex-1 items-center justify-center bg-[#0c0f0e] p-2 sm:p-3">
            <div
              style={{ aspectRatio: ASPECT_STYLE_MAP[aspectRatio] ?? '4 / 3' }}
              className="relative max-h-[calc(100vh-235px)] max-w-full overflow-hidden rounded border border-white/10 bg-[#0a0c0b]"
            >
              <img
                src={imageDataUrl}
                alt={title || 'Flat 2D artwork'}
                referrerPolicy="no-referrer"
                className="h-full w-full object-contain select-none"
              />
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
