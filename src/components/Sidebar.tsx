import { useState } from 'react';
import { Loader2, FolderOpen } from 'lucide-react';
// Jika versi berhasil Anda menggunakan import statis, pakai ini:
import { open } from '@tauri-apps/plugin-dialog';
import { invoke } from '@tauri-apps/api/core';

export default function Sidebar({ onPhotosLoaded }: { onPhotosLoaded: (photos: any[]) => void }) {
  const [isLoading, setIsLoading] = useState(false);

  const handleOpenFolder = async () => {
    // Check if running in Tauri environment
    const isTauri = typeof window !== 'undefined' && (window as any).__TAURI__;

    if (!isTauri) {
      alert('This feature is only available in the native Windows application.');
      return;
    }

    setIsLoading(true);
    try {
      // Import Tauri v2 plugins dynamically to prevent browser build errors
      const { open } = await import('@tauri-apps/plugin-dialog');
      const { invoke } = await import('@tauri-apps/api/core');
      
      // Official folder picker implementation
      const selected = await open({
        directory: true,
        multiple: false,
        title: 'Select Photo Folder',
      });
      console.log("DEBUG: Dialog ditutup, hasil:", selected);

      if (typeof selected === 'string') {
        setSelectedFolder(selected);
        
        // Invoke backend Rust command
        const photos: PhotoItem[] = await invoke('get_photos', { folderPath: selected });
        onPhotosLoaded(photos);
      }
    } catch (e) {
      console.error('Failed to open folder picker:', e);
      alert('Error accessing folder. Please ensure you have appropriate permissions.');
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
      </div>
    </aside>
  );
}