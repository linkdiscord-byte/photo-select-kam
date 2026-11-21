import { useState } from 'react';
import { convertFileSrc, isTauri } from '@tauri-apps/api/core';

interface PhotoItem {
  id: string;
  fileName: string;
  path: string;
  fileSize: number;
}

function PhotoCard({ photo, runningInTauri }: { photo: PhotoItem; runningInTauri: boolean }) {
  const [failed, setFailed] = useState(false);
  const src = runningInTauri ? convertFileSrc(photo.path) : photo.path;

  return (
    <div className="bg-neutral-800 p-2 rounded">
      <div className="aspect-square bg-neutral-900 rounded mb-2 flex items-center justify-center overflow-hidden text-neutral-600 text-xs">
        {failed ? (
          <span>Preview unavailable</span>
        ) : (
          <img
            src={src}
            alt={photo.fileName}
            loading="lazy"
            className="w-full h-full object-cover"
            onError={() => setFailed(true)}
          />
        )}
      </div>
      <p className="text-xs truncate" title={photo.fileName}>
        {photo.fileName}
      </p>
      <p className="text-[10px] text-neutral-400">{(photo.fileSize / 1024).toFixed(0)} KB</p>
    </div>
  );
}

export default function Gallery({ photos }: { photos: PhotoItem[] }) {
  if (photos.length === 0) {
    return <div className="text-neutral-500 text-center mt-20">No photos imported.</div>;
  }

  const runningInTauri =
    isTauri() ||
    (typeof window !== 'undefined' &&
      ('__TAURI_INTERNALS__' in window || '__TAURI__' in window));

  return (
    <div className="grid grid-cols-4 gap-4">
      {photos.map((photo) => (
        <PhotoCard key={photo.id} photo={photo} runningInTauri={runningInTauri} />
      ))}
    </div>
  );
}
