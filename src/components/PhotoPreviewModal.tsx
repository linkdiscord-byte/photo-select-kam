import { useEffect, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Loader2,
  X,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Cpu,
} from 'lucide-react';
import { convertFileSrc, invoke, isTauri } from '@tauri-apps/api/core';
import type { PhotoItem, SelectionStatus } from '../types/photo';

interface PhotoPreviewModalProps {
  photo: PhotoItem;
  hasPrev: boolean;
  hasNext: boolean;
  isBestPhoto: boolean;
  onClose: () => void;
  onPrev: () => void;
  onNext: () => void;
  onStatusChange: (id: string, status: SelectionStatus) => void;
}

export default function PhotoPreviewModal({
  photo,
  hasPrev,
  hasNext,
  isBestPhoto,
  onClose,
  onPrev,
  onNext,
  onStatusChange,
}: PhotoPreviewModalProps) {
  const [previewSrc, setPreviewSrc] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [useFullRaw, setUseFullRaw] = useState(false);

  const runningInTauri =
    isTauri() ||
    (typeof window !== 'undefined' &&
      ('__TAURI_INTERNALS__' in window || '__TAURI__' in window));

  useEffect(() => {
    setUseFullRaw(false);
  }, [photo.id]);

  useEffect(() => {
    let active = true;

    async function loadPreview() {
      if (photo.error) {
        setPreviewSrc(null);
        setPreviewError(photo.error);
        setLoading(false);
        return;
      }

      if (!runningInTauri) {
        setPreviewSrc(photo.thumbnailPath || photo.path);
        setLoading(false);
        return;
      }

      setLoading(true);
      setPreviewError(null);

      try {
        const resolvedPath = await invoke<string>('get_photo_preview', {
          path: photo.path,
          fullRaw: useFullRaw,
        });
        if (!active) return;
        setPreviewSrc(convertFileSrc(resolvedPath));
      } catch (e) {
        if (!active) return;
        const fallback = photo.thumbnailPath ? convertFileSrc(photo.thumbnailPath) : null;
        setPreviewSrc(fallback);
        setPreviewError(e instanceof Error ? e.message : String(e));
      } finally {
        if (active) setLoading(false);
      }
    }

    loadPreview();
    return () => {
      active = false;
    };
  }, [photo.id, photo.path, photo.thumbnailPath, photo.error, useFullRaw, runningInTauri]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowLeft' && hasPrev) onPrev();
      else if (e.key === 'ArrowRight' && hasNext) onNext();
      else if (e.key === '1') onStatusChange(photo.id, 'Recommended');
      else if (e.key === '2') onStatusChange(photo.id, 'Review');
      else if (e.key === '3') onStatusChange(photo.id, 'Rejected');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [photo.id, hasPrev, hasNext, onClose, onPrev, onNext, onStatusChange]);

  return (
    <div className="fixed inset-0 z-50 bg-black/90 flex flex-col">
      <div className="flex items-center justify-between px-4 py-3 border-b border-neutral-800 bg-neutral-950">
        <div className="flex items-center gap-3 min-w-0">
          <span className="font-medium text-sm text-neutral-100 truncate">{photo.fileName}</span>
          <span className="text-[11px] uppercase px-2 py-0.5 rounded bg-neutral-800 text-neutral-300">
            {photo.isRaw ? `RAW · ${photo.format}` : photo.format}
          </span>
          {isBestPhoto && (
            <span className="text-[11px] px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">
              Best Photo
            </span>
          )}
          {photo.decodeSource && (
            <span className="text-xs text-neutral-400 hidden md:inline">
              Source: {useFullRaw ? 'Full RAW Decode' : photo.decodeSource}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {photo.isRaw && !photo.error && (
            <button
              onClick={() => setUseFullRaw((v) => !v)}
              className={`text-xs px-2.5 py-1 rounded border flex items-center gap-1.5 ${
                useFullRaw
                  ? 'bg-blue-600 border-blue-500 text-white'
                  : 'bg-neutral-900 border-neutral-700 text-neutral-300 hover:bg-neutral-800'
              }`}
              title="Switch between embedded CR2 JPEG preview and full RAW sensor decode"
            >
              <Cpu size={13} />
              {useFullRaw ? 'Using Full RAW' : 'Decode Full RAW'}
            </button>
          )}
          <button
            onClick={onClose}
            className="p-1.5 rounded hover:bg-neutral-800 text-neutral-300"
            aria-label="Close preview"
          >
            <X size={18} />
          </button>
        </div>
      </div>

      <div className="flex-1 flex min-h-0">
        <div className="flex-1 relative flex items-center justify-center p-4 overflow-hidden">
          {hasPrev && (
            <button
              onClick={onPrev}
              className="absolute left-4 z-10 p-2 rounded-full bg-neutral-900/80 hover:bg-neutral-800 text-neutral-100 border border-neutral-700"
              aria-label="Previous photo"
            >
              <ChevronLeft size={22} />
            </button>
          )}

          {loading ? (
            <div className="flex flex-col items-center gap-2 text-neutral-400 text-sm">
              <Loader2 size={28} className="animate-spin text-blue-500" />
              <span>{useFullRaw ? 'Decoding CR2 RAW sensor data...' : 'Loading preview...'}</span>
            </div>
          ) : previewSrc ? (
            <img
              src={previewSrc}
              alt={photo.fileName}
              className="max-w-full max-h-full object-contain rounded"
              onError={() => setPreviewError('Failed to display decoded preview image.')}
            />
          ) : (
            <div className="text-center max-w-md p-6 bg-neutral-900 border border-red-900/50 rounded">
              <p className="text-red-400 text-sm font-medium mb-1">Preview Unavailable</p>
              <p className="text-xs text-neutral-400">{previewError || 'Unable to decode file.'}</p>
            </div>
          )}

          {hasNext && (
            <button
              onClick={onNext}
              className="absolute right-4 z-10 p-2 rounded-full bg-neutral-900/80 hover:bg-neutral-800 text-neutral-100 border border-neutral-700"
              aria-label="Next photo"
            >
              <ChevronRight size={22} />
            </button>
          )}
        </div>

        <aside className="w-72 border-l border-neutral-800 bg-neutral-950 p-4 flex flex-col gap-4 text-xs">
          <div>
            <h3 className="text-neutral-400 uppercase tracking-wider text-[10px] mb-2">
              Selection Decision
            </h3>
            <div className="grid grid-cols-3 gap-1.5">
              <button
                onClick={() => onStatusChange(photo.id, 'Recommended')}
                className={`py-1.5 px-2 rounded border flex flex-col items-center gap-1 ${
                  photo.selectionStatus === 'Recommended'
                    ? 'bg-emerald-600/20 border-emerald-500 text-emerald-300'
                    : 'bg-neutral-900 border-neutral-800 text-neutral-400 hover:text-neutral-200'
                }`}
              >
                <CheckCircle2 size={14} />
                <span>Keep (1)</span>
              </button>
              <button
                onClick={() => onStatusChange(photo.id, 'Review')}
                className={`py-1.5 px-2 rounded border flex flex-col items-center gap-1 ${
                  photo.selectionStatus === 'Review'
                    ? 'bg-amber-600/20 border-amber-500 text-amber-300'
                    : 'bg-neutral-900 border-neutral-800 text-neutral-400 hover:text-neutral-200'
                }`}
              >
                <AlertTriangle size={14} />
                <span>Review (2)</span>
              </button>
              <button
                onClick={() => onStatusChange(photo.id, 'Rejected')}
                className={`py-1.5 px-2 rounded border flex flex-col items-center gap-1 ${
                  photo.selectionStatus === 'Rejected'
                    ? 'bg-red-600/20 border-red-500 text-red-300'
                    : 'bg-neutral-900 border-neutral-800 text-neutral-400 hover:text-neutral-200'
                }`}
              >
                <XCircle size={14} />
                <span>Reject (3)</span>
              </button>
            </div>
          </div>

          <div className="border-t border-neutral-800 pt-3 space-y-2">
            <h3 className="text-neutral-400 uppercase tracking-wider text-[10px]">
              Quality & Blur Analysis
            </h3>
            <div className="flex justify-between">
              <span className="text-neutral-400">Quality Score</span>
              <span className="font-mono text-neutral-100">
                {photo.qualityScore !== null ? `${photo.qualityScore.toFixed(1)} / 100` : 'N/A'}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-neutral-400">Sharpness</span>
              <span className="font-mono text-neutral-100">
                {photo.sharpnessScore !== null ? `${photo.sharpnessScore.toFixed(1)}` : 'N/A'}
                {photo.isBlurry ? ' (Blurry)' : ''}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-neutral-400">Brightness</span>
              <span className="font-mono text-neutral-100">
                {photo.brightnessScore !== null ? `${photo.brightnessScore.toFixed(1)}%` : 'N/A'}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-neutral-400">Exposure</span>
              <span className="text-neutral-100">{photo.exposureStatus}</span>
            </div>
          </div>

          <div className="border-t border-neutral-800 pt-3 space-y-2">
            <h3 className="text-neutral-400 uppercase tracking-wider text-[10px]">File Details</h3>
            <div className="flex justify-between">
              <span className="text-neutral-400">Dimensions</span>
              <span className="font-mono text-neutral-100">
                {photo.width && photo.height ? `${photo.width} × ${photo.height}` : 'Unknown'}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-neutral-400">File Size</span>
              <span className="font-mono text-neutral-100">
                {(photo.fileSize / (1024 * 1024)).toFixed(2)} MB
              </span>
            </div>
            {photo.duplicateGroup && (
              <div className="flex justify-between">
                <span className="text-neutral-400">Similarity Group</span>
                <span className="font-mono text-blue-400">{photo.duplicateGroup}</span>
              </div>
            )}
          </div>

          {previewError && (
            <div className="mt-auto p-2 rounded bg-amber-950/50 border border-amber-800 text-amber-300">
              {previewError}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
