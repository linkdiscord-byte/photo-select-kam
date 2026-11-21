import { useEffect, useState } from 'react';
import { convertFileSrc, isTauri } from '@tauri-apps/api/core';
import { Award, AlertTriangle, Check, CheckCircle2, XCircle } from 'lucide-react';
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
}

function PhotoCard({
  photo,
  runningInTauri,
  isBestPhoto,
  isSelected,
  onSelect,
  onToggleSelect,
  onStatusChange,
}: {
  photo: PhotoItem;
  runningInTauri: boolean;
  isBestPhoto: boolean;
  isSelected: boolean;
  onSelect: () => void;
  onToggleSelect: () => void;
  onStatusChange: (id: string, status: SelectionStatus) => void;
}) {
  const [failed, setFailed] = useState(false);

  const resolvedSource = photo.thumbnailPath || (!photo.isRaw ? photo.path : null);
  const src =
    resolvedSource && runningInTauri ? convertFileSrc(resolvedSource) : resolvedSource;

  const statusBadgeClass =
    photo.selectionStatus === 'Recommended'
      ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
      : photo.selectionStatus === 'Rejected'
        ? 'bg-red-500/20 text-red-300 border-red-500/40'
        : 'bg-amber-500/20 text-amber-300 border-amber-500/40';

  return (
    <div
      className={`bg-neutral-900 border p-2.5 rounded-lg flex flex-col transition-colors ${
        isSelected
          ? 'border-blue-500 ring-1 ring-blue-500/40'
          : 'border-neutral-800 hover:border-neutral-700'
      }`}
    >
      <div className="relative aspect-square bg-neutral-950 rounded mb-2 overflow-hidden">
        <button
          type="button"
          onClick={onSelect}
          className="w-full h-full flex items-center justify-center text-neutral-500 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500"
        >
          {photo.error || failed || !src ? (
            <div className="p-2 text-center">
              <AlertTriangle size={20} className="mx-auto mb-1 text-amber-400" />
              <span className="block text-[11px] text-neutral-400">
                {photo.error ? 'Decode Error' : 'Preview unavailable'}
              </span>
            </div>
          ) : (
            <img
              src={src}
              alt={photo.fileName}
              loading="lazy"
              className="w-full h-full object-cover"
              onError={() => setFailed(true)}
            />
          )}
        </button>

        <div className="absolute top-1.5 left-1.5 flex gap-1 pointer-events-none">
          <span
            className={`text-[10px] uppercase px-1.5 py-0.5 rounded font-mono ${
              photo.isRaw
                ? 'bg-indigo-600/90 text-white'
                : 'bg-neutral-900/80 text-neutral-200'
            }`}
          >
            {photo.isRaw ? 'CR2 RAW' : photo.format}
          </span>
          {isBestPhoto && (
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-600/90 text-white flex items-center gap-0.5">
              <Award size={10} />
              Best
            </span>
          )}
        </div>

        <button
          type="button"
          role="checkbox"
          aria-checked={isSelected}
          aria-label={`Select ${photo.fileName} for Lightroom export`}
          onClick={(e) => {
            e.stopPropagation();
            onToggleSelect();
          }}
          title={isSelected ? 'Deselect photo' : 'Select photo for Lightroom'}
          className={`absolute top-1.5 right-1.5 w-6 h-6 rounded flex items-center justify-center border transition-colors ${
            isSelected
              ? 'bg-blue-600 border-blue-400 text-white shadow'
              : 'bg-black/65 border-neutral-500/80 text-transparent hover:border-white hover:bg-black/80'
          }`}
        >
          <Check size={13} strokeWidth={3} />
        </button>

        {photo.qualityScore !== null && (
          <span className="absolute bottom-1.5 right-1.5 text-[10px] font-mono px-1.5 py-0.5 rounded bg-black/75 text-neutral-100 pointer-events-none">
            Q:{photo.qualityScore.toFixed(0)} · S:{photo.sharpnessScore?.toFixed(0) ?? '-'}
          </span>
        )}
      </div>

      <p className="text-xs font-medium truncate text-neutral-100" title={photo.fileName}>
        {photo.fileName}
      </p>

      <div className="flex items-center justify-between text-[10px] text-neutral-400 mt-0.5">
        <span>
          {(photo.fileSize / 1024 / 1024 >= 1
            ? `${(photo.fileSize / (1024 * 1024)).toFixed(1)} MB`
            : `${(photo.fileSize / 1024).toFixed(0)} KB`)}
          {photo.width && photo.height ? ` · ${photo.width}×${photo.height}` : ''}
        </span>
      </div>

      <div className="flex items-center gap-1 mt-2 flex-wrap">
        <span className={`text-[10px] px-1.5 py-0.5 rounded border ${statusBadgeClass}`}>
          {photo.selectionStatus}
        </span>
        {photo.isBlurry && (
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-red-950/70 text-red-300 border border-red-900/60">
            Blurry
          </span>
        )}
        {photo.exposureStatus !== 'Normal' && photo.exposureStatus !== 'Unknown' && (
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-950/70 text-amber-300 border border-amber-900/60">
            {photo.exposureStatus}
          </span>
        )}
        {photo.duplicateGroup && (
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-950/70 text-blue-300 border border-blue-900/60">
            {photo.duplicateGroup}
          </span>
        )}
      </div>

      {photo.error && (
        <p className="text-[10px] text-amber-400 mt-1.5 line-clamp-2" title={photo.error}>
          {photo.error}
        </p>
      )}

      <div className="grid grid-cols-3 gap-1 mt-2 pt-2 border-t border-neutral-800/80">
        <button
          type="button"
          onClick={() => onStatusChange(photo.id, 'Recommended')}
          title="Mark Recommended"
          className={`py-1 rounded flex items-center justify-center ${
            photo.selectionStatus === 'Recommended'
              ? 'bg-emerald-600/25 text-emerald-300'
              : 'text-neutral-500 hover:bg-neutral-800 hover:text-neutral-200'
          }`}
        >
          <CheckCircle2 size={13} />
        </button>
        <button
          type="button"
          onClick={() => onStatusChange(photo.id, 'Review')}
          title="Mark Review"
          className={`py-1 rounded flex items-center justify-center ${
            photo.selectionStatus === 'Review'
              ? 'bg-amber-600/25 text-amber-300'
              : 'text-neutral-500 hover:bg-neutral-800 hover:text-neutral-200'
          }`}
        >
          <AlertTriangle size={13} />
        </button>
        <button
          type="button"
          onClick={() => onStatusChange(photo.id, 'Rejected')}
          title="Mark Rejected"
          className={`py-1 rounded flex items-center justify-center ${
            photo.selectionStatus === 'Rejected'
              ? 'bg-red-600/25 text-red-300'
              : 'text-neutral-500 hover:bg-neutral-800 hover:text-neutral-200'
          }`}
        >
          <XCircle size={13} />
        </button>
      </div>
    </div>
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
}: GalleryProps) {
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [photos.length, sortMode]);

  if (photos.length === 0) {
    return (
      <div className="text-neutral-500 text-center mt-24">
        <p className="text-sm">No photos to display.</p>
        <p className="text-xs text-neutral-600 mt-1">
          Select a folder containing Canon CR2, JPEG, PNG, or WebP photographs.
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
    <div>
      <div className="flex items-center justify-between mb-4">
        <div className="text-xs text-neutral-400">
          Showing <span className="text-neutral-200 font-medium">{visiblePhotos.length}</span> of{' '}
          <span className="text-neutral-200 font-medium">{photos.length}</span> photographs
        </div>

        <div className="flex items-center gap-2 text-xs">
          <span className="text-neutral-400">Sort by:</span>
          <select
            value={sortMode}
            onChange={(e) => onSortModeChange(e.target.value as SortMode)}
            className="bg-neutral-900 border border-neutral-800 rounded px-2 py-1 text-neutral-200 text-xs"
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
          />
        ))}
      </div>

      {visibleCount < photos.length && (
        <div className="mt-6 flex justify-center">
          <button
            type="button"
            onClick={() => setVisibleCount((c) => c + PAGE_SIZE)}
            className="px-4 py-2 rounded bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-xs border border-neutral-700"
          >
            Load More ({photos.length - visibleCount} remaining)
          </button>
        </div>
      )}
    </div>
  );
}
