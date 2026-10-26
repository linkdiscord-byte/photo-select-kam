import { useState } from 'react';
import { Loader2, FolderOpen } from 'lucide-react';

interface PhotoItem {
  id: string;
  fileName: string;
  path: string;
  fileSize: number;
}

export default function Sidebar({ onPhotosLoaded }: { onPhotosLoaded: (photos: PhotoItem[]) => void }) {
  const [selectedFolder, setSelectedFolder] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  const handlePickFolder = async () => {
    // Check if running in Tauri environment
    const isTauri = typeof window !== 'undefined' && (window as any).__TAURI__;

    if (!isTauri) {
      alert('This feature only works in the desktop application.');
      return;
    }

    setIsLoading(true);
    try {
      // Dynamic imports to ensure compatibility with Tauri 2 and avoid Vite errors
      const { open } = await import('@tauri-apps/plugin-dialog');
      const { invoke } = await import('@tauri-apps/api/core');
      
      const selected = await open({
        directory: true,
        multiple: false,
        title: 'Select Photo Folder',
      });

      if (typeof selected === 'string') {
        setSelectedFolder(selected);
        // Invoke the backend Rust command 'get_photos'
        const photos: PhotoItem[] = await invoke('get_photos', { folderPath: selected });
        onPhotosLoaded(photos);
      }
    } catch (e) {
      console.error('Failed to open folder picker:', e);
      alert('Tauri filesystem API error or folder access denied.');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <aside className="w-64 border-r border-neutral-800 bg-neutral-900 p-4 flex flex-col h-screen">
      <h1 className="text-xl font-bold mb-8 text-neutral-50">PhotoSelect AI</h1>
      
      <div className="mb-8">
        <button 
          onClick={handlePickFolder}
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
      </div>

      <div className="mt-auto space-y-3 border-t border-neutral-800 pt-4">
        {/* Status items */}
      </div>
    </aside>
  );
}
