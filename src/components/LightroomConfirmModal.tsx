import { useMemo, useState } from 'react';
import { AlertTriangle, Send, Settings2, X } from 'lucide-react';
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
    <div className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-lg bg-ps-card border border-ps-border rounded-2xl shadow-xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-ps-border bg-ps-bg-soft">
          <h2 className="text-base font-bold text-ps-navy">
            Send Selected Photos to Lightroom Classic
          </h2>
          <button
            type="button"
            onClick={onCancel}
            className="p-1.5 rounded-lg hover:bg-ps-bg text-ps-muted hover:text-ps-navy"
            aria-label="Cancel"
          >
            <X size={18} />
          </button>
        </div>

        <div className="p-5 space-y-4 text-xs">
          <div className="grid grid-cols-2 gap-3">
            <div className="p-3.5 rounded-xl bg-ps-bg-soft border border-ps-border">
              <span className="text-ps-muted block">Selected Photographs</span>
              <span className="text-xl font-bold font-mono text-ps-navy">
                {selectedPhotos.length}
              </span>
            </div>
            <div className="p-3.5 rounded-xl bg-ps-bg-soft border border-ps-border">
              <span className="text-ps-muted block">Total Original Size</span>
              <span className="text-xl font-bold font-mono text-ps-navy">
                {(totalBytes / (1024 * 1024)).toFixed(1)} MB
              </span>
            </div>
          </div>

          <div className="p-3.5 rounded-xl bg-ps-bg-soft border border-ps-border space-y-2">
            <span className="text-ps-muted font-medium block">Original File Formats Included</span>
            <div className="flex flex-wrap gap-1.5">
              {formatBreakdown.map(([fmt, count]) => (
                <span
                  key={fmt}
                  className="px-2 py-0.5 rounded-md bg-ps-card border border-ps-border text-ps-navy font-mono font-semibold"
                >
                  {fmt}: {count}
                </span>
              ))}
            </div>
            <p className="text-[11px] text-ps-success font-medium pt-0.5">
              Original source files (.CR2, .JPG, .PNG) are copied atomically without altering or
              deleting your source photographs.
            </p>
          </div>

          <div className="p-3.5 rounded-xl bg-ps-bg-soft border border-ps-border space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-ps-muted font-medium">Lightroom Watched Folder</span>
              <button
                type="button"
                onClick={onOpenSettings}
                className="text-ps-blue hover:underline font-semibold flex items-center gap-1"
              >
                <Settings2 size={12} />
                Configure
              </button>
            </div>
            {hasWatchedFolder ? (
              <p className="font-mono text-ps-navy break-all">{config.watchedFolder}</p>
            ) : (
              <div className="flex items-center gap-1.5 text-ps-warn-text">
                <AlertTriangle size={14} />
                <span>No Watched Folder configured yet. Configure it on the Export screen.</span>
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <label className="block text-ps-navy font-semibold">
              If filename already exists in Watched Folder:
            </label>
            <select
              value={strategy}
              onChange={(e) => setStrategy(e.target.value as DuplicateStrategy)}
              className="w-full bg-ps-card border border-ps-border rounded-xl px-3 py-2 text-ps-navy text-xs focus:outline-none focus:border-ps-blue"
            >
              <option value="skip">Skip duplicate without overwriting (Safe default)</option>
              <option value="rename">Copy with unique suffix (e.g. _1)</option>
            </select>
          </div>
        </div>

        <div className="px-5 py-3.5 border-t border-ps-border bg-ps-bg-soft flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-2 rounded-xl bg-ps-card hover:bg-ps-bg border border-ps-border text-ps-text text-xs font-semibold"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!hasWatchedFolder || selectedPhotos.length === 0}
            onClick={() => onConfirm(strategy)}
            className="px-4 py-2 rounded-xl bg-ps-blue hover:bg-ps-blue-hover text-white text-xs font-semibold flex items-center gap-1.5 disabled:opacity-45"
          >
            <Send size={14} />
            Confirm &amp; Send ({selectedPhotos.length})
          </button>
        </div>
      </div>
    </div>
  );
}
