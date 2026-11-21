import { useEffect, useMemo, useState } from 'react';
import {
  Loader2,
  FolderOpen,
  Download,
  Trash2,
  XOctagon,
  SlidersHorizontal,
  RefreshCw,
  Settings2,
  Cpu,
  Gauge,
} from 'lucide-react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { open, save } from '@tauri-apps/plugin-dialog';
import type {
  FilterMode,
  PhotoItem,
  QualityThresholds,
  ScanProgress,
} from '../types/photo';
import type {
  GpuCompatibilityReport,
  PipelineProfileReport,
} from '../types/gpu';

interface SidebarProps {
  photos: PhotoItem[];
  activeFilter: FilterMode;
  thresholds: QualityThresholds;
  lightroomConfigured: boolean;
  gpuReport: GpuCompatibilityReport | null;
  lastProfile: PipelineProfileReport | null;
  onFilterChange: (filter: FilterMode) => void;
  onThresholdsChange: (thresholds: QualityThresholds) => void;
  onPhotosLoaded: (photos: PhotoItem[]) => void;
  onFolderSelected: (folder: string | null) => void;
  onScanningChange: (scanning: boolean) => void;
  onOpenLightroomSettings: () => void;
  onOpenGpuDiagnostics: () => void;
  onOpenPerformanceMonitor: () => void;
}

export default function Sidebar({
  photos,
  activeFilter,
  thresholds,
  lightroomConfigured,
  gpuReport,
  lastProfile,
  onFilterChange,
  onThresholdsChange,
  onPhotosLoaded,
  onFolderSelected,
  onScanningChange,
  onOpenLightroomSettings,
  onOpenGpuDiagnostics,
  onOpenPerformanceMonitor,
}: SidebarProps) {
  const [selectedFolder, setSelectedFolder] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [progress, setProgress] = useState<ScanProgress | null>(null);
  const [showSettings, setShowSettings] = useState(false);

  const runningInTauri =
    isTauri() ||
    (typeof window !== 'undefined' &&
      ('__TAURI_INTERNALS__' in window || '__TAURI__' in window));

  useEffect(() => {
    if (!runningInTauri) return;

    let unlisten: (() => void) | undefined;
    listen<ScanProgress>('scan-progress', (event) => {
      setProgress(event.payload);
    })
      .then((fn) => {
        unlisten = fn;
      })
      .catch((err) => {
        console.warn('Failed to attach scan-progress listener:', err);
      });

    return () => {
      if (unlisten) unlisten();
    };
  }, [runningInTauri]);

  const runScan = async (folder: string, activeThresholds: QualityThresholds) => {
    setErrorMessage(null);
    setStatusMessage(null);
    setProgress(null);
    setIsLoading(true);
    onScanningChange(true);

    try {
      const scanned = await invoke<PhotoItem[]>('scan_and_analyze_folder', {
        folderPath: folder,
        thresholds: activeThresholds,
      });
      onPhotosLoaded(scanned);
      if (scanned.length === 0) {
        setErrorMessage('No supported photos (CR2, JPG, PNG, WebP, BMP, TIFF, GIF) found.');
      } else {
        const failed = scanned.filter((p) => p.error !== null).length;
        setStatusMessage(
          failed > 0
            ? `Loaded ${scanned.length} photos (${failed} failed to decode).`
            : `Loaded ${scanned.length} photos.`,
        );
      }
    } catch (e) {
      console.error('Failed to scan folder:', e);
      setErrorMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setIsLoading(false);
      onScanningChange(false);
    }
  };

  const handleOpenFolder = async () => {
    setErrorMessage(null);
    setStatusMessage(null);

    if (!runningInTauri) {
      setErrorMessage('This feature is only available in the native Windows application.');
      return;
    }

    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: 'Select Photo Folder',
      });

      if (typeof selected === 'string') {
        setSelectedFolder(selected);
        onFolderSelected(selected);
        await runScan(selected, thresholds);
      }
    } catch (e) {
      console.error('Failed to open folder picker:', e);
      setErrorMessage(e instanceof Error ? e.message : String(e));
    }
  };

  const handleCancelScan = async () => {
    if (!runningInTauri) return;
    try {
      await invoke('cancel_scan');
      setStatusMessage('Scan cancellation requested...');
    } catch (e) {
      console.error('Failed to cancel scan:', e);
    }
  };

  const handleExportCsv = async () => {
    if (!runningInTauri || photos.length === 0) return;
    setErrorMessage(null);

    try {
      const targetPath = await save({
        title: 'Export Photo Selection Report (CSV)',
        defaultPath: 'photoselect-report.csv',
        filters: [{ name: 'CSV Report', extensions: ['csv'] }],
      });
      if (!targetPath) return;

      const exportedCount = await invoke<number>('export_cull_csv', {
        targetPath,
        photos,
        overwrite: true,
      });
      setStatusMessage(`Exported ${exportedCount} photo records to CSV.`);
    } catch (e) {
      console.error('Failed to export CSV:', e);
      setErrorMessage(e instanceof Error ? e.message : String(e));
    }
  };

  const handleClearCache = async () => {
    if (!runningInTauri) return;
    setErrorMessage(null);
    try {
      const removed = await invoke<number>('clear_thumbnail_cache');
      setStatusMessage(`Cleared ${removed} cached thumbnail/preview files.`);
    } catch (e) {
      console.error('Failed to clear cache:', e);
      setErrorMessage(e instanceof Error ? e.message : String(e));
    }
  };

  const counts = useMemo(() => {
    const formatMap: Record<string, number> = {};
    let recommended = 0;
    let review = 0;
    let rejected = 0;
    let raw = 0;
    let blurry = 0;
    let duplicates = 0;
    let errors = 0;

    for (const p of photos) {
      const fmt = p.format.toUpperCase();
      formatMap[fmt] = (formatMap[fmt] || 0) + 1;
      if (p.selectionStatus === 'Recommended') recommended++;
      else if (p.selectionStatus === 'Review') review++;
      else if (p.selectionStatus === 'Rejected') rejected++;
      if (p.isRaw) raw++;
      if (p.isBlurry) blurry++;
      if (p.duplicateGroup) duplicates++;
      if (p.error) errors++;
    }

    return {
      total: photos.length,
      recommended,
      review,
      rejected,
      raw,
      blurry,
      duplicates,
      errors,
      formatMap,
    };
  }, [photos]);

  const filterButtons: { mode: FilterMode; label: string; count: number }[] = [
    { mode: 'All', label: 'All Photos', count: counts.total },
    { mode: 'Recommended', label: 'Recommended', count: counts.recommended },
    { mode: 'Review', label: 'Review', count: counts.review },
    { mode: 'Rejected', label: 'Rejected', count: counts.rejected },
    { mode: 'RAW', label: 'Canon CR2 RAW', count: counts.raw },
    { mode: 'Blurry', label: 'Blurry Detected', count: counts.blurry },
    { mode: 'Duplicates', label: 'Similar / Pairs', count: counts.duplicates },
    ...(counts.errors > 0
      ? [{ mode: 'Errors' as FilterMode, label: 'Decode Errors', count: counts.errors }]
      : []),
  ];

  const progressPct =
    progress && progress.total > 0
      ? Math.round((progress.processed / progress.total) * 100)
      : 0;

  return (
    <aside className="w-64 shrink-0 border-r border-neutral-800 bg-neutral-900 p-4 flex flex-col h-screen sticky top-0 overflow-y-auto">
      <h1 className="text-xl font-bold mb-6 text-neutral-50">PhotoSelect AI</h1>

      <div className="mb-5">
        <button
          onClick={handleOpenFolder}
          disabled={isLoading}
          className="w-full bg-blue-600 hover:bg-blue-700 text-white py-2 px-4 rounded flex items-center justify-center gap-2 disabled:bg-neutral-700 text-sm font-medium"
        >
          {isLoading ? <Loader2 size={16} className="animate-spin" /> : <FolderOpen size={16} />}
          {isLoading ? 'Scanning...' : selectedFolder ? 'Change Folder' : 'Open Photo Folder'}
        </button>

        {isLoading && (
          <button
            onClick={handleCancelScan}
            className="w-full mt-2 bg-neutral-800 hover:bg-neutral-700 text-red-300 py-1.5 px-3 rounded flex items-center justify-center gap-1.5 text-xs border border-neutral-700"
          >
            <XOctagon size={14} />
            Cancel Scan
          </button>
        )}

        {selectedFolder && (
          <p className="text-xs text-neutral-400 mt-2 truncate" title={selectedFolder}>
            {selectedFolder}
          </p>
        )}

        {isLoading && progress && progress.total > 0 && (
          <div className="mt-3 space-y-1">
            <div className="flex justify-between text-[11px] text-neutral-300">
              <span>
                {progress.processed} / {progress.total}
              </span>
              <span>{progressPct}%</span>
            </div>
            <div className="w-full h-1.5 bg-neutral-800 rounded overflow-hidden">
              <div
                className="h-full bg-blue-500 transition-all"
                style={{ width: `${progressPct}%` }}
              />
            </div>
            {progress.currentFile && (
              <p className="text-[10px] text-neutral-500 truncate">{progress.currentFile}</p>
            )}
            {(progress.photosPerSec ?? 0) > 0 && (
              <p className="text-[10px] text-neutral-400 font-mono tabular-nums">
                {progress.photosPerSec?.toFixed(1)} photos/s · batch {progress.batchSize ?? 1}
              </p>
            )}
          </div>
        )}

        {statusMessage && (
          <p className="text-xs text-emerald-400 mt-2 break-words">{statusMessage}</p>
        )}
        {errorMessage && (
          <p className="text-xs text-amber-400 mt-2 break-words">{errorMessage}</p>
        )}
      </div>

      {photos.length > 0 && (
        <div className="mb-5 border-t border-neutral-800 pt-4">
          <p className="text-[10px] uppercase tracking-wider text-neutral-500 mb-2">Filters</p>
          <div className="space-y-1">
            {filterButtons.map((btn) => (
              <button
                key={btn.mode}
                onClick={() => onFilterChange(btn.mode)}
                className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded text-xs ${
                  activeFilter === btn.mode
                    ? 'bg-blue-600/20 text-blue-300 border border-blue-500/40'
                    : 'text-neutral-300 hover:bg-neutral-800'
                }`}
              >
                <span>{btn.label}</span>
                <span className="font-mono text-[11px] text-neutral-400">{btn.count}</span>
              </button>
            ))}
          </div>

          <div className="mt-3 flex flex-wrap gap-1.5">
            {Object.entries(counts.formatMap).map(([fmt, count]) => (
              <span
                key={fmt}
                className="text-[10px] px-1.5 py-0.5 rounded bg-neutral-800 text-neutral-300 font-mono"
              >
                {fmt}: {count}
              </span>
            ))}
          </div>
        </div>
      )}

      <div className="mt-auto space-y-2 border-t border-neutral-800 pt-4">
        <button
          onClick={() => setShowSettings((v) => !v)}
          className="w-full flex items-center justify-between px-2.5 py-1.5 rounded text-xs text-neutral-300 hover:bg-neutral-800"
        >
          <span className="flex items-center gap-1.5">
            <SlidersHorizontal size={13} />
            Quality Thresholds
          </span>
          <span className="text-[10px] text-neutral-500">{showSettings ? 'Hide' : 'Edit'}</span>
        </button>

        {showSettings && (
          <div className="p-2.5 rounded bg-neutral-950 border border-neutral-800 space-y-2.5 text-[11px]">
            <div>
              <div className="flex justify-between text-neutral-400 mb-1">
                <span>Blur Sharpness Min</span>
                <span className="font-mono">{thresholds.blurSharpnessThreshold}</span>
              </div>
              <input
                type="range"
                min={5}
                max={70}
                value={thresholds.blurSharpnessThreshold}
                onChange={(e) =>
                  onThresholdsChange({
                    ...thresholds,
                    blurSharpnessThreshold: Number(e.target.value),
                  })
                }
                className="w-full accent-blue-500"
              />
            </div>

            <div>
              <div className="flex justify-between text-neutral-400 mb-1">
                <span>Recommended Score Min</span>
                <span className="font-mono">{thresholds.recommendedScoreThreshold}</span>
              </div>
              <input
                type="range"
                min={35}
                max={90}
                value={thresholds.recommendedScoreThreshold}
                onChange={(e) =>
                  onThresholdsChange({
                    ...thresholds,
                    recommendedScoreThreshold: Number(e.target.value),
                  })
                }
                className="w-full accent-blue-500"
              />
            </div>

            {selectedFolder && (
              <button
                onClick={() => runScan(selectedFolder, thresholds)}
                disabled={isLoading}
                className="w-full bg-neutral-800 hover:bg-neutral-700 text-neutral-200 py-1 px-2 rounded flex items-center justify-center gap-1.5"
              >
                <RefreshCw size={12} />
                Re-score Folder
              </button>
            )}
          </div>
        )}

        <button
          type="button"
          onClick={onOpenGpuDiagnostics}
          className="w-full flex items-center justify-between px-2.5 py-1.5 rounded text-xs text-neutral-200 bg-neutral-800/70 hover:bg-neutral-800 border border-neutral-800"
        >
          <span className="flex items-center gap-1.5">
            <Cpu size={13} />
            GPU Engine
          </span>
          <span
            className={`text-[10px] px-1.5 py-0.5 rounded font-mono ${
              gpuReport?.status === 'GPU ACCELERATION ACTIVE'
                ? 'bg-emerald-600/20 text-emerald-300'
                : gpuReport?.status === 'GPU PARTIALLY SUPPORTED' ||
                    gpuReport?.status === 'GPU DETECTED'
                  ? 'bg-amber-600/20 text-amber-300'
                  : gpuReport?.status === 'GPU NOT SUPPORTED'
                    ? 'bg-red-600/20 text-red-300'
                    : 'bg-blue-600/20 text-blue-300'
            }`}
          >
            {gpuReport?.status === 'GPU ACCELERATION ACTIVE'
              ? 'GPU Active'
              : gpuReport?.status === 'GPU PARTIALLY SUPPORTED'
                ? 'Partial'
                : gpuReport?.status === 'GPU DETECTED'
                  ? 'Detected'
                  : gpuReport?.status === 'GPU NOT SUPPORTED'
                    ? 'Unsupported'
                    : 'CPU Fallback'}
          </span>
        </button>

        <button
          type="button"
          onClick={onOpenPerformanceMonitor}
          className="w-full flex items-center justify-between px-2.5 py-1.5 rounded text-xs text-neutral-200 bg-neutral-800/70 hover:bg-neutral-800 border border-neutral-800"
        >
          <span className="flex items-center gap-1.5">
            <Gauge size={13} />
            Pipeline Monitor
          </span>
          <span className="text-[10px] font-mono tabular-nums text-neutral-400">
            {lastProfile ? `${lastProfile.photosPerSec.toFixed(1)}/s` : 'Profile'}
          </span>
        </button>

        <button
          type="button"
          onClick={onOpenLightroomSettings}
          className="w-full flex items-center justify-between px-2.5 py-1.5 rounded text-xs text-neutral-200 bg-neutral-800/70 hover:bg-neutral-800 border border-neutral-800"
        >
          <span className="flex items-center gap-1.5">
            <Settings2 size={13} />
            Lightroom Settings
          </span>
          <span
            className={`text-[10px] px-1.5 py-0.5 rounded font-mono ${
              lightroomConfigured
                ? 'bg-emerald-600/20 text-emerald-300'
                : 'bg-neutral-900 text-neutral-400'
            }`}
          >
            {lightroomConfigured ? 'Ready' : 'Setup'}
          </span>
        </button>

        {photos.length > 0 && (
          <button
            onClick={handleExportCsv}
            className="w-full bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 border border-emerald-500/30 py-1.5 px-3 rounded flex items-center justify-center gap-1.5 text-xs"
          >
            <Download size={14} />
            Export CSV Report
          </button>
        )}

        <button
          onClick={handleClearCache}
          className="w-full bg-neutral-800/70 hover:bg-neutral-800 text-neutral-400 hover:text-neutral-200 py-1.5 px-3 rounded flex items-center justify-center gap-1.5 text-xs"
        >
          <Trash2 size={13} />
          Clear Thumbnail Cache
        </button>
      </div>
    </aside>
  );
}
