import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Cpu,
  Eye,
  Loader2,
  X,
  XCircle,
  ZoomIn,
  ZoomOut,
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
  const [zoomed, setZoomed] = useState(false);

  const runningInTauri =
    isTauri() ||
    (typeof window !== 'undefined' &&
      ('__TAURI_INTERNALS__' in window || '__TAURI__' in window));

  useEffect(() => {
    setUseFullRaw(false);
    setZoomed(false);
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
    <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex flex-col">
      {/* Top Preview Bar */}
      <div className="flex items-center justify-between px-5 py-3 border-b border-ps-border bg-ps-card">
        <div className="flex items-center gap-3 min-w-0">
          <span className="font-bold text-sm text-ps-navy truncate">{photo.fileName}</span>
          <span className="text-[11px] font-mono font-semibold uppercase px-2 py-0.5 rounded-md bg-ps-bg text-ps-blue border border-ps-border">
            {photo.isRaw ? `RAW · ${photo.format}` : photo.format}
          </span>
          {isBestPhoto && (
            <span className="text-[11px] font-semibold px-2 py-0.5 rounded-md bg-ps-success-bg text-ps-success border border-ps-success-border flex items-center gap-1">
              <Award size={11} />
              Best Photo
            </span>
          )}
          {photo.decodeSource && (
            <span className="text-xs text-ps-muted hidden md:inline">
              Source: {useFullRaw ? 'Full RAW Decode' : photo.decodeSource}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setZoomed((z) => !z)}
            className="text-xs px-2.5 py-1.5 rounded-lg border border-ps-border bg-ps-bg-soft hover:bg-ps-bg text-ps-text font-medium flex items-center gap-1.5"
          >
            {zoomed ? <ZoomOut size={14} /> : <ZoomIn size={14} />}
            <span>{zoomed ? 'Fit Screen' : 'Zoom 100%'}</span>
          </button>

          {photo.isRaw && !photo.error && (
            <button
              type="button"
              onClick={() => setUseFullRaw((v) => !v)}
              className={`text-xs px-3 py-1.5 rounded-lg border font-medium flex items-center gap-1.5 transition-colors ${
                useFullRaw
                  ? 'bg-ps-blue border-ps-blue text-white'
                  : 'bg-ps-bg-soft border-ps-border text-ps-text hover:bg-ps-bg'
              }`}
              title="Switch between embedded CR2 JPEG preview and full RAW sensor decode"
            >
              <Cpu size={13} />
              <span>{useFullRaw ? 'Using Full RAW' : 'Decode Full RAW'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-ps-bg text-ps-muted hover:text-ps-navy"
            aria-label="Close preview"
          >
            <X size={18} />
          </button>
        </div>
      </div>

      {/* Main Canvas + Inspector */}
      <div className="flex-1 flex min-h-0 bg-ps-bg">
        <div className="flex-1 relative flex min-w-0 min-h-0">
          {hasPrev && (
            <button
              type="button"
              onClick={onPrev}
              className="absolute left-4 top-1/2 -translate-y-1/2 z-10 p-2.5 rounded-full bg-ps-card/95 hover:bg-ps-card text-ps-navy border border-ps-border shadow-md"
              aria-label="Previous photo"
            >
              <ChevronLeft size={20} />
            </button>
          )}

          <div
            className={`flex-1 flex items-center justify-center p-5 ${
              zoomed ? 'overflow-auto' : 'overflow-hidden'
            }`}
          >
            {loading ? (
              <div className="flex flex-col items-center gap-2 text-ps-text text-sm">
                <Loader2 size={28} className="animate-spin text-ps-blue" />
                <span>{useFullRaw ? 'Decoding CR2 RAW sensor data...' : 'Loading preview...'}</span>
              </div>
            ) : previewSrc ? (
              <img
                src={previewSrc}
                alt={photo.fileName}
                onClick={() => setZoomed((z) => !z)}
                className={`rounded-xl shadow-md cursor-zoom-in ${
                  zoomed
                    ? 'max-w-none max-h-none cursor-zoom-out'
                    : 'max-w-full max-h-full object-contain'
                }`}
                onError={() => setPreviewError('Failed to display decoded preview image.')}
              />
            ) : (
              <div className="text-center max-w-md p-6 ps-card border-ps-error-border">
                <AlertTriangle size={22} className="mx-auto mb-2 text-ps-error" />
                <p className="text-ps-error text-sm font-bold mb-1">Preview Unavailable</p>
                <p className="text-xs text-ps-muted">{previewError || 'Unable to decode file.'}</p>
              </div>
            )}
          </div>

          {hasNext && (
            <button
              type="button"
              onClick={onNext}
              className="absolute right-4 top-1/2 -translate-y-1/2 z-10 p-2.5 rounded-full bg-ps-card/95 hover:bg-ps-card text-ps-navy border border-ps-border shadow-md"
              aria-label="Next photo"
            >
              <ChevronRight size={20} />
            </button>
          )}
        </div>

        {/* Right Metadata & Decision Inspector */}
        <aside className="w-76 shrink-0 border-l border-ps-border bg-ps-card p-4 flex flex-col gap-5 text-xs overflow-y-auto">
          <div>
            <h3 className="text-ps-muted font-semibold uppercase tracking-wider text-[10px] mb-2.5">
              Selection Decision
            </h3>
            <div className="grid grid-cols-3 gap-1.5">
              <button
                type="button"
                onClick={() => onStatusChange(photo.id, 'Recommended')}
                className={`py-2 px-2 rounded-xl border flex flex-col items-center gap-1 font-semibold transition-colors ${
                  photo.selectionStatus === 'Recommended'
                    ? 'bg-ps-success border-ps-success text-white'
                    : 'bg-ps-bg-soft border-ps-border text-ps-text hover:bg-ps-success-bg'
                }`}
              >
                <CheckCircle2 size={14} />
                <span>Keep (1)</span>
              </button>
              <button
                type="button"
                onClick={() => onStatusChange(photo.id, 'Review')}
                className={`py-2 px-2 rounded-xl border flex flex-col items-center gap-1 font-semibold transition-colors ${
                  photo.selectionStatus === 'Review'
                    ? 'bg-ps-warning border-ps-warning text-white'
                    : 'bg-ps-bg-soft border-ps-border text-ps-text hover:bg-ps-warn-bg'
                }`}
              >
                <Eye size={14} />
                <span>Review (2)</span>
              </button>
              <button
                type="button"
                onClick={() => onStatusChange(photo.id, 'Rejected')}
                className={`py-2 px-2 rounded-xl border flex flex-col items-center gap-1 font-semibold transition-colors ${
                  photo.selectionStatus === 'Rejected'
                    ? 'bg-ps-error border-ps-error text-white'
                    : 'bg-ps-bg-soft border-ps-border text-ps-text hover:bg-ps-error-bg'
                }`}
              >
                <XCircle size={14} />
                <span>Reject (3)</span>
              </button>
            </div>
          </div>

          <div className="border-t border-ps-border pt-4 space-y-2.5">
            <h3 className="text-ps-muted font-semibold uppercase tracking-wider text-[10px]">
              Quality &amp; Blur Analysis
            </h3>
            <div className="flex justify-between">
              <span className="text-ps-muted">Quality Score</span>
              <span className="font-mono font-bold text-ps-navy">
                {photo.qualityScore !== null ? `${photo.qualityScore.toFixed(1)} / 100` : 'N/A'}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-ps-muted">Sharpness</span>
              <span className={`font-mono font-semibold ${photo.isBlurry ? 'text-ps-error' : 'text-ps-success'}`}>
                {photo.sharpnessScore !== null ? `${photo.sharpnessScore.toFixed(1)}` : 'N/A'}
                {photo.isBlurry ? ' (Blurry)' : ''}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-ps-muted">Brightness</span>
              <span className="font-mono text-ps-navy">
                {photo.brightnessScore !== null ? `${photo.brightnessScore.toFixed(1)}%` : 'N/A'}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-ps-muted">Exposure</span>
              <span className="font-semibold text-ps-text">{photo.exposureStatus}</span>
            </div>
          </div>

          <div className="border-t border-ps-border pt-4 space-y-2.5">
            <h3 className="text-ps-muted font-semibold uppercase tracking-wider text-[10px]">
              File Details
            </h3>
            <div className="flex justify-between">
              <span className="text-ps-muted">Dimensions</span>
              <span className="font-mono text-ps-navy">
                {photo.width && photo.height ? `${photo.width} × ${photo.height}` : 'Unknown'}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-ps-muted">File Size</span>
              <span className="font-mono text-ps-navy">
                {(photo.fileSize / (1024 * 1024)).toFixed(2)} MB
              </span>
            </div>
            {photo.duplicateGroup && (
              <div className="flex justify-between">
                <span className="text-ps-muted">Similarity Group</span>
                <span className="font-mono font-semibold text-ps-blue">
                  {photo.duplicateGroup}
                </span>
              </div>
            )}
            <div className="pt-1">
              <span className="text-ps-muted block mb-1">Source Path</span>
              <p className="font-mono text-[11px] text-ps-text break-all bg-ps-bg-soft p-2 rounded-lg border border-ps-border">
                {photo.path}
              </p>
            </div>
          </div>

          {previewError && (
            <div className="mt-auto p-3 rounded-xl bg-ps-warn-bg border border-ps-warn-border text-ps-warn-text">
              {previewError}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
