import { ArrowRight, CheckSquare, Copy } from 'lucide-react';
import Gallery from './Gallery';
import type { FilterMode, PhotoItem, SelectionStatus, SortMode } from '../types/photo';

interface ReviewScreenProps {
  allPhotos: PhotoItem[];
  filteredPhotos: PhotoItem[];
  activeFilter: FilterMode;
  sortMode: SortMode;
  bestPhotoIds: Set<string>;
  selectedIds: Set<string>;
  duplicateGroupIds: string[];
  onFilterChange: (filter: FilterMode) => void;
  onSortModeChange: (sort: SortMode) => void;
  onSelectPhoto: (photo: PhotoItem) => void;
  onToggleSelect: (id: string) => void;
  onStatusChange: (id: string, status: SelectionStatus) => void;
  onSelectRecommended: () => void;
  onSelectVisible: () => void;
  onClearSelection: () => void;
  onOpenCompareGroup: (groupId: string) => void;
  onProceedToExport: () => void;
}

export default function ReviewScreen({
  allPhotos,
  filteredPhotos,
  activeFilter,
  sortMode,
  bestPhotoIds,
  selectedIds,
  duplicateGroupIds,
  onFilterChange,
  onSortModeChange,
  onSelectPhoto,
  onToggleSelect,
  onStatusChange,
  onSelectRecommended,
  onSelectVisible,
  onClearSelection,
  onOpenCompareGroup,
  onProceedToExport,
}: ReviewScreenProps) {
  const counts: Record<FilterMode, number> = {
    All: allPhotos.length,
    Recommended: allPhotos.filter((p) => p.selectionStatus === 'Recommended').length,
    Review: allPhotos.filter((p) => p.selectionStatus === 'Review').length,
    Rejected: allPhotos.filter((p) => p.selectionStatus === 'Rejected').length,
    Blurry: allPhotos.filter((p) => p.isBlurry).length,
    Duplicates: allPhotos.filter((p) => p.duplicateGroup !== null).length,
    RAW: allPhotos.filter((p) => p.isRaw).length,
    Errors: allPhotos.filter((p) => p.error !== null).length,
  };

  const tabs: { id: FilterMode; label: string }[] = [
    { id: 'All', label: 'All Photos' },
    { id: 'Recommended', label: 'Recommended' },
    { id: 'Review', label: 'Review' },
    { id: 'Rejected', label: 'Rejected' },
    { id: 'Blurry', label: 'Blurry Detected' },
    { id: 'Duplicates', label: 'Similar / Pairs' },
    { id: 'RAW', label: 'Canon CR2 RAW' },
  ];

  if (counts.Errors > 0) {
    tabs.push({ id: 'Errors', label: 'Decode Errors' });
  }

  return (
    <div className="max-w-[1340px] mx-auto space-y-5">
      {/* Review Workspace Toolbar */}
      <section className="ps-card p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold text-ps-navy">5. Review &amp; Select Photos</h1>
            <p className="text-xs text-ps-muted">
              Inspect scores, compare similar bursts side-by-side, and mark photographs for export.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onSelectRecommended}
              className="px-3 py-2 rounded-xl bg-ps-bg-soft hover:bg-ps-bg border border-ps-border text-xs font-semibold text-ps-navy flex items-center gap-1.5"
            >
              <CheckSquare size={14} className="text-ps-success" />
              <span>Select Recommended ({counts.Recommended})</span>
            </button>

            <button
              type="button"
              onClick={onSelectVisible}
              className="px-3 py-2 rounded-xl bg-ps-bg-soft hover:bg-ps-bg border border-ps-border text-xs font-semibold text-ps-text"
            >
              Select Visible
            </button>

            <button
              type="button"
              disabled={selectedIds.size === 0}
              onClick={onClearSelection}
              className="px-3 py-2 rounded-xl bg-ps-bg-soft hover:bg-ps-bg border border-ps-border text-xs font-semibold text-ps-muted disabled:opacity-45"
            >
              Clear ({selectedIds.size})
            </button>

            {duplicateGroupIds.length > 0 && (
              <button
                type="button"
                onClick={() => onOpenCompareGroup(duplicateGroupIds[0])}
                className="px-3.5 py-2 rounded-xl bg-ps-bg hover:bg-ps-border border border-ps-border-strong text-xs font-semibold text-ps-blue flex items-center gap-1.5"
              >
                <Copy size={14} />
                <span>Compare Similar ({duplicateGroupIds.length} sets)</span>
              </button>
            )}

            <button
              type="button"
              onClick={onProceedToExport}
              className="px-4 py-2 rounded-xl bg-ps-blue hover:bg-ps-blue-hover text-white text-xs font-semibold flex items-center gap-2 shadow-xs"
            >
              <span>Export ({selectedIds.size} selected)</span>
              <ArrowRight size={14} />
            </button>
          </div>
        </div>

        {/* Category Filter Tabs */}
        <div className="flex flex-wrap items-center gap-1.5 pt-3 border-t border-ps-border">
          {tabs.map((tab) => {
            const active = activeFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onFilterChange(tab.id)}
                className={`px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-2 transition-colors ${
                  active
                    ? 'bg-ps-blue text-white shadow-xs'
                    : 'bg-ps-bg-soft text-ps-text hover:bg-ps-bg border border-ps-border'
                }`}
              >
                <span>{tab.label}</span>
                <span
                  className={`font-mono text-[11px] px-1.5 py-0.2 rounded ${
                    active ? 'bg-white/20 text-white' : 'bg-ps-card text-ps-muted'
                  }`}
                >
                  {counts[tab.id]}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Photo Grid */}
      <Gallery
        photos={filteredPhotos}
        bestPhotoIds={bestPhotoIds}
        selectedIds={selectedIds}
        sortMode={sortMode}
        onSortModeChange={onSortModeChange}
        onSelectPhoto={onSelectPhoto}
        onToggleSelect={onToggleSelect}
        onStatusChange={onStatusChange}
        onCompareGroup={onOpenCompareGroup}
      />
    </div>
  );
}
