import { useState } from 'react';
import { Loader2, FolderOpen } from 'lucide-react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';

interface PhotoItem {
  id: string;
  fileName: string;
  path: string;
  fileSize: number;
}

export default function Sidebar({ onPhotosLoaded }: { onPhotosLoaded: (photos: PhotoItem[]) => void }) {
  const [selectedFolder, setSelectedFolder] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleOpenFolder = async () => {
    setErrorMessage(null);

    const runningInTauri =
      isTauri() ||
      (typeof window !== 'undefined' &&
        ('__TAURI_INTERNALS__' in window || '__TAURI__' in window));

    if (!runningInTauri) {
      setErrorMessage('This feature is only available in the native Windows application.');
      return;
    }

    setIsLoading(true);
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: 'Select Photo Folder',
      });

      if (typeof selected === 'string') {
        setSelectedFolder(selected);
        const photos = await invoke<PhotoItem[]>('get_photos', { folderPath: selected });
        onPhotosLoaded(photos);
        if (photos.length === 0) {
          setErrorMessage('No supported photos (JPG, PNG, WebP) found in this folder.');
        }
      }
    } catch (e) {
      console.error('Failed to open folder picker:', e);
      setErrorMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <aside className="w-64 border-r border-neutral-800 bg-neutral-900 p-4 flex flex-col h-screen">
      <h1 className="text-xl font-bold mb-8 text-neutral-50">PhotoSelect AI</h1>

      <div className="mb-8">
        <button
          onClick={handleOpenFolder}
          disabled={isLoading}
          className="w-full bg-blue-600 hover:bg-blue-700 text-white py-2 px-4 rounded flex items-center justify-center gap-2 disabled:bg-neutral-700"
        >
          {isLoading ? <Loader2 size={18} className="animate-spin" /> : <FolderOpen size={18} />}
          {isLoading ? 'Scanning...' : (selectedFolder ? 'Change Folder' : 'Open Photo Folder')}
        </button>
        {selectedFolder && (
          <p className="text-xs text-neutral-400 mt-2 truncate" title={selectedFolder}>
            {selectedFolder}
          </p>
        )}
        {errorMessage && (
          <p className="text-xs text-amber-400 mt-2 break-words">{errorMessage}</p>
        )}
      </div>
    </aside>
  );
}
