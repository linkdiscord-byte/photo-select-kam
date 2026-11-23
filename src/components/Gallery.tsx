import { useEffect, useState } from 'react';
import { convertFileSrc, isTauri } from '@tauri-apps/api/core';
import { AlertTriangle, Award, Check, CheckCircle2, Copy, Eye, XCircle } from 'lucide-react';
import type { PhotoItem, SelectionStatus, SortMode } from '../types/photo';

const PAGE_SIZE = 80;

interface GalleryProps {
  photos: PhotoItem[];
  bestPhotoIds: Set<string>;
  selectedIds: Set<string>;
  sortMode: SortMode;
  onSortModeChange: (mode: SortMode) => void;
  onSelectPhoto: (photo: PhotoItem) => void;
  onToggleSelect: (id: string) => void;
  onStatusChange: (id: string, status: SelectionStatus) => void;
  onCompareGroup?: (groupId: string) => void;
}

function formatSize(bytes: number): string {
  return bytes / (1024 * 1024) >= 1
    ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.round(bytes / 1024)} KB`;
}

function PhotoCard({
  photo,
  runningInTauri,
  isBestPhoto,
  isSelected,
  onSelect,
  onToggleSelect,
  onStatusChange,
  onCompareGroup,
}: {
  photo: PhotoItem;
  runningInTauri: boolean;
  isBestPhoto: boolean;
  isSelected: boolean;
  onSelect: () => void;
  onToggleSelect: () => void;
  onStatusChange: (id: string, status: SelectionStatus) => void;
  onCompareGroup?: (groupId: string) => void;
}) {
  const [failed, setFailed] = useState(false);

  const resolvedSource = photo.thumbnailPath || (!photo.isRaw ? photo.path : null);
  const src =
    resolvedSource && runningInTauri ? convertFileSrc(resolvedSource) : resolvedSource;

  const statusTone =
    photo.selectionStatus === 'Recommended'
      ? 'bg-ps-success-bg text-ps-success border-ps-success-border'
      : photo.selectionStatus === 'Rejected'
        ? 'bg-ps-error-bg text-ps-error border-ps-error-border'
        : 'bg-ps-warn-bg text-ps-warn-text border-ps-warn-border';

  return (
    <article
      className={`bg-ps-card rounded-2xl border p-3 flex flex-col transition-all shadow-xs ${
        isSelected
          ? 'border-ps-blue ring-2 ring-ps-blue/20'
          : 'border-ps-border hover:border-ps-border-strong'
      }`}
    >
      {/* Thumbnail Stage */}
      <div className="relative aspect-[4/3] bg-ps-bg-soft rounded-xl overflow-hidden border border-ps-border mb-3">
        <button
          type="button"
          onClick={onSelect}
          className="w-full h-full flex items-center justify-center focus:outline-none focus:ring-2 focus:ring-ps-blue"
        >
          {photo.error || failed || !src ? (
            <div className="p-3 text-center space-y-1">
              <AlertTriangle size={20} className="mx-auto text-ps-warning" />
              <span className="block text-[11px] font-medium text-ps-muted">
                {photo.error ? 'Decode Error' : 'Preview unavailable'}
              </span>
            </div>
          ) : (
            <img
              src={src}
              alt={photo.fileName}
              loading="lazy"
              className="w-full h-full object-cover transition-transform duration-200 hover:scale-[1.02]"
              onError={() => setFailed(true)}
            />
          )}
        </button>

        {/* Format & Best tags */}
        <div className="absolute top-2 left-2 flex items-center gap-1.5 pointer-events-none">
          <span
            className={`text-[10px] font-mono font-semibold uppercase px-1.5 py-0.5 rounded-md ${
              photo.isRaw
                ? 'bg-slate-900/90 text-white'
                : 'bg-ps-card/90 text-ps-text border border-ps-border'
            }`}
          >
            {photo.isRaw ? 'CR2 RAW' : photo.format}
          </span>
          {isBestPhoto && (
            <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-md bg-ps-success text-white flex items-center gap-1 shadow-xs">
              <Award size={10} />
              Best
            </span>
          )}
        </div>

        {/* Selection Checkbox */}
        <button
          type="button"
          role="checkbox"
          aria-checked={isSelected}
          aria-label={`Select ${photo.fileName}`}
          onClick={(e) => {
            e.stopPropagation();
            onToggleSelect();
          }}
          title={isSelected ? 'Deselect photo' : 'Select photo for export'}
          className={`absolute top-2 right-2 w-6 h-6 rounded-md flex items-center justify-center border transition-all ${
            isSelected
              ? 'bg-ps-blue border-ps-blue text-white shadow-sm'
              : 'bg-ps-card/90 border-ps-border-strong text-transparent hover:border-ps-blue'
          }`}
        >
          <Check size={13} strokeWidth={3} />
        </button>

        {/* Bottom-right concise quality readout */}
        {photo.qualityScore !== null && (
          <div className="absolute bottom-2 right-2 px-2 py-0.5 rounded-md bg-slate-900/85 text-white text-[10px] font-mono tabular-nums pointer-events-none">
            Q:{photo.qualityScore.toFixed(0)} · S:{photo.sharpnessScore?.toFixed(0) ?? '-'}
          </div>
        )}
      </div>

      {/* File Identity & Metadata */}
      <div className="space-y-1 flex-1">
        <p className="text-[13px] font-semibold text-ps-navy truncate" title={photo.fileName}>
          {photo.fileName}
        </p>

        <p className="text-[11px] font-mono text-ps-muted truncate">
          {formatSize(photo.fileSize)}
          {photo.width && photo.height ? ` · ${photo.width}×${photo.height}` : ''}
          {photo.isBlurry ? ' · Blurry' : ''}
          {photo.exposureStatus !== 'Normal' && photo.exposureStatus !== 'Unknown'
            ? ` · ${photo.exposureStatus}`
            : ''}
        </p>

        <div className="flex items-center justify-between gap-2 pt-1.5">
          <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-md border ${statusTone}`}>
            {photo.selectionStatus}
          </span>

          {photo.duplicateGroup && (
            <button
              type="button"
              onClick={() => onCompareGroup?.(photo.duplicateGroup!)}
              title="Compare similar photos side-by-side"
              className="text-[11px] font-mono font-medium text-ps-blue hover:underline flex items-center gap-1"
            >
              <Copy size={11} />
              <span>{photo.duplicateGroup}</span>
            </button>
          )}
        </div>

        {photo.error && (
          <p className="text-[11px] text-ps-error pt-1 line-clamp-2" title={photo.error}>
            {photo.error}
          </p>
        )}
      </div>

      {/* Decision Action Row */}
      <div className="grid grid-cols-3 gap-1.5 mt-3 pt-2.5 border-t border-ps-border">
        <button
          type="button"
          onClick={() => onStatusChange(photo.id, 'Recommended')}
          title="Keep / Recommended"
          className={`py-1.5 rounded-lg text-[11px] font-semibold flex items-center justify-center gap-1 transition-colors ${
            photo.selectionStatus === 'Recommended'
              ? 'bg-ps-success text-white'
              : 'bg-ps-bg-soft text-ps-muted hover:bg-ps-success-bg hover:text-ps-success'
          }`}
        >
          <CheckCircle2 size={13} />
          <span>Keep</span>
        </button>
        <button
          type="button"
          onClick={() => onStatusChange(photo.id, 'Review')}
          title="Mark for Review"
          className={`py-1.5 rounded-lg text-[11px] font-semibold flex items-center justify-center gap-1 transition-colors ${
            photo.selectionStatus === 'Review'
              ? 'bg-ps-warning text-white'
              : 'bg-ps-bg-soft text-ps-muted hover:bg-ps-warn-bg hover:text-ps-warn-text'
          }`}
        >
          <Eye size={13} />
          <span>Review</span>
        </button>
        <button
          type="button"
          onClick={() => onStatusChange(photo.id, 'Rejected')}
          title="Reject photo"
          className={`py-1.5 rounded-lg text-[11px] font-semibold flex items-center justify-center gap-1 transition-colors ${
            photo.selectionStatus === 'Rejected'
              ? 'bg-ps-error text-white'
              : 'bg-ps-bg-soft text-ps-muted hover:bg-ps-error-bg hover:text-ps-error'
          }`}
        >
          <XCircle size={13} />
          <span>Reject</span>
        </button>
      </div>
    </article>
  );
}

export default function Gallery({
  photos,
  bestPhotoIds,
  selectedIds,
  sortMode,
  onSortModeChange,
  onSelectPhoto,
  onToggleSelect,
  onStatusChange,
  onCompareGroup,
}: GalleryProps) {
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [photos.length, sortMode]);

  if (photos.length === 0) {
    return (
      <div className="ps-card p-12 text-center space-y-2">
        <p className="text-sm font-semibold text-ps-navy">No photographs match this filter.</p>
        <p className="text-xs text-ps-muted">
          Switch category tabs above or import a folder containing CR2 RAW and JPEG images.
        </p>
      </div>
    );
  }

  const runningInTauri =
    isTauri() ||
    (typeof window !== 'undefined' &&
      ('__TAURI_INTERNALS__' in window || '__TAURI__' in window));

  const visiblePhotos = photos.slice(0, visibleCount);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-ps-muted font-mono tabular-nums">
          Showing <span className="font-semibold text-ps-navy">{visiblePhotos.length}</span> of{' '}
          <span className="font-semibold text-ps-navy">{photos.length}</span> photographs
        </p>

        <div className="flex items-center gap-2 text-xs">
          <label htmlFor="gallery-sort" className="text-ps-muted font-medium">
            Sort by:
          </label>
          <select
            id="gallery-sort"
            value={sortMode}
            onChange={(e) => onSortModeChange(e.target.value as SortMode)}
            className="bg-ps-card border border-ps-border rounded-lg px-2.5 py-1.5 text-ps-navy text-xs font-medium focus:outline-none focus:border-ps-blue"
          >
            <option value="name">File Name</option>
            <option value="quality">Best Quality Score</option>
            <option value="sharpness">Sharpness (Blur Detection)</option>
          </select>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
        {visiblePhotos.map((photo) => (
          <PhotoCard
            key={photo.id}
            photo={photo}
            runningInTauri={runningInTauri}
            isBestPhoto={bestPhotoIds.has(photo.id)}
            isSelected={selectedIds.has(photo.id)}
            onSelect={() => onSelectPhoto(photo)}
            onToggleSelect={() => onToggleSelect(photo.id)}
            onStatusChange={onStatusChange}
            onCompareGroup={onCompareGroup}
          />
        ))}
      </div>

      {visibleCount < photos.length && (
        <div className="pt-2 flex justify-center">
          <button
            type="button"
            onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}
            className="px-5 py-2.5 rounded-xl bg-ps-card hover:bg-ps-bg-soft text-ps-navy text-xs font-semibold border border-ps-border shadow-xs transition-colors"
          >
            Load More ({photos.length - visibleCount} remaining)
          </button>
        </div>
      )}
    </div>
  );
}
