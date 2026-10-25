interface PhotoItem {
  id: string;
  fileName: string;
  path: string;
  fileSize: number;
}

export default function Gallery({ photos }: { photos: PhotoItem[] }) {
  if (photos.length === 0) {
    return <div className="text-neutral-500 text-center mt-20">No photos imported.</div>;
  }

  return (
    <div className="grid grid-cols-4 gap-4">
      {photos.map((photo) => (
        <div key={photo.id} className="bg-neutral-800 p-2 rounded">
          <div className="aspect-square bg-neutral-900 rounded mb-2 flex items-center justify-center text-neutral-600 text-xs">
            Thumbnail
          </div>
          <p className="text-xs truncate" title={photo.fileName}>{photo.fileName}</p>
          <p className="text-[10px] text-neutral-400">{(photo.fileSize / 1024).toFixed(0)} KB</p>
        </div>
      ))}
    </div>
  );
}
