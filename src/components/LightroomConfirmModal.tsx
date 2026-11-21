import { useMemo, useState } from 'react';
import { Send, X, AlertTriangle, Settings2 } from 'lucide-react';
import type { PhotoItem } from '../types/photo';
import type { DuplicateStrategy, LightroomConfig } from '../types/lightroom';

interface LightroomConfirmModalProps {
  selectedPhotos: PhotoItem[];
  config: LightroomConfig;
  onCancel: () => void;
  onOpenSettings: () => void;
  onConfirm: (duplicateStrategy: DuplicateStrategy) => void;
}

export default function LightroomConfirmModal({
  selectedPhotos,
  config,
  onCancel,
  onOpenSettings,
  onConfirm,
}: LightroomConfirmModalProps) {
  const [strategy, setStrategy] = useState<DuplicateStrategy>(config.duplicateStrategy || 'skip');

  const formatBreakdown = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const p of selectedPhotos) {
      const fmt = p.format.toUpperCase();
      counts[fmt] = (counts[fmt] || 0) + 1;
    }
    return Object.entries(counts);
  }, [selectedPhotos]);

  const totalBytes = useMemo(
    () => selectedPhotos.reduce((acc, p) => acc + p.fileSize, 0),
    [selectedPhotos],
  );

  const hasWatchedFolder = config.watchedFolder.trim().length > 0;

  return (
    <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
      <div className="w-full max-w-lg bg-neutral-950 border border-neutral-800 rounded-xl shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-neutral-800 bg-neutral-900">
          <h2 className="text-base font-semibold text-neutral-100">
            Send Selected Photos to Lightroom Classic
          </h2>
          <button
            onClick={onCancel}
            className="p-1 rounded hover:bg-neutral-800 text-neutral-400"
            aria-label="Cancel"
          >
            <X size={18} />
          </button>
        </div>

        <div className="p-5 space-y-4 text-xs">
          <div className="grid grid-cols-2 gap-3">
            <div className="p-3 rounded-lg bg-neutral-900 border border-neutral-800">
              <span className="text-neutral-400 block">Selected Photographs</span>
              <span className="text-lg font-semibold text-neutral-100">
                {selectedPhotos.length}
              </span>
            </div>
            <div className="p-3 rounded-lg bg-neutral-900 border border-neutral-800">
              <span className="text-neutral-400 block">Total Original Size</span>
              <span className="text-lg font-semibold text-neutral-100">
                {(totalBytes / (1024 * 1024)).toFixed(1)} MB
              </span>
            </div>
          </div>

          <div className="p-3 rounded-lg bg-neutral-900 border border-neutral-800 space-y-1.5">
            <span className="text-neutral-400 block">Original File Formats Included</span>
            <div className="flex flex-wrap gap-1.5">
              {formatBreakdown.map(([fmt, count]) => (
                <span
                  key={fmt}
                  className="px-2 py-0.5 rounded bg-neutral-800 text-neutral-100 font-mono"
                >
                  {fmt}: {count}
                </span>
              ))}
            </div>
            <p className="text-[11px] text-emerald-400 pt-1">
              Original source files (e.g. .CR2, .JPG, .PNG) are copied safely without altering or
              deleting your source photographs.
            </p>
          </div>

          <div className="p-3 rounded-lg bg-neutral-900 border border-neutral-800 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-neutral-400">Lightroom Watched Folder</span>
              <button
                type="button"
                onClick={onOpenSettings}
                className="text-blue-400 hover:text-blue-300 flex items-center gap-1"
              >
                <Settings2 size={12} />
                Configure
              </button>
            </div>
            {hasWatchedFolder ? (
              <p className="font-mono text-neutral-100 break-all">{config.watchedFolder}</p>
            ) : (
              <div className="flex items-center gap-1.5 text-amber-400">
                <AlertTriangle size={14} />
                <span>No Watched Folder configured yet. Please configure one first.</span>
              </div>
            )}
          </div>

          <div className="space-y-1">
            <label className="block text-neutral-300 font-medium">
              If filename already exists in Watched Folder:
            </label>
            <select
              value={strategy}
              onChange={(e) => setStrategy(e.target.value as DuplicateStrategy)}
              className="w-full bg-neutral-900 border border-neutral-800 rounded px-3 py-2 text-neutral-100 text-xs"
            >
              <option value="skip">Skip duplicate without overwriting (Safe default)</option>
              <option value="rename">Copy with unique suffix (e.g. _1)</option>
            </select>
          </div>
        </div>

        <div className="px-5 py-3.5 border-t border-neutral-800 bg-neutral-900 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-2 rounded bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-xs"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!hasWatchedFolder || selectedPhotos.length === 0}
            onClick={() => onConfirm(strategy)}
            className="px-4 py-2 rounded bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium flex items-center gap-1.5 disabled:opacity-40"
          >
            <Send size={14} />
            Confirm &amp; Send ({selectedPhotos.length})
          </button>
        </div>
      </div>
    </div>
  );
}
