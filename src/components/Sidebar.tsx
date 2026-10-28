import { useState } from 'react';
import { Loader2, FolderOpen } from 'lucide-react';
// Jika versi berhasil Anda menggunakan import statis, pakai ini:
import { open } from '@tauri-apps/plugin-dialog';
import { invoke } from '@tauri-apps/api/core';

export default function Sidebar({ onPhotosLoaded }: { onPhotosLoaded: (photos: any[]) => void }) {
  const [isLoading, setIsLoading] = useState(false);

  const handleOpenFolder = async () => {
    console.log("DEBUG: Tombol ditekan");
    setIsLoading(true);
    try {
      console.log("DEBUG: Mencoba membuka dialog...");
      const selected = await open({
        directory: true,
        multiple: false,
        title: 'Select Photo Folder',
      });
      console.log("DEBUG: Dialog ditutup, hasil:", selected);

      if (typeof selected === 'string') {
        console.log("DEBUG: Memanggil invoke...");
        const photos = await invoke('get_photos', { folderPath: selected });
        console.log("DEBUG: Berhasil invoke, data:", photos);
        onPhotosLoaded(photos as any[]);
      }
    } catch (e) {
      console.error("DEBUG: ERROR TERJADI:", e);
      alert('Error: ' + String(e));
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <aside className="w-64 border-r border-neutral-800 bg-neutral-900 p-4 flex flex-col h-screen">
      <button onClick={handleOpenFolder} className="bg-blue-600 p-2 text-white">
        {isLoading ? 'Scanning...' : 'Open Photo Folder'}
      </button>
    </aside>
  );
}