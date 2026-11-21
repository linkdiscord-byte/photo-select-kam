/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useMemo, useState } from 'react';
import Sidebar from './components/Sidebar';
import Gallery from './components/Gallery';
import PhotoPreviewModal from './components/PhotoPreviewModal';
import {
  DEFAULT_THRESHOLDS,
  type FilterMode,
  type PhotoItem,
  type QualityThresholds,
  type SelectionStatus,
  type SortMode,
} from './types/photo';

export default function App() {
  const [photos, setPhotos] = useState<PhotoItem[]>([]);
  const [activeFilter, setActiveFilter] = useState<FilterMode>('All');
  const [sortMode, setSortMode] = useState<SortMode>('name');
  const [thresholds, setThresholds] = useState<QualityThresholds>(DEFAULT_THRESHOLDS);
  const [selectedPhotoId, setSelectedPhotoId] = useState<string | null>(null);

  const handlePhotosLoaded = (loaded: PhotoItem[]) => {
    setPhotos(loaded);
    setActiveFilter('All');
    setSelectedPhotoId(null);
  };

  const handleStatusChange = (id: string, status: SelectionStatus) => {
    setPhotos((prev) =>
      prev.map((p) => (p.id === id ? { ...p, selectionStatus: status } : p)),
    );
  };

  const bestPhotoIds = useMemo(() => {
    const ids = new Set<string>();
    const valid = photos.filter((p) => !p.error && p.qualityScore !== null);
    if (valid.length === 0) return ids;

    // Group-wise best photo for duplicate sets, plus overall top-scoring recommended photo(s)
    const byGroup = new Map<string, PhotoItem[]>();
    let topOverallScore = -1;

    for (const p of valid) {
      if ((p.qualityScore ?? 0) > topOverallScore) {
        topOverallScore = p.qualityScore ?? 0;
      }
      if (p.duplicateGroup) {
        const list = byGroup.get(p.duplicateGroup) || [];
        list.push(p);
        byGroup.set(p.duplicateGroup, list);
      }
    }

    for (const groupPhotos of byGroup.values()) {
      const winner = groupPhotos.reduce((best, cur) =>
        (cur.qualityScore ?? 0) > (best.qualityScore ?? 0) ? cur : best,
      );
      if (!winner.isBlurry) {
        ids.add(winner.id);
      }
    }

    if (topOverallScore > 0) {
      for (const p of valid) {
        if (
          !p.isBlurry &&
          p.selectionStatus === 'Recommended' &&
          (p.qualityScore ?? 0) >= topOverallScore - 1.5
        ) {
          ids.add(p.id);
        }
      }
    }

    return ids;
  }, [photos]);

  const filteredAndSortedPhotos = useMemo(() => {
    const filtered = photos.filter((p) => {
      switch (activeFilter) {
        case 'Recommended':
          return p.selectionStatus === 'Recommended';
        case 'Review':
          return p.selectionStatus === 'Review';
        case 'Rejected':
          return p.selectionStatus === 'Rejected';
        case 'RAW':
          return p.isRaw;
        case 'Blurry':
          return p.isBlurry;
        case 'Duplicates':
          return p.duplicateGroup !== null;
        case 'Errors':
          return p.error !== null;
        default:
          return true;
      }
    });

    if (sortMode === 'quality') {
      return [...filtered].sort(
        (a, b) => (b.qualityScore ?? -1) - (a.qualityScore ?? -1),
      );
    }
    if (sortMode === 'sharpness') {
      return [...filtered].sort(
        (a, b) => (b.sharpnessScore ?? -1) - (a.sharpnessScore ?? -1),
      );
    }
    return filtered;
  }, [photos, activeFilter, sortMode]);

  const selectedIndex = useMemo(
    () =>
      selectedPhotoId
        ? filteredAndSortedPhotos.findIndex((p) => p.id === selectedPhotoId)
        : -1,
    [filteredAndSortedPhotos, selectedPhotoId],
  );

  const selectedPhoto =
    selectedIndex >= 0 ? filteredAndSortedPhotos[selectedIndex] : null;

  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100 flex">
      <Sidebar
        photos={photos}
        activeFilter={activeFilter}
        thresholds={thresholds}
        onFilterChange={setActiveFilter}
        onThresholdsChange={setThresholds}
        onPhotosLoaded={handlePhotosLoaded}
      />
      <main className="flex-1 p-6 overflow-y-auto">
        <Gallery
          photos={filteredAndSortedPhotos}
          bestPhotoIds={bestPhotoIds}
          sortMode={sortMode}
          onSortModeChange={setSortMode}
          onSelectPhoto={(photo) => setSelectedPhotoId(photo.id)}
          onStatusChange={handleStatusChange}
        />
      </main>

      {selectedPhoto && (
        <PhotoPreviewModal
          photo={selectedPhoto}
          hasPrev={selectedIndex > 0}
          hasNext={selectedIndex < filteredAndSortedPhotos.length - 1}
          isBestPhoto={bestPhotoIds.has(selectedPhoto.id)}
          onClose={() => setSelectedPhotoId(null)}
          onPrev={() =>
            selectedIndex > 0 &&
            setSelectedPhotoId(filteredAndSortedPhotos[selectedIndex - 1].id)
          }
          onNext={() =>
            selectedIndex < filteredAndSortedPhotos.length - 1 &&
            setSelectedPhotoId(filteredAndSortedPhotos[selectedIndex + 1].id)
          }
          onStatusChange={handleStatusChange}
        />
      )}
    </div>
  );
}
