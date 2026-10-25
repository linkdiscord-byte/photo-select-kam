/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useState } from 'react';
import Sidebar from './components/Sidebar';
import Gallery from './components/Gallery';

interface PhotoItem {
  id: string;
  fileName: string;
  path: string;
  fileSize: number;
}

export default function App() {
  const [photos, setPhotos] = useState<PhotoItem[]>([]);

  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100 flex">
      <Sidebar onPhotosLoaded={setPhotos} />
      <main className="flex-1 p-6">
        <Gallery photos={photos} />
      </main>
    </div>
  );
}
