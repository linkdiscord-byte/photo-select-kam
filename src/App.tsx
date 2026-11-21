/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useMemo, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  CheckSquare,
  ExternalLink,
  Loader2,
  Send,
  Settings2,
  X,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Gauge,
} from 'lucide-react';
import Sidebar from './components/Sidebar';
import Gallery from './components/Gallery';
import PhotoPreviewModal from './components/PhotoPreviewModal';
import LightroomSettingsModal from './components/LightroomSettingsModal';
import LightroomConfirmModal from './components/LightroomConfirmModal';
import GpuDiagnosticsModal from './components/GpuDiagnosticsModal';
import PerformanceMonitorModal from './components/PerformanceMonitorModal';
import {
  DEFAULT_THRESHOLDS,
  type FilterMode,
  type PhotoItem,
  type QualityThresholds,
  type SelectionStatus,
  type SortMode,
} from './types/photo';
import {
  DEFAULT_LIGHTROOM_CONFIG,
  type DuplicateStrategy,
  type LightroomConfig,
  type LightroomConnectionReport,
  type LightroomTransferProgress,
  type LightroomTransferReport,
} from './types/lightroom';
import type {
  BenchmarkSuiteReport,
  GpuCompatibilityReport,
  HardwareMetricsSnapshot,
  PipelineProfileReport,
} from './types/gpu';

export default function App() {
  const [photos, setPhotos] = useState<PhotoItem[]>([]);
  const [activeFilter, setActiveFilter] = useState<FilterMode>('All');
  const [sortMode, setSortMode] = useState<SortMode>('name');
  const [thresholds, setThresholds] = useState<QualityThresholds>(DEFAULT_THRESHOLDS);
  const [selectedPhotoId, setSelectedPhotoId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  const [lightroomConfig, setLightroomConfig] = useState<LightroomConfig>(
    DEFAULT_LIGHTROOM_CONFIG,
  );
  const [lightroomConnection, setLightroomConnection] =
    useState<LightroomConnectionReport | null>(null);
  const [showLightroomSettings, setShowLightroomSettings] = useState(false);
  const [showLightroomConfirm, setShowLightroomConfirm] = useState(false);

  const [isTransferring, setIsTransferring] = useState(false);
  const [transferProgress, setTransferProgress] =
    useState<LightroomTransferProgress | null>(null);
  const [transferReport, setTransferReport] = useState<LightroomTransferReport | null>(null);
  const [transferError, setTransferError] = useState<string | null>(null);

  const [gpuReport, setGpuReport] = useState<GpuCompatibilityReport | null>(null);
  const [showGpuDiagnostics, setShowGpuDiagnostics] = useState(false);
  const [isTestingGpu, setIsTestingGpu] = useState(false);
  const [gpuError, setGpuError] = useState<string | null>(null);

  const [selectedFolder, setSelectedFolder] = useState<string | null>(null);
  const [isScanning, setIsScanning] = useState(false);
  const [showPerformanceMonitor, setShowPerformanceMonitor] = useState(false);
  const [hardwareTelemetry, setHardwareTelemetry] = useState<HardwareMetricsSnapshot | null>(
    null,
  );
  const [lastPipelineProfile, setLastPipelineProfile] = useState<PipelineProfileReport | null>(
    null,
  );
  const [benchmarkReport, setBenchmarkReport] = useState<BenchmarkSuiteReport | null>(null);
  const [isRunningBenchmark, setIsRunningBenchmark] = useState(false);
  const [workerCount, setWorkerCount] = useState<number>(0);
  const [perfError, setPerfError] = useState<string | null>(null);

  const runningInTauri =
    isTauri() ||
    (typeof window !== 'undefined' &&
      ('__TAURI_INTERNALS__' in window || '__TAURI__' in window));

  useEffect(() => {
    if (!runningInTauri) return;

    let cancelled = false;
    invoke<LightroomConfig>('get_lightroom_config')
      .then(async (cfg) => {
        if (cancelled) return;
        setLightroomConfig(cfg);
        if (cfg.watchedFolder.trim()) {
          try {
            const report = await invoke<LightroomConnectionReport>('test_lightroom_connection', {
              config: cfg,
            });
            if (!cancelled) setLightroomConnection(report);
          } catch (err) {
            console.warn('Initial Lightroom folder check failed:', err);
          }
        }
      })
      .catch((err) => {
        console.warn('Failed to load Lightroom config:', err);
      });

    invoke<GpuCompatibilityReport>('get_gpu_status')
      .then((initialReport) => {
        if (cancelled) return;
        setGpuReport(initialReport);
        setIsTestingGpu(true);
        return invoke<GpuCompatibilityReport>('run_gpu_compatibility_test', {
          preference: initialReport.preference || 'auto',
        });
      })
      .then((verifiedReport) => {
        if (!cancelled && verifiedReport) {
          setGpuReport(verifiedReport);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          console.warn('GPU compatibility check failed:', err);
          setGpuError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!cancelled) setIsTestingGpu(false);
      });

    invoke<number>('get_scan_worker_count')
      .then((count) => {
        if (!cancelled) setWorkerCount(count);
      })
      .catch(() => {});

    invoke<PipelineProfileReport | null>('get_last_pipeline_profile')
      .then((prof) => {
        if (!cancelled && prof) setLastPipelineProfile(prof);
      })
      .catch(() => {});

    invoke<HardwareMetricsSnapshot>('get_hardware_telemetry')
      .then((snap) => {
        if (!cancelled) setHardwareTelemetry(snap);
      })
      .catch(() => {});

    let unlistenTransfer: (() => void) | undefined;
    listen<LightroomTransferProgress>('lightroom-transfer-progress', (event) => {
      setTransferProgress(event.payload);
    })
      .then((fn) => {
        unlistenTransfer = fn;
      })
      .catch((err) => {
        console.warn('Failed to attach lightroom-transfer-progress listener:', err);
      });

    let unlistenProfile: (() => void) | undefined;
    listen<PipelineProfileReport>('pipeline-profile-update', (event) => {
      setLastPipelineProfile(event.payload);
    })
      .then((fn) => {
        unlistenProfile = fn;
      })
      .catch((err) => {
        console.warn('Failed to attach pipeline-profile-update listener:', err);
      });

    return () => {
      cancelled = true;
      if (unlistenTransfer) unlistenTransfer();
      if (unlistenProfile) unlistenProfile();
    };
  }, [runningInTauri]);

  useEffect(() => {
    if (!runningInTauri) return;
    let active = true;

    const sampleNow = () => {
      invoke<HardwareMetricsSnapshot>('get_hardware_telemetry')
        .then((snap) => {
          if (active) setHardwareTelemetry(snap);
        })
        .catch(() => {});
    };

    sampleNow();
    const intervalMs = showPerformanceMonitor || isScanning || isRunningBenchmark ? 1000 : 3000;
    const timer = window.setInterval(sampleNow, intervalMs);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [runningInTauri, showPerformanceMonitor, isScanning, isRunningBenchmark]);

  const handleRunGpuTest = async (preference?: string) => {
    if (!runningInTauri) {
      setGpuError('Hardware GPU testing is only available in the native Windows application.');
      return;
    }
    setGpuError(null);
    setIsTestingGpu(true);
    try {
      const report = preference
        ? await invoke<GpuCompatibilityReport>('set_gpu_backend_preference', { preference })
        : await invoke<GpuCompatibilityReport>('run_gpu_compatibility_test', { preference: null });
      setGpuReport(report);
    } catch (e) {
      setGpuError(e instanceof Error ? e.message : String(e));
    } finally {
      setIsTestingGpu(false);
    }
  };

  const handleRefreshTelemetry = async () => {
    if (!runningInTauri) return;
    setPerfError(null);
    try {
      const snap = await invoke<HardwareMetricsSnapshot>('get_hardware_telemetry');
      setHardwareTelemetry(snap);
    } catch (e) {
      setPerfError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleWorkerCountChange = async (nextCount: number) => {
    setWorkerCount(nextCount);
    if (!runningInTauri) return;
    setPerfError(null);
    try {
      const saved = await invoke<number>('set_scan_worker_count', { workerCount: nextCount });
      setWorkerCount(saved);
    } catch (e) {
      setPerfError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleRunBenchmark = async () => {
    if (!runningInTauri) {
      setPerfError('Pipeline benchmarking requires the native Windows desktop application.');
      return;
    }
    setPerfError(null);
    setIsRunningBenchmark(true);
    try {
      const suite = await invoke<BenchmarkSuiteReport>('run_pipeline_benchmark', {
        sourceFolder: selectedFolder,
        counts: [10, 100, 300],
      });
      setBenchmarkReport(suite);
      const lastBatch = suite.results[suite.results.length - 1];
      if (lastBatch) {
        setLastPipelineProfile(lastBatch.gpuProfile);
      }
    } catch (e) {
      setPerfError(e instanceof Error ? e.message : String(e));
    } finally {
      setIsRunningBenchmark(false);
    }
  };

  const handlePhotosLoaded = (loaded: PhotoItem[]) => {
    setPhotos(loaded);
    setActiveFilter('All');
    setSelectedPhotoId(null);
    setSelectedIds(new Set());
    setTransferReport(null);
    setTransferError(null);
  };

  const handleStatusChange = (id: string, status: SelectionStatus) => {
    setPhotos((prev) =>
      prev.map((p) => (p.id === id ? { ...p, selectionStatus: status } : p)),
    );
  };

  const handleToggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const bestPhotoIds = useMemo(() => {
    const ids = new Set<string>();
    const valid = photos.filter((p) => !p.error && p.qualityScore !== null);
    if (valid.length === 0) return ids;

    // Group-wise best photo for duplicate sets, plus overall top-scoring recommended photo(s)
    const byGroup = new Map<string, PhotoItem[]>();
    let topOverallScore = -1;

    for (const p of valid) {
      if ((p.qualityScore ?? 0) > topOverallScore) {
        topOverallScore = p.qualityScore ?? 0;
      }
      if (p.duplicateGroup) {
        const list = byGroup.get(p.duplicateGroup) || [];
        list.push(p);
        byGroup.set(p.duplicateGroup, list);
      }
    }

    for (const groupPhotos of byGroup.values()) {
      const winner = groupPhotos.reduce((best, cur) =>
        (cur.qualityScore ?? 0) > (best.qualityScore ?? 0) ? cur : best,
      );
      if (!winner.isBlurry) {
        ids.add(winner.id);
      }
    }

    if (topOverallScore > 0) {
      for (const p of valid) {
        if (
          !p.isBlurry &&
          p.selectionStatus === 'Recommended' &&
          (p.qualityScore ?? 0) >= topOverallScore - 1.5
        ) {
          ids.add(p.id);
        }
      }
    }

    return ids;
  }, [photos]);

  const filteredAndSortedPhotos = useMemo(() => {
    const filtered = photos.filter((p) => {
      switch (activeFilter) {
        case 'Recommended':
          return p.selectionStatus === 'Recommended';
        case 'Review':
          return p.selectionStatus === 'Review';
        case 'Rejected':
          return p.selectionStatus === 'Rejected';
        case 'RAW':
          return p.isRaw;
        case 'Blurry':
          return p.isBlurry;
        case 'Duplicates':
          return p.duplicateGroup !== null;
        case 'Errors':
          return p.error !== null;
        default:
          return true;
      }
    });

    if (sortMode === 'quality') {
      return [...filtered].sort(
        (a, b) => (b.qualityScore ?? -1) - (a.qualityScore ?? -1),
      );
    }
    if (sortMode === 'sharpness') {
      return [...filtered].sort(
        (a, b) => (b.sharpnessScore ?? -1) - (a.sharpnessScore ?? -1),
      );
    }
    return filtered;
  }, [photos, activeFilter, sortMode]);

  const selectedPhotos = useMemo(
    () => photos.filter((p) => selectedIds.has(p.id)),
    [photos, selectedIds],
  );

  const handleSelectRecommended = () => {
    const next = new Set<string>();
    for (const p of photos) {
      if (p.selectionStatus === 'Recommended') {
        next.add(p.id);
      }
    }
    setSelectedIds(next);
  };

  const handleSelectVisible = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const p of filteredAndSortedPhotos) {
        next.add(p.id);
      }
      return next;
    });
  };

  const handleClearSelection = () => {
    setSelectedIds(new Set());
  };

  const handleConfirmSendToLightroom = async (duplicateStrategy: DuplicateStrategy) => {
    setShowLightroomConfirm(false);
    setTransferError(null);
    setTransferReport(null);

    if (!runningInTauri) {
      setTransferError('Lightroom Classic export is only available in the Windows desktop app.');
      return;
    }

    if (selectedPhotos.length === 0) return;

    setIsTransferring(true);
    setTransferProgress({
      processed: 0,
      total: selectedPhotos.length,
      currentFile: '',
      copiedCount: 0,
      skippedCount: 0,
      failedCount: 0,
    });

    try {
      const report = await invoke<LightroomTransferReport>('send_to_lightroom', {
        watchedFolder: lightroomConfig.watchedFolder,
        sourcePaths: selectedPhotos.map((p) => p.path),
        duplicateStrategy,
      });
      setTransferReport(report);
    } catch (e) {
      setTransferError(e instanceof Error ? e.message : String(e));
    } finally {
      setIsTransferring(false);
      if (lightroomConfig.watchedFolder.trim()) {
        invoke<LightroomConnectionReport>('test_lightroom_connection', {
          config: lightroomConfig,
        })
          .then(setLightroomConnection)
          .catch(() => {});
      }
    }
  };

  const handleOpenWatchedFolder = async (folderPath?: string) => {
    const target = (folderPath ?? lightroomConfig.watchedFolder).trim();
    if (!runningInTauri || !target) return;
    try {
      await invoke('open_folder_in_explorer', { folderPath: target });
    } catch (e) {
      setTransferError(e instanceof Error ? e.message : String(e));
    }
  };

  const selectedIndex = useMemo(
    () =>
      selectedPhotoId
        ? filteredAndSortedPhotos.findIndex((p) => p.id === selectedPhotoId)
        : -1,
    [filteredAndSortedPhotos, selectedPhotoId],
  );

  const selectedPhoto =
    selectedIndex >= 0 ? filteredAndSortedPhotos[selectedIndex] : null;

  const lightroomConfigured = Boolean(
    lightroomConfig.enabled && lightroomConfig.watchedFolder.trim(),
  );

  const progressPct =
    transferProgress && transferProgress.total > 0
      ? Math.round((transferProgress.processed / transferProgress.total) * 100)
      : 0;

  const issueResults = useMemo(
    () => (transferReport ? transferReport.results.filter((r) => r.status !== 'copied') : []),
    [transferReport],
  );

  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100 flex">
      <Sidebar
        photos={photos}
        activeFilter={activeFilter}
        thresholds={thresholds}
        lightroomConfigured={lightroomConfigured}
        gpuReport={gpuReport}
        lastProfile={lastPipelineProfile}
        onFilterChange={setActiveFilter}
        onThresholdsChange={setThresholds}
        onPhotosLoaded={handlePhotosLoaded}
        onFolderSelected={setSelectedFolder}
        onScanningChange={setIsScanning}
        onOpenLightroomSettings={() => setShowLightroomSettings(true)}
        onOpenGpuDiagnostics={() => setShowGpuDiagnostics(true)}
        onOpenPerformanceMonitor={() => setShowPerformanceMonitor(true)}
      />

      <main className="flex-1 p-6 overflow-y-auto space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-neutral-800/80">
          <div className="flex flex-wrap items-center gap-2">
            {photos.length > 0 ? (
              <>
                <button
                  type="button"
                  onClick={handleSelectRecommended}
                  className="px-2.5 py-1.5 rounded bg-neutral-900 hover:bg-neutral-800 border border-neutral-800 text-xs text-neutral-200 flex items-center gap-1.5"
                >
                  <CheckSquare size={13} className="text-emerald-400" />
                  Select Recommended
                </button>
                <button
                  type="button"
                  onClick={handleSelectVisible}
                  className="px-2.5 py-1.5 rounded bg-neutral-900 hover:bg-neutral-800 border border-neutral-800 text-xs text-neutral-200"
                >
                  Select Visible
                </button>
                <button
                  type="button"
                  onClick={handleClearSelection}
                  disabled={selectedIds.size === 0}
                  className="px-2.5 py-1.5 rounded bg-neutral-900 hover:bg-neutral-800 border border-neutral-800 text-xs text-neutral-400 hover:text-neutral-200 disabled:opacity-40"
                >
                  Clear
                </button>
                <span className="text-xs text-neutral-400 ml-1">
                  <span className="text-neutral-100 font-medium">{selectedIds.size}</span> selected
                </span>
              </>
            ) : (
              <span className="text-xs text-neutral-500">
                Open a folder to review photographs and send originals to Lightroom Classic.
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowGpuDiagnostics(true)}
              className="px-3 py-1.5 rounded bg-neutral-900 hover:bg-neutral-800 border border-neutral-800 text-xs text-neutral-200 flex items-center gap-1.5"
              title={gpuReport?.statusSummary ?? 'Inspect GPU engine and run hardware test'}
            >
              {isTestingGpu ? (
                <Loader2 size={14} className="animate-spin text-blue-400" />
              ) : (
                <Cpu size={14} className="text-blue-400" />
              )}
              <span>
                {gpuReport
                  ? `${gpuReport.status}${gpuReport.inferenceVerified ? ` · ${gpuReport.activeProfile.tier}` : ''}`
                  : 'GPU Diagnostics'}
              </span>
              {gpuReport && (
                <span
                  className={`w-2 h-2 rounded-full ${
                    gpuReport.status === 'GPU ACCELERATION ACTIVE'
                      ? 'bg-emerald-400'
                      : gpuReport.status === 'GPU PARTIALLY SUPPORTED' ||
                          gpuReport.status === 'GPU DETECTED'
                        ? 'bg-amber-400'
                        : gpuReport.status === 'GPU NOT SUPPORTED'
                          ? 'bg-red-400'
                          : 'bg-blue-400'
                  }`}
                />
              )}
            </button>

            <button
              type="button"
              onClick={() => setShowPerformanceMonitor(true)}
              className="px-3 py-1.5 rounded bg-neutral-900 hover:bg-neutral-800 border border-neutral-800 text-xs text-neutral-200 flex items-center gap-1.5 font-mono tabular-nums whitespace-nowrap shrink-0"
              title="Open real-time CPU/GPU telemetry, 13-stage pipeline profiler, and benchmark"
            >
              <Gauge size={14} className="text-emerald-400" />
              <span>
                {hardwareTelemetry
                  ? `CPU ${hardwareTelemetry.cpuUtilizationPercent.toFixed(0)}% · GPU ${
                      hardwareTelemetry.gpuUtilizationAvailable &&
                      hardwareTelemetry.gpuUtilizationPercent !== null
                        ? `${hardwareTelemetry.gpuUtilizationPercent.toFixed(0)}%`
                        : 'N/A'
                    }`
                  : 'Monitor'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setShowLightroomSettings(true)}
              className="px-3 py-1.5 rounded bg-neutral-900 hover:bg-neutral-800 border border-neutral-800 text-xs text-neutral-200 flex items-center gap-1.5"
            >
              <Settings2 size={14} />
              <span>Lightroom Settings</span>
              {lightroomConnection && (
                <span
                  className={`w-2 h-2 rounded-full ${
                    lightroomConnection.watchedFolderExists &&
                    lightroomConnection.watchedFolderWritable &&
                    !lightroomConnection.foldersConflict
                      ? 'bg-emerald-400'
                      : 'bg-amber-400'
                  }`}
                  title={lightroomConnection.status}
                />
              )}
            </button>

            <button
              type="button"
              disabled={selectedPhotos.length === 0 || isTransferring}
              onClick={() => setShowLightroomConfirm(true)}
              className="px-4 py-1.5 rounded bg-blue-600 hover:bg-blue-700 disabled:bg-neutral-800 disabled:text-neutral-500 text-white text-xs font-medium flex items-center gap-2 transition-colors"
            >
              {isTransferring ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                <Send size={14} />
              )}
              {isTransferring
                ? `Sending (${transferProgress?.processed ?? 0}/${transferProgress?.total ?? selectedPhotos.length})...`
                : `Send to Lightroom (${selectedPhotos.length})`}
            </button>
          </div>
        </div>

        {isTransferring && transferProgress && (
          <div className="p-3 rounded-lg bg-neutral-900 border border-blue-500/40 space-y-1.5 text-xs">
            <div className="flex items-center justify-between text-neutral-200">
              <span>
                Copying original files to Lightroom Watched Folder (
                {transferProgress.processed} / {transferProgress.total})
              </span>
              <span className="font-mono">{progressPct}%</span>
            </div>
            <div className="w-full h-1.5 bg-neutral-800 rounded overflow-hidden">
              <div
                className="h-full bg-blue-500 transition-all"
                style={{ width: `${progressPct}%` }}
              />
            </div>
            {transferProgress.currentFile && (
              <p className="text-[11px] text-neutral-400 font-mono truncate">
                {transferProgress.currentFile}
              </p>
            )}
          </div>
        )}

        {transferError && (
          <div className="p-3 rounded-lg bg-red-950/40 border border-red-700/60 text-xs text-red-200 flex items-start justify-between gap-3">
            <div className="flex items-start gap-2">
              <AlertTriangle size={16} className="text-red-400 shrink-0 mt-0.5" />
              <div>
                <p className="font-medium">Lightroom export failed</p>
                <p className="text-red-300/90 mt-0.5">{transferError}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setTransferError(null)}
              className="p-1 rounded hover:bg-red-900/40 text-red-300"
              aria-label="Dismiss error"
            >
              <X size={14} />
            </button>
          </div>
        )}

        {transferReport && (
          <div
            className={`p-3.5 rounded-lg border text-xs space-y-2 ${
              transferReport.failedCount > 0
                ? 'bg-amber-950/30 border-amber-600/50 text-amber-100'
                : 'bg-emerald-950/30 border-emerald-600/50 text-emerald-100'
            }`}
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-start gap-2">
                {transferReport.failedCount > 0 ? (
                  <AlertTriangle size={16} className="text-amber-400 shrink-0 mt-0.5" />
                ) : (
                  <CheckCircle2 size={16} className="text-emerald-400 shrink-0 mt-0.5" />
                )}
                <div>
                  <p className="font-semibold">
                    {transferReport.copiedCount > 0 &&
                    transferReport.failedCount === 0 &&
                    transferReport.skippedCount === 0
                      ? `${transferReport.copiedCount} photograph${
                          transferReport.copiedCount === 1 ? '' : 's'
                        } successfully sent to Lightroom Classic.`
                      : `${transferReport.summaryStatus}: ${transferReport.copiedCount} copied, ${transferReport.skippedCount} skipped, ${transferReport.failedCount} failed.`}
                  </p>
                  <p className="text-[11px] opacity-85 mt-0.5">{transferReport.importNote}</p>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => handleOpenWatchedFolder(transferReport.watchedFolder)}
                  className="px-2.5 py-1 rounded bg-neutral-900/90 hover:bg-neutral-800 border border-neutral-700 text-neutral-100 flex items-center gap-1.5 text-[11px]"
                >
                  <ExternalLink size={12} />
                  Open Watched Folder
                </button>
                <button
                  type="button"
                  onClick={() => setTransferReport(null)}
                  className="p-1 rounded hover:bg-black/30 text-neutral-300"
                  aria-label="Dismiss transfer report"
                >
                  <X size={14} />
                </button>
              </div>
            </div>

            {issueResults.length > 0 && (
              <div className="pt-2 border-t border-white/10 space-y-1 max-h-28 overflow-y-auto text-[11px]">
                {issueResults.map((item) => (
                  <div key={item.sourcePath} className="flex items-center justify-between gap-2">
                    <span className="font-mono truncate">{item.fileName}</span>
                    <span className="opacity-85 truncate">
                      {item.status === 'skipped_duplicate' ? 'Skipped duplicate' : 'Failed'}:{' '}
                      {item.error ?? 'Unknown error'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        <Gallery
          photos={filteredAndSortedPhotos}
          bestPhotoIds={bestPhotoIds}
          selectedIds={selectedIds}
          sortMode={sortMode}
          onSortModeChange={setSortMode}
          onSelectPhoto={(photo) => setSelectedPhotoId(photo.id)}
          onToggleSelect={handleToggleSelect}
          onStatusChange={handleStatusChange}
        />
      </main>

      {selectedPhoto && (
        <PhotoPreviewModal
          photo={selectedPhoto}
          hasPrev={selectedIndex > 0}
          hasNext={selectedIndex < filteredAndSortedPhotos.length - 1}
          isBestPhoto={bestPhotoIds.has(selectedPhoto.id)}
          onClose={() => setSelectedPhotoId(null)}
          onPrev={() =>
            selectedIndex > 0 &&
            setSelectedPhotoId(filteredAndSortedPhotos[selectedIndex - 1].id)
          }
          onNext={() =>
            selectedIndex < filteredAndSortedPhotos.length - 1 &&
            setSelectedPhotoId(filteredAndSortedPhotos[selectedIndex + 1].id)
          }
          onStatusChange={handleStatusChange}
        />
      )}

      {showLightroomSettings && (
        <LightroomSettingsModal
          config={lightroomConfig}
          onClose={() => setShowLightroomSettings(false)}
          onSaved={(savedConfig, report) => {
            setLightroomConfig(savedConfig);
            setLightroomConnection(report);
          }}
        />
      )}

      {showLightroomConfirm && (
        <LightroomConfirmModal
          selectedPhotos={selectedPhotos}
          config={lightroomConfig}
          onCancel={() => setShowLightroomConfirm(false)}
          onOpenSettings={() => {
            setShowLightroomConfirm(false);
            setShowLightroomSettings(true);
          }}
          onConfirm={handleConfirmSendToLightroom}
        />
      )}

      {showGpuDiagnostics && (
        <GpuDiagnosticsModal
          report={gpuReport}
          isTesting={isTestingGpu}
          errorMessage={gpuError}
          onClose={() => setShowGpuDiagnostics(false)}
          onRunTest={handleRunGpuTest}
        />
      )}

      {showPerformanceMonitor && (
        <PerformanceMonitorModal
          telemetry={hardwareTelemetry}
          profile={lastPipelineProfile}
          benchmark={benchmarkReport}
          workerCount={workerCount}
          selectedFolder={selectedFolder}
          isRunningBenchmark={isRunningBenchmark}
          errorMessage={perfError}
          onRefreshTelemetry={handleRefreshTelemetry}
          onWorkerCountChange={handleWorkerCountChange}
          onRunBenchmark={handleRunBenchmark}
          onClose={() => setShowPerformanceMonitor(false)}
        />
      )}
    </div>
  );
}
