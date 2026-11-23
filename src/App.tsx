import { useCallback, useEffect, useMemo, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import CompareSimilarModal from './components/CompareSimilarModal';
import ConfirmScreen from './components/ConfirmScreen';
import DashboardScreen from './components/DashboardScreen';
import ExportScreen from './components/ExportScreen';
import GpuMonitorScreen from './components/GpuMonitorScreen';
import ImportScreen from './components/ImportScreen';
import LightroomConfirmModal from './components/LightroomConfirmModal';
import PhotoPreviewModal from './components/PhotoPreviewModal';
import ProcessingScreen, { type ProcessedFeedEntry } from './components/ProcessingScreen';
import ReviewScreen from './components/ReviewScreen';
import SettingsScreen from './components/SettingsScreen';
import Sidebar from './components/Sidebar';
import TopBar from './components/TopBar';
import WorkflowStepper from './components/WorkflowStepper';
import type {
  BenchmarkSuiteReport,
  GpuCompatibilityReport,
  HardwareMetricsSnapshot,
  PipelineProfileReport,
} from './types/gpu';
import {
  DEFAULT_LIGHTROOM_CONFIG,
  type DuplicateStrategy,
  type LightroomConfig,
  type LightroomConnectionReport,
  type LightroomTransferProgress,
  type LightroomTransferReport,
} from './types/lightroom';
import {
  DEFAULT_THRESHOLDS,
  type FilterMode,
  type ImportInspectionReport,
  type ImportSourceSelection,
  type PersistedAppSettings,
  type PersistedSessionState,
  type PhotoItem,
  type ProcessingMode,
  type QualityThresholds,
  type RecentFolderMeta,
  type ScanProgress,
  type ScanSessionResult,
  type SelectionStatus,
  type SidebarNavId,
  type SortMode,
  type StorageDriveInfo,
  type ThemeMode,
  type WorkflowStepId,
  type WorkspaceStorageInfo,
} from './types/photo';

type WorkspaceView = 'dashboard' | WorkflowStepId | 'gpu-monitor';

const RECENT_FOLDERS_KEY = 'photoselect_recent_folders_v1';
const RECENT_FOLDER_META_KEY = 'photoselect_recent_folder_meta_v1';
const THEME_STORAGE_KEY = 'photoselect_theme_v1';
const SETTINGS_STORAGE_KEY = 'photoselect_settings_v1';

function loadThemeMode(): ThemeMode {
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw;
  } catch {
    // Ignore storage read failure
  }
  return 'light';
}

function migrateThresholds(raw: unknown): QualityThresholds {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_THRESHOLDS };
  }
  const obj = raw as Record<string, unknown>;
  const num = (key: keyof QualityThresholds, fallback: number, min: number, max: number) => {
    const v = obj[key];
    return typeof v === 'number' && Number.isFinite(v)
      ? Math.min(max, Math.max(min, v))
      : fallback;
  };
  const bool = (key: keyof QualityThresholds, fallback: boolean) => {
    const v = obj[key];
    return typeof v === 'boolean' ? v : fallback;
  };

  return {
    blurSharpnessThreshold: num(
      'blurSharpnessThreshold',
      DEFAULT_THRESHOLDS.blurSharpnessThreshold,
      5,
      65,
    ),
    recommendedScoreThreshold: num(
      'recommendedScoreThreshold',
      DEFAULT_THRESHOLDS.recommendedScoreThreshold,
      35,
      90,
    ),
    darkBrightnessThreshold: num(
      'darkBrightnessThreshold',
      DEFAULT_THRESHOLDS.darkBrightnessThreshold,
      5,
      45,
    ),
    brightBrightnessThreshold: num(
      'brightBrightnessThreshold',
      DEFAULT_THRESHOLDS.brightBrightnessThreshold,
      60,
      95,
    ),
    enableBlurDetection: bool('enableBlurDetection', DEFAULT_THRESHOLDS.enableBlurDetection),
    enableExposureAnalysis: bool(
      'enableExposureAnalysis',
      DEFAULT_THRESHOLDS.enableExposureAnalysis,
    ),
    detectUnderexposed: bool('detectUnderexposed', DEFAULT_THRESHOLDS.detectUnderexposed),
    detectOverexposed: bool('detectOverexposed', DEFAULT_THRESHOLDS.detectOverexposed),
    enableSharpnessEvaluation: bool(
      'enableSharpnessEvaluation',
      DEFAULT_THRESHOLDS.enableSharpnessEvaluation,
    ),
    enableSimilarityDetection: bool(
      'enableSimilarityDetection',
      DEFAULT_THRESHOLDS.enableSimilarityDetection,
    ),
    similarityThreshold: num('similarityThreshold', DEFAULT_THRESHOLDS.similarityThreshold, 1, 24),
    groupSimilarPhotos: bool('groupSimilarPhotos', DEFAULT_THRESHOLDS.groupSimilarPhotos),
    detectRawPlusJpegPairs: bool(
      'detectRawPlusJpegPairs',
      DEFAULT_THRESHOLDS.detectRawPlusJpegPairs,
    ),
  };
}

function loadAppSettings(): PersistedAppSettings {
  const fallbackTheme = loadThemeMode();
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) {
      return {
        themeMode: fallbackTheme,
        processingMode: 'automatic',
        thresholds: { ...DEFAULT_THRESHOLDS },
      };
    }
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const theme = parsed?.themeMode;
    const mode = parsed?.processingMode;
    return {
      themeMode:
        theme === 'light' || theme === 'dark' || theme === 'system' ? theme : fallbackTheme,
      processingMode:
        mode === 'automatic' || mode === 'battery' || mode === 'performance'
          ? mode
          : 'automatic',
      thresholds: migrateThresholds(parsed?.thresholds),
    };
  } catch {
    return {
      themeMode: fallbackTheme,
      processingMode: 'automatic',
      thresholds: { ...DEFAULT_THRESHOLDS },
    };
  }
}

function saveAppSettings(settings: PersistedAppSettings) {
  try {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    window.localStorage.setItem(THEME_STORAGE_KEY, settings.themeMode);
  } catch {
    // Ignore storage write errors
  }
}

function workersForProcessingMode(mode: ProcessingMode): number {
  if (mode === 'battery') return 1;
  if (mode === 'performance') return 8;
  return 0; // Automatic hardware-balanced parallelism
}

function loadRecentFolders(): string[] {
  try {
    const raw = window.localStorage.getItem(RECENT_FOLDERS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function saveRecentFolders(folders: string[]) {
  try {
    window.localStorage.setItem(RECENT_FOLDERS_KEY, JSON.stringify(folders));
  } catch {
    // Ignore storage quota errors
  }
}

function loadRecentFolderMeta(): Record<string, RecentFolderMeta> {
  try {
    const raw = window.localStorage.getItem(RECENT_FOLDER_META_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const valid: Record<string, RecentFolderMeta> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (
        v &&
        typeof v === 'object' &&
        typeof (v as RecentFolderMeta).lastAccessedAt === 'string' &&
        typeof (v as RecentFolderMeta).photoCount === 'number'
      ) {
        valid[k] = v as RecentFolderMeta;
      }
    }
    return valid;
  } catch {
    return {};
  }
}

function saveRecentFolderMeta(meta: Record<string, RecentFolderMeta>) {
  try {
    window.localStorage.setItem(RECENT_FOLDER_META_KEY, JSON.stringify(meta));
  } catch {
    // Ignore storage quota errors
  }
}

export default function App() {
  const [initialSettings] = useState<PersistedAppSettings>(() => loadAppSettings());
  const [themeMode, setThemeMode] = useState<ThemeMode>(initialSettings.themeMode);
  const [processingMode, setProcessingMode] = useState<ProcessingMode>(
    initialSettings.processingMode,
  );
  const [systemDark, setSystemDark] = useState<boolean>(() =>
    typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : false,
  );
  const [activeView, setActiveView] = useState<WorkspaceView>('import');
  const [completedSteps, setCompletedSteps] = useState<Set<WorkflowStepId>>(new Set());

  const [importSelection, setImportSelection] = useState<ImportSourceSelection | null>(null);
  const [recentFolders, setRecentFolders] = useState<string[]>(() => loadRecentFolders());
  const [recentFolderMeta, setRecentFolderMeta] = useState<Record<string, RecentFolderMeta>>(() =>
    loadRecentFolderMeta(),
  );
  const [isInspecting, setIsInspecting] = useState(false);
  const [inspectError, setInspectError] = useState<string | null>(null);

  const [photos, setPhotos] = useState<PhotoItem[]>([]);
  const [activeFilter, setActiveFilter] = useState<FilterMode>('All');
  const [sortMode, setSortMode] = useState<SortMode>('name');
  const [thresholds, setThresholds] = useState<QualityThresholds>(initialSettings.thresholds);
  const [selectedPhotoId, setSelectedPhotoId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [compareGroupId, setCompareGroupId] = useState<string | null>(null);

  // Processing state
  const [isScanning, setIsScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState<ScanProgress | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [recentProcessed, setRecentProcessed] = useState<ProcessedFeedEntry[]>([]);
  const [disconnectedDrive, setDisconnectedDrive] = useState<string | null>(null);

  // Multi-drive storage & resumable session state
  const [storageDrives, setStorageDrives] = useState<StorageDriveInfo[]>([]);
  const [storageConfig, setStorageConfig] = useState<WorkspaceStorageInfo | null>(null);
  const [savedSession, setSavedSession] = useState<PersistedSessionState | null>(null);

  // Lightroom & Export state
  const [lightroomConfig, setLightroomConfig] = useState<LightroomConfig>(
    DEFAULT_LIGHTROOM_CONFIG,
  );
  const [lightroomConnection, setLightroomConnection] =
    useState<LightroomConnectionReport | null>(null);
  const [showLightroomConfirm, setShowLightroomConfirm] = useState(false);
  const [isTransferring, setIsTransferring] = useState(false);
  const [transferProgress, setTransferProgress] =
    useState<LightroomTransferProgress | null>(null);
  const [transferReport, setTransferReport] = useState<LightroomTransferReport | null>(null);
  const [transferError, setTransferError] = useState<string | null>(null);

  // GPU & Hardware telemetry state
  const [gpuReport, setGpuReport] = useState<GpuCompatibilityReport | null>(null);
  const [isTestingGpu, setIsTestingGpu] = useState(false);
  const [gpuError, setGpuError] = useState<string | null>(null);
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

  const resolvedDark = themeMode === 'dark' || (themeMode === 'system' && systemDark);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, themeMode);
    } catch {
      // Ignore storage write error
    }
    document.documentElement.classList.toggle('dark', resolvedDark);
    document.body.style.backgroundColor = resolvedDark ? '#0C1622' : '#EAF5FF';
    document.body.style.color = resolvedDark ? '#D7E5F3' : '#243B53';
  }, [themeMode, resolvedDark]);

  // Initial Tauri backend hydration & event subscriptions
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
          setGpuError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!cancelled) setIsTestingGpu(false);
      });

    const targetWorkers = workersForProcessingMode(initialSettings.processingMode);
    invoke<number>('set_scan_worker_count', { workerCount: targetWorkers })
      .then((count) => {
        if (!cancelled) setWorkerCount(count);
      })
      .catch(() => {
        invoke<number>('get_scan_worker_count')
          .then((count) => {
            if (!cancelled) setWorkerCount(count);
          })
          .catch(() => {});
      });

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

    invoke<StorageDriveInfo[]>('list_storage_drives')
      .then((drives) => {
        if (!cancelled) setStorageDrives(drives);
      })
      .catch(() => {});

    invoke<WorkspaceStorageInfo>('get_storage_config')
      .then((cfg) => {
        if (!cancelled) setStorageConfig(cfg);
      })
      .catch(() => {});

    invoke<PersistedSessionState | null>('get_saved_session')
      .then((sess) => {
        if (!cancelled && sess && sess.remainingPaths.length > 0) {
          setSavedSession(sess);
          if (sess.completedPhotos.length > 0) {
            setPhotos(sess.completedPhotos);
          }
          if (sess.status === 'paused_drive_disconnected') {
            setDisconnectedDrive(sess.disconnectedDrive ?? sess.sourceDriveRoot ?? 'Drive sumber');
          }
        }
      })
      .catch(() => {});

    let unlistenScan: (() => void) | undefined;
    listen<ScanProgress>('scan-progress', (event) => {
      const payload = event.payload;
      setScanProgress(payload);
      if (payload.driveDisconnected) {
        setDisconnectedDrive(payload.disconnectedDrive ?? 'Drive sumber');
      }
      if (payload.currentFile && payload.currentFile !== 'Cancelled') {
        const nowStr = new Date().toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        });
        setRecentProcessed((prev) => [
          {
            fileName: payload.currentFile,
            processedIndex: payload.processed,
            timestamp: nowStr,
          },
          ...prev.slice(0, 29),
        ]);
      }
    })
      .then((fn) => {
        unlistenScan = fn;
      })
      .catch((err) => {
        console.warn('Failed to attach scan-progress listener:', err);
      });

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
      if (unlistenScan) unlistenScan();
      if (unlistenTransfer) unlistenTransfer();
      if (unlistenProfile) unlistenProfile();
    };
  }, [runningInTauri]);

  // Live hardware telemetry polling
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
    const intervalMs =
      activeView === 'gpu-monitor' || isScanning || isRunningBenchmark ? 1000 : 3000;
    const timer = window.setInterval(sampleNow, intervalMs);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [runningInTauri, activeView, isScanning, isRunningBenchmark]);

  // Elapsed processing timer
  useEffect(() => {
    if (!isScanning) return;
    const startedAt = Date.now();
    setElapsedSeconds(0);
    const timer = window.setInterval(() => {
      setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000));
    }, 500);
    return () => {
      window.clearInterval(timer);
    };
  }, [isScanning]);

  const recordRecentFolder = useCallback((folderPath: string, photoCount?: number) => {
    setRecentFolders((prev) => {
      const next = [folderPath, ...prev.filter((f) => f !== folderPath)].slice(0, 6);
      saveRecentFolders(next);
      return next;
    });
    if (typeof photoCount === 'number') {
      setRecentFolderMeta((prev) => {
        const next: Record<string, RecentFolderMeta> = {
          ...prev,
          [folderPath]: {
            lastAccessedAt: new Date().toISOString(),
            photoCount,
          },
        };
        saveRecentFolderMeta(next);
        return next;
      });
    }
  }, []);

  const handleRemoveRecentFolder = (folderPath: string) => {
    setRecentFolders((prev) => {
      const next = prev.filter((f) => f !== folderPath);
      saveRecentFolders(next);
      return next;
    });
    setRecentFolderMeta((prev) => {
      if (!(folderPath in prev)) return prev;
      const next = { ...prev };
      delete next[folderPath];
      saveRecentFolderMeta(next);
      return next;
    });
  };

  const handleInspectFolder = useCallback(
    async (folderPath: string) => {
      setInspectError(null);
      if (!runningInTauri) {
        setInspectError('Folder scanning requires the PhotoSelect AI Windows desktop app.');
        return;
      }
      setIsInspecting(true);
      try {
        const inspection = await invoke<ImportInspectionReport>('inspect_import_folder', {
          folderPath,
        });
        setImportSelection({
          mode: 'folder',
          folderPath,
          filePaths: [],
          inspection,
        });
        recordRecentFolder(folderPath, inspection.totalFiles);
        if (inspection.totalFiles > 0) {
          setCompletedSteps((prev) => new Set(prev).add('import'));
        } else {
          setInspectError(
            'No supported photographs (CR2, JPEG, PNG, WEBP, TIFF, BMP) were found in this folder.',
          );
        }
      } catch (e) {
        setInspectError(e instanceof Error ? e.message : String(e));
        throw e;
      } finally {
        setIsInspecting(false);
      }
    },
    [runningInTauri, recordRecentFolder],
  );

  const handleInspectFiles = useCallback(
    async (filePaths: string[]) => {
      setInspectError(null);
      if (!runningInTauri) {
        setInspectError('File inspection requires the PhotoSelect AI Windows desktop app.');
        return;
      }
      setIsInspecting(true);
      try {
        const inspection = await invoke<ImportInspectionReport>('inspect_import_files', {
          filePaths,
        });
        setImportSelection({
          mode: 'files',
          folderPath: null,
          filePaths,
          inspection,
        });
        if (inspection.totalFiles > 0) {
          setCompletedSteps((prev) => new Set(prev).add('import'));
        } else {
          setInspectError('None of the selected files match supported photo formats.');
        }
      } catch (e) {
        setInspectError(e instanceof Error ? e.message : String(e));
      } finally {
        setIsInspecting(false);
      }
    },
    [runningInTauri],
  );

  const applyScanSessionResult = useCallback(
    async (result: ScanSessionResult) => {
      setPhotos(result.photos);
      setActiveFilter('All');
      setSelectedPhotoId(null);
      setSelectedIds(new Set());
      setCompareGroupId(null);
      setTransferReport(null);
      setTransferError(null);

      if (result.status === 'paused_drive_disconnected') {
        setDisconnectedDrive(result.disconnectedDrive ?? 'Drive sumber');
        if (runningInTauri) {
          invoke<PersistedSessionState | null>('get_saved_session')
            .then((sess) => setSavedSession(sess))
            .catch(() => {});
          invoke<StorageDriveInfo[]>('list_storage_drives')
            .then((drives) => setStorageDrives(drives))
            .catch(() => {});
        }
        return;
      }

      if (result.status === 'cancelled') {
        setDisconnectedDrive(null);
        if (runningInTauri) {
          invoke<PersistedSessionState | null>('get_saved_session')
            .then((sess) => setSavedSession(sess))
            .catch(() => {});
        }
        return;
      }

      setDisconnectedDrive(null);
      setSavedSession(null);
      setCompletedSteps((prev) => {
        const next = new Set(prev);
        next.add('process');
        return next;
      });

      if (result.photos.length > 0) {
        setActiveView('review');
      }
    },
    [runningInTauri],
  );

  const handleStartProcessing = async () => {
    if (!importSelection || importSelection.inspection.totalFiles === 0) return;
    if (!runningInTauri) {
      setScanError('Image analysis requires the PhotoSelect AI Windows desktop application.');
      return;
    }

    setScanError(null);
    setDisconnectedDrive(null);
    setScanProgress({
      processed: 0,
      total: importSelection.inspection.totalFiles,
      currentFile: '',
      failedCount: 0,
      cancelled: false,
    });
    setRecentProcessed([]);
    setCompletedSteps((prev) => {
      const next = new Set(prev);
      next.add('import');
      next.add('settings');
      next.add('confirm');
      return next;
    });
    setActiveView('process');
    setIsScanning(true);

    try {
      const result =
        importSelection.mode === 'folder' && importSelection.folderPath
          ? await invoke<ScanSessionResult>('scan_and_analyze_folder', {
              folderPath: importSelection.folderPath,
              thresholds,
            })
          : await invoke<ScanSessionResult>('scan_selected_files', {
              filePaths: importSelection.filePaths,
              thresholds,
            });

      await applyScanSessionResult(result);
    } catch (e) {
      setScanError(e instanceof Error ? e.message : String(e));
    } finally {
      setIsScanning(false);
    }
  };

  const handleResumeSession = async () => {
    if (!runningInTauri) return;
    setScanError(null);
    setDisconnectedDrive(null);
    setActiveView('process');
    setIsScanning(true);
    setScanProgress({
      processed: savedSession?.completedPhotos.length ?? photos.length,
      total: savedSession?.allSourcePaths.length ?? 0,
      currentFile: '',
      failedCount: 0,
      cancelled: false,
    });

    try {
      const result = await invoke<ScanSessionResult>('resume_scan_session', {
        thresholds,
      });
      await applyScanSessionResult(result);
    } catch (e) {
      setScanError(e instanceof Error ? e.message : String(e));
      if (savedSession?.status === 'paused_drive_disconnected') {
        setDisconnectedDrive(savedSession.disconnectedDrive ?? savedSession.sourceDriveRoot ?? 'Drive sumber');
      }
    } finally {
      setIsScanning(false);
    }
  };

  const handleDiscardSavedSession = async () => {
    setDisconnectedDrive(null);
    setSavedSession(null);
    if (!runningInTauri) return;
    try {
      await invoke('discard_saved_session');
    } catch {
      // Ignore discard cleanup error
    }
  };

  const handleRefreshDrives = async () => {
    if (!runningInTauri) return;
    try {
      const drives = await invoke<StorageDriveInfo[]>('list_storage_drives');
      setStorageDrives(drives);
    } catch {
      // Ignore drive refresh failure
    }
  };

  const handleChangeWorkingDirectory = async (workingDir: string) => {
    if (!runningInTauri) return;
    const updated = await invoke<WorkspaceStorageInfo>('set_working_directory', {
      workingDir,
    });
    setStorageConfig(updated);
  };

  const handleResetWorkingDirectory = async () => {
    if (!runningInTauri) return;
    const updated = await invoke<WorkspaceStorageInfo>('reset_working_directory');
    setStorageConfig(updated);
  };

  const handleCancelScan = async () => {
    if (!runningInTauri) return;
    try {
      await invoke('cancel_scan');
    } catch (e) {
      setScanError(e instanceof Error ? e.message : String(e));
    }
  };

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

  const handleClearThumbnailCache = async (): Promise<number> => {
    if (!runningInTauri) return 0;
    return invoke<number>('clear_thumbnail_cache');
  };

  const applyProcessingModeToBackend = async (nextMode: ProcessingMode, nextGpuPref?: string) => {
    const targetWorkers = workersForProcessingMode(nextMode);
    await handleWorkerCountChange(targetWorkers);
    if (runningInTauri && nextGpuPref && (!gpuReport || gpuReport.preference !== nextGpuPref)) {
      await handleRunGpuTest(nextGpuPref);
    }
  };

  const handleSaveSettings = async (
    nextSettings: PersistedAppSettings,
    nextGpuPref?: string,
  ) => {
    setThemeMode(nextSettings.themeMode);
    setProcessingMode(nextSettings.processingMode);
    setThresholds(nextSettings.thresholds);
    saveAppSettings(nextSettings);
    await applyProcessingModeToBackend(nextSettings.processingMode, nextGpuPref);
    setCompletedSteps((prev) => new Set(prev).add('settings'));
  };

  const handleResetSettings = async () => {
    const defaults: PersistedAppSettings = {
      themeMode: 'light',
      processingMode: 'automatic',
      thresholds: { ...DEFAULT_THRESHOLDS },
    };
    setThemeMode(defaults.themeMode);
    setProcessingMode(defaults.processingMode);
    setThresholds(defaults.thresholds);
    saveAppSettings(defaults);
    await applyProcessingModeToBackend(defaults.processingMode, 'auto');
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
        sourceFolder: importSelection?.folderPath ?? null,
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

  const handleStatusChange = (id: string, status: SelectionStatus) => {
    setPhotos((prev) =>
      prev.map((p) => (p.id === id ? { ...p, selectionStatus: status } : p)),
    );
  };

  const handleToggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const bestPhotoIds = useMemo(() => {
    const ids = new Set<string>();
    const valid = photos.filter((p) => !p.error && p.qualityScore !== null);
    if (valid.length === 0) return ids;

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

  const duplicateGroupIds = useMemo(() => {
    const seen = new Set<string>();
    const ordered: string[] = [];
    for (const p of photos) {
      if (p.duplicateGroup && !seen.has(p.duplicateGroup)) {
        seen.add(p.duplicateGroup);
        ordered.push(p.duplicateGroup);
      }
    }
    return ordered;
  }, [photos]);

  const compareGroupPhotos = useMemo(
    () =>
      compareGroupId
        ? photos.filter((p) => p.duplicateGroup === compareGroupId)
        : [],
    [photos, compareGroupId],
  );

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
      return [...filtered].sort((a, b) => (b.qualityScore ?? -1) - (a.qualityScore ?? -1));
    }
    if (sortMode === 'sharpness') {
      return [...filtered].sort((a, b) => (b.sharpnessScore ?? -1) - (a.sharpnessScore ?? -1));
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
      setCompletedSteps((prev) => new Set(prev).add('export'));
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

  const selectedIndex = useMemo(
    () =>
      selectedPhotoId
        ? filteredAndSortedPhotos.findIndex((p) => p.id === selectedPhotoId)
        : -1,
    [filteredAndSortedPhotos, selectedPhotoId],
  );

  const selectedPhoto = selectedIndex >= 0 ? filteredAndSortedPhotos[selectedIndex] : null;
  const lightroomConfigured = Boolean(
    lightroomConfig.enabled && lightroomConfig.watchedFolder.trim(),
  );

  const activeSidebarNav: SidebarNavId = useMemo(() => {
    if (activeView === 'dashboard') return 'dashboard';
    if (activeView === 'import') return 'import';
    if (activeView === 'process') return 'processing';
    if (activeView === 'settings') return 'settings';
    if (activeView === 'gpu-monitor') return 'gpu-monitor';
    if (activeView === 'export') return 'lightroom';
    if (activeView === 'review') {
      if (activeFilter === 'Recommended') return 'recommended';
      if (activeFilter === 'Review') return 'review';
      if (activeFilter === 'Rejected') return 'rejected';
      if (activeFilter === 'Duplicates') return 'similar';
      return 'library';
    }
    return 'import';
  }, [activeView, activeFilter]);

  const currentWorkflowStep: WorkflowStepId = useMemo(() => {
    if (
      activeView === 'import' ||
      activeView === 'settings' ||
      activeView === 'confirm' ||
      activeView === 'process' ||
      activeView === 'review' ||
      activeView === 'export'
    ) {
      return activeView;
    }
    if (photos.length > 0) return 'review';
    if (importSelection) return 'confirm';
    return 'import';
  }, [activeView, photos.length, importSelection]);

  const handleSidebarNavigate = (nav: SidebarNavId) => {
    switch (nav) {
      case 'dashboard':
        setActiveView('dashboard');
        break;
      case 'import':
        setActiveView('import');
        break;
      case 'processing':
        setActiveView('process');
        break;
      case 'library':
        setActiveFilter('All');
        setActiveView('review');
        break;
      case 'recommended':
        setActiveFilter('Recommended');
        setActiveView('review');
        break;
      case 'review':
        setActiveFilter('Review');
        setActiveView('review');
        break;
      case 'rejected':
        setActiveFilter('Rejected');
        setActiveView('review');
        break;
      case 'similar':
        setActiveFilter('Duplicates');
        setActiveView('review');
        break;
      case 'gpu-monitor':
        setActiveView('gpu-monitor');
        break;
      case 'lightroom':
        setActiveView('export');
        break;
      case 'settings':
        setActiveView('settings');
        break;
    }
  };

  const canAccessConfirm = Boolean(importSelection && importSelection.inspection.totalFiles > 0);
  const canAccessReview = photos.length > 0;

  return (
    <div className="h-screen bg-ps-bg text-ps-text flex flex-col overflow-hidden transition-colors">
      <TopBar
        runningInTauri={runningInTauri}
        resolvedDark={resolvedDark}
        onToggleQuickTheme={() => {
          const nextTheme: ThemeMode = resolvedDark ? 'light' : 'dark';
          setThemeMode(nextTheme);
          saveAppSettings({
            themeMode: nextTheme,
            processingMode,
            thresholds,
          });
        }}
        onOpenSettings={() => setActiveView('settings')}
        onGoHome={() => setActiveView('dashboard')}
      />

      <div className="flex-1 flex min-h-0">
        <Sidebar
          activeNav={activeSidebarNav}
          photos={photos}
          isScanning={isScanning}
          lightroomConfigured={lightroomConfigured}
          onNavigate={handleSidebarNavigate}
        />

        <div className="flex-1 flex flex-col min-w-0 min-h-0">
          <WorkflowStepper
            currentStep={currentWorkflowStep}
            completedSteps={completedSteps}
            canAccessConfirm={canAccessConfirm}
            canAccessProcess={
              isScanning ||
              canAccessReview ||
              completedSteps.has('process') ||
              Boolean(disconnectedDrive) ||
              Boolean(savedSession)
            }
            canAccessReview={canAccessReview}
            isScanning={isScanning}
            onSelectStep={(step) => setActiveView(step)}
          />

          <main className="flex-1 overflow-y-auto p-5 md:p-6">
            {activeView === 'dashboard' && (
              <DashboardScreen
                photos={photos}
                importSelection={importSelection}
                recentFolders={recentFolders}
                recentFolderMeta={recentFolderMeta}
                lightroomConfig={lightroomConfig}
                storageConfig={storageConfig}
                savedSession={savedSession}
                onStartImport={() => setActiveView('import')}
                onSelectRecentFolder={async (folder) => {
                  setActiveView('import');
                  await handleInspectFolder(folder);
                }}
                onGoToReview={() => setActiveView('review')}
                onGoToLightroom={() => setActiveView('export')}
                onGoToSettings={() => setActiveView('settings')}
                onResumeSession={handleResumeSession}
                onDiscardSavedSession={handleDiscardSavedSession}
              />
            )}

            {activeView === 'import' && (
              <ImportScreen
                runningInTauri={runningInTauri}
                selection={importSelection}
                recentFolders={recentFolders}
                recentFolderMeta={recentFolderMeta}
                storageDrives={storageDrives}
                isInspecting={isInspecting}
                inspectError={inspectError}
                onInspectFolder={handleInspectFolder}
                onInspectFiles={handleInspectFiles}
                onRemoveRecentFolder={handleRemoveRecentFolder}
                onRefreshDrives={handleRefreshDrives}
                onContinueToSettings={() => {
                  setCompletedSteps((prev) => new Set(prev).add('import'));
                  setActiveView('settings');
                }}
              />
            )}

            {activeView === 'settings' && (
              <SettingsScreen
                runningInTauri={runningInTauri}
                themeMode={themeMode}
                processingMode={processingMode}
                thresholds={thresholds}
                storageConfig={storageConfig}
                gpuPreference={gpuReport?.preference ?? 'auto'}
                activeBackendName={gpuReport?.activeBackendName ?? 'Auto'}
                onPreviewThemeMode={(nextTheme) => {
                  setThemeMode(nextTheme);
                  saveAppSettings({
                    themeMode: nextTheme,
                    processingMode,
                    thresholds,
                  });
                }}
                onSaveSettings={handleSaveSettings}
                onResetSettings={handleResetSettings}
                onClearThumbnailCache={handleClearThumbnailCache}
                onChangeWorkingDirectory={handleChangeWorkingDirectory}
                onResetWorkingDirectory={handleResetWorkingDirectory}
              />
            )}

            {activeView === 'confirm' && importSelection && (
              <ConfirmScreen
                selection={importSelection}
                thresholds={thresholds}
                gpuReport={gpuReport}
                storageConfig={storageConfig}
                lastProfile={lastPipelineProfile}
                isScanning={isScanning}
                onBackToSettings={() => setActiveView('settings')}
                onStartProcessing={handleStartProcessing}
              />
            )}

            {activeView === 'process' && (
              <ProcessingScreen
                isScanning={isScanning}
                scanError={scanError}
                scanProgress={scanProgress}
                elapsedSeconds={elapsedSeconds}
                recentProcessed={recentProcessed}
                telemetry={hardwareTelemetry}
                gpuReport={gpuReport}
                lastProfile={lastPipelineProfile}
                workerCount={workerCount}
                photoCount={photos.length}
                disconnectedDrive={disconnectedDrive}
                savedSession={savedSession}
                onCancelScan={handleCancelScan}
                onResumeSession={handleResumeSession}
                onDiscardSavedSession={handleDiscardSavedSession}
                onContinueToReview={() => setActiveView('review')}
                onOpenGpuMonitor={() => setActiveView('gpu-monitor')}
              />
            )}

            {activeView === 'review' && (
              <ReviewScreen
                allPhotos={photos}
                filteredPhotos={filteredAndSortedPhotos}
                activeFilter={activeFilter}
                sortMode={sortMode}
                bestPhotoIds={bestPhotoIds}
                selectedIds={selectedIds}
                duplicateGroupIds={duplicateGroupIds}
                onFilterChange={setActiveFilter}
                onSortModeChange={setSortMode}
                onSelectPhoto={(photo) => setSelectedPhotoId(photo.id)}
                onToggleSelect={handleToggleSelect}
                onStatusChange={handleStatusChange}
                onSelectRecommended={handleSelectRecommended}
                onSelectVisible={handleSelectVisible}
                onClearSelection={handleClearSelection}
                onOpenCompareGroup={(groupId) => setCompareGroupId(groupId)}
                onProceedToExport={() => {
                  setCompletedSteps((prev) => new Set(prev).add('review'));
                  setActiveView('export');
                }}
              />
            )}

            {activeView === 'export' && (
              <ExportScreen
                runningInTauri={runningInTauri}
                allPhotos={photos}
                selectedPhotos={selectedPhotos}
                storageDrives={storageDrives}
                lightroomConfig={lightroomConfig}
                lightroomConnection={lightroomConnection}
                isTransferringLightroom={isTransferring}
                lightroomProgress={transferProgress}
                lightroomReport={transferReport}
                lightroomError={transferError}
                onSaveLightroomConfig={(savedConfig, report) => {
                  setLightroomConfig(savedConfig);
                  setLightroomConnection(report);
                }}
                onRequestSendToLightroom={() => setShowLightroomConfirm(true)}
                onDismissLightroomReport={() => setTransferReport(null)}
                onDismissLightroomError={() => setTransferError(null)}
                onBackToReview={() => setActiveView('review')}
              />
            )}

            {activeView === 'gpu-monitor' && (
              <GpuMonitorScreen
                report={gpuReport}
                telemetry={hardwareTelemetry}
                profile={lastPipelineProfile}
                benchmark={benchmarkReport}
                workerCount={workerCount}
                selectedFolder={importSelection?.folderPath ?? null}
                isTestingGpu={isTestingGpu}
                isRunningBenchmark={isRunningBenchmark}
                gpuError={gpuError}
                perfError={perfError}
                onRunGpuTest={handleRunGpuTest}
                onRefreshTelemetry={handleRefreshTelemetry}
                onWorkerCountChange={handleWorkerCountChange}
                onRunBenchmark={handleRunBenchmark}
              />
            )}
          </main>
        </div>
      </div>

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

      {compareGroupId && compareGroupPhotos.length > 0 && (
        <CompareSimilarModal
          groupId={compareGroupId}
          groupIds={duplicateGroupIds}
          photos={compareGroupPhotos}
          selectedIds={selectedIds}
          onSelectGroup={(id) => setCompareGroupId(id)}
          onToggleSelect={handleToggleSelect}
          onStatusChange={handleStatusChange}
          onOpenPreview={(photo) => setSelectedPhotoId(photo.id)}
          onClose={() => setCompareGroupId(null)}
        />
      )}

      {showLightroomConfirm && (
        <LightroomConfirmModal
          selectedPhotos={selectedPhotos}
          config={lightroomConfig}
          onCancel={() => setShowLightroomConfirm(false)}
          onOpenSettings={() => {
            setShowLightroomConfirm(false);
            setActiveView('export');
          }}
          onConfirm={handleConfirmSendToLightroom}
        />
      )}
    </div>
  );
}
