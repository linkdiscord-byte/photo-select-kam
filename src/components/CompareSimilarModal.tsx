import { convertFileSrc, isTauri } from '@tauri-apps/api/core';
import { Award, Check, CheckCircle2, ChevronLeft, ChevronRight, Eye, X, XCircle } from 'lucide-react';
import type { PhotoItem, SelectionStatus } from '../types/photo';

interface CompareSimilarModalProps {
  groupId: string;
  groupIds: string[];
  photos: PhotoItem[];
  selectedIds: Set<string>;
  onSelectGroup: (groupId: string) => void;
  onToggleSelect: (id: string) => void;
  onStatusChange: (id: string, status: SelectionStatus) => void;
  onOpenPreview: (photo: PhotoItem) => void;
  onClose: () => void;
}

export default function CompareSimilarModal({
  groupId,
  groupIds,
  photos,
  selectedIds,
  onSelectGroup,
  onToggleSelect,
  onStatusChange,
  onOpenPreview,
  onClose,
}: CompareSimilarModalProps) {
  const runningInTauri =
    isTauri() ||
    (typeof window !== 'undefined' &&
      ('__TAURI_INTERNALS__' in window || '__TAURI__' in window));

  const groupIndex = groupIds.indexOf(groupId);
  const hasPrevGroup = groupIndex > 0;
  const hasNextGroup = groupIndex >= 0 && groupIndex < groupIds.length - 1;

  const sortedPhotos = [...photos].sort(
    (a, b) => (b.qualityScore ?? -1) - (a.qualityScore ?? -1),
  );
  const topPhotoId = sortedPhotos[0]?.id;

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-6xl bg-ps-card border border-ps-border rounded-2xl shadow-xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="px-5 py-4 bg-ps-bg-soft border-b border-ps-border flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-ps-navy">
              Compare Similar Photos · {groupId}
            </h2>
            <p className="text-xs text-ps-muted">
              {sortedPhotos.length} similar photographs sorted by AI quality score — select the sharpest frame to keep.
            </p>
          </div>

          <div className="flex items-center gap-2">
            {groupIds.length > 1 && (
              <div className="flex items-center gap-1 mr-2">
                <button
                  type="button"
                  disabled={!hasPrevGroup}
                  onClick={() => hasPrevGroup && onSelectGroup(groupIds[groupIndex - 1])}
                  className="p-1.5 rounded-lg bg-ps-card border border-ps-border text-ps-text hover:bg-ps-bg disabled:opacity-40"
                  aria-label="Previous similarity group"
                >
                  <ChevronLeft size={16} />
                </button>
                <span className="text-xs font-mono text-ps-muted px-1.5">
                  Group {groupIndex + 1} / {groupIds.length}
                </span>
                <button
                  type="button"
                  disabled={!hasNextGroup}
                  onClick={() => hasNextGroup && onSelectGroup(groupIds[groupIndex + 1])}
                  className="p-1.5 rounded-lg bg-ps-card border border-ps-border text-ps-text hover:bg-ps-bg disabled:opacity-40"
                  aria-label="Next similarity group"
                >
                  <ChevronRight size={16} />
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg hover:bg-ps-bg text-ps-muted hover:text-ps-navy"
              aria-label="Close comparison"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Side-by-side comparison grid */}
        <div className="p-5 overflow-y-auto bg-ps-bg flex-1">
          <div
            className={`grid gap-4 ${
              sortedPhotos.length === 2
                ? 'grid-cols-1 md:grid-cols-2'
                : 'grid-cols-1 md:grid-cols-2 lg:grid-cols-3'
            }`}
          >
            {sortedPhotos.map((photo) => {
              const resolvedSource = photo.thumbnailPath || (!photo.isRaw ? photo.path : null);
              const src =
                resolvedSource && runningInTauri ? convertFileSrc(resolvedSource) : resolvedSource;
              const isWinner = photo.id === topPhotoId && !photo.isBlurry;
              const isSelected = selectedIds.has(photo.id);

              return (
                <div
                  key={photo.id}
                  className={`ps-card p-3.5 flex flex-col gap-3 ${
                    isWinner ? 'border-ps-success ring-2 ring-ps-success/20' : ''
                  }`}
                >
                  <div className="relative aspect-[4/3] rounded-xl overflow-hidden bg-ps-bg-soft border border-ps-border">
                    {src ? (
                      <button
                        type="button"
                        onClick={() => onOpenPreview(photo)}
                        className="w-full h-full block"
                        title="Open full preview"
                      >
                        <img
                          src={src}
                          alt={photo.fileName}
                          className="w-full h-full object-contain bg-ps-bg-soft"
                        />
                      </button>
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-xs text-ps-muted">
                        Preview unavailable
                      </div>
                    )}

                    <div className="absolute top-2 left-2 flex items-center gap-1.5">
                      <span className="text-[10px] font-mono font-semibold uppercase px-1.5 py-0.5 rounded bg-slate-900/85 text-white">
                        {photo.isRaw ? 'CR2 RAW' : photo.format}
                      </span>
                      {isWinner && (
                        <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-ps-success text-white flex items-center gap-1">
                          <Award size={10} />
                          Top Pick
                        </span>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => onToggleSelect(photo.id)}
                      className={`absolute top-2 right-2 w-6 h-6 rounded-md flex items-center justify-center border ${
                        isSelected
                          ? 'bg-ps-blue border-ps-blue text-white'
                          : 'bg-ps-card/90 border-ps-border-strong text-transparent hover:border-ps-blue'
                      }`}
                      title={isSelected ? 'Deselect photo' : 'Select for export'}
                    >
                      <Check size={13} strokeWidth={3} />
                    </button>
                  </div>

                  <div className="space-y-2 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-ps-navy truncate">{photo.fileName}</span>
                      <span className="font-mono text-[11px] text-ps-muted shrink-0">
                        {photo.width && photo.height ? `${photo.width}×${photo.height}` : ''}
                      </span>
                    </div>

                    <div className="grid grid-cols-3 gap-2 p-2.5 rounded-xl bg-ps-bg-soft border border-ps-border text-center font-mono">
                      <div>
                        <p className="text-[10px] text-ps-muted">Quality</p>
                        <p className="font-bold text-ps-navy">
                          {photo.qualityScore !== null ? photo.qualityScore.toFixed(1) : '—'}
                        </p>
                      </div>
                      <div>
                        <p className="text-[10px] text-ps-muted">Sharpness</p>
                        <p
                          className={`font-bold ${
                            photo.isBlurry ? 'text-ps-error' : 'text-ps-success'
                          }`}
                        >
                          {photo.sharpnessScore !== null ? photo.sharpnessScore.toFixed(1) : '—'}
                        </p>
                      </div>
                      <div>
                        <p className="text-[10px] text-ps-muted">Exposure</p>
                        <p className="font-semibold text-ps-text truncate">
                          {photo.exposureStatus}
                        </p>
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-1.5">
                      <button
                        type="button"
                        onClick={() => onStatusChange(photo.id, 'Recommended')}
                        className={`py-1.5 rounded-lg text-[11px] font-semibold flex items-center justify-center gap-1 ${
                          photo.selectionStatus === 'Recommended'
                            ? 'bg-ps-success text-white'
                            : 'bg-ps-bg-soft text-ps-muted hover:bg-ps-success-bg hover:text-ps-success'
                        }`}
                      >
                        <CheckCircle2 size={12} />
                        Keep
                      </button>
                      <button
                        type="button"
                        onClick={() => onStatusChange(photo.id, 'Review')}
                        className={`py-1.5 rounded-lg text-[11px] font-semibold flex items-center justify-center gap-1 ${
                          photo.selectionStatus === 'Review'
                            ? 'bg-ps-warning text-white'
                            : 'bg-ps-bg-soft text-ps-muted hover:bg-ps-warn-bg hover:text-ps-warn-text'
                        }`}
                      >
                        <Eye size={12} />
                        Review
                      </button>
                      <button
                        type="button"
                        onClick={() => onStatusChange(photo.id, 'Rejected')}
                        className={`py-1.5 rounded-lg text-[11px] font-semibold flex items-center justify-center gap-1 ${
                          photo.selectionStatus === 'Rejected'
                            ? 'bg-ps-error text-white'
                            : 'bg-ps-bg-soft text-ps-muted hover:bg-ps-error-bg hover:text-ps-error'
                        }`}
                      >
                        <XCircle size={12} />
                        Reject
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
