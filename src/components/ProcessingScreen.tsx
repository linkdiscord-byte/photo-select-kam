import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Circle,
  Cpu,
  FileImage,
  Loader2,
  Play,
  XCircle,
} from 'lucide-react';
import type {
  GpuCompatibilityReport,
  HardwareMetricsSnapshot,
  PipelineProfileReport,
} from '../types/gpu';
import type { PersistedSessionState, ScanProgress } from '../types/photo';

export interface ProcessedFeedEntry {
  fileName: string;
  processedIndex: number;
  timestamp: string;
}

interface ProcessingScreenProps {
  isScanning: boolean;
  scanError: string | null;
  scanProgress: ScanProgress | null;
  elapsedSeconds: number;
  recentProcessed: ProcessedFeedEntry[];
  telemetry: HardwareMetricsSnapshot | null;
  gpuReport: GpuCompatibilityReport | null;
  lastProfile: PipelineProfileReport | null;
  workerCount: number;
  photoCount: number;
  disconnectedDrive: string | null;
  savedSession: PersistedSessionState | null;
  onCancelScan: () => void;
  onResumeSession: () => void;
  onDiscardSavedSession: () => void;
  onContinueToReview: () => void;
  onOpenGpuMonitor: () => void;
}

type StageState = 'pending' | 'running' | 'completed' | 'failed';

function formatElapsed(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export default function ProcessingScreen({
  isScanning,
  scanError,
  scanProgress,
  elapsedSeconds,
  recentProcessed,
  telemetry,
  gpuReport,
  lastProfile,
  workerCount,
  photoCount,
  disconnectedDrive,
  savedSession,
  onCancelScan,
  onResumeSession,
  onDiscardSavedSession,
  onContinueToReview,
  onOpenGpuMonitor,
}: ProcessingScreenProps) {
  const isDriveDisconnected =
    !isScanning &&
    (Boolean(disconnectedDrive) ||
      Boolean(scanProgress?.driveDisconnected) ||
      savedSession?.status === 'paused_drive_disconnected');

  const isCompleted =
    !isScanning &&
    !scanError &&
    !scanProgress?.cancelled &&
    !isDriveDisconnected &&
    photoCount > 0;
  const isCancelled = !isScanning && Boolean(scanProgress?.cancelled) && !isDriveDisconnected;
  const hasError = !isScanning && Boolean(scanError) && !isDriveDisconnected;

  const processed =
    scanProgress?.processed ??
    (isDriveDisconnected && savedSession
      ? savedSession.completedPhotos.length
      : isScanning
        ? 0
        : photoCount);
  const total =
    scanProgress?.total ??
    (isDriveDisconnected && savedSession
      ? savedSession.allSourcePaths.length
      : isScanning
        ? 0
        : photoCount);
  const pct =
    total > 0 ? Math.min(100, Math.round((processed / total) * 100)) : isScanning ? 0 : 100;

  const disconnectedDriveName =
    disconnectedDrive ??
    scanProgress?.disconnectedDrive ??
    savedSession?.disconnectedDrive ??
    savedSession?.sourceDriveRoot ??
    'Drive sumber';

  const stageNames = [
    'Starting up',
    'Reading photo folder',
    'Filtering supported formats',
    'Checking GPU acceleration',
    'Decoding Canon CR2 & JPEG',
    'Preprocessing & resizing',
    'Running blur & sharpness detection',
    'Evaluating exposure & brightness',
    'Computing quality scores',
    'Detecting similar photos (dHash)',
    'Finalizing results',
  ];

  const getStageState = (idx: number): StageState => {
    if (hasError || isDriveDisconnected) {
      if (idx <= 3) return 'completed';
      if (idx === 4) return 'failed';
      return 'pending';
    }
    if (isCancelled) {
      if (idx <= 4) return 'completed';
      if (idx === 5) return 'failed';
      return 'pending';
    }
    if (isCompleted) {
      return 'completed';
    }
    if (!isScanning) {
      return 'pending';
    }

    if (total === 0) {
      if (idx === 0) return 'completed';
      if (idx <= 3) return 'running';
      return 'pending';
    }

    if (idx <= 3) return 'completed';

    if (processed < total) {
      if (idx >= 4 && idx <= 8) return 'running';
      return 'pending';
    }

    if (idx <= 8) return 'completed';
    return 'running';
  };

  const headline = isDriveDisconnected
    ? `Drive ${disconnectedDriveName} terputus — progres sesi tersimpan aman`
    : hasError
      ? 'Processing encountered an error'
      : isCancelled
        ? 'Processing cancelled by user'
        : isCompleted
          ? 'Analysis complete — ready for review'
          : total === 0
            ? 'Preparing folder & hardware runtime...'
            : processed >= total
              ? 'Clustering similar photos & finalizing report...'
              : 'Analyzing image content...';

  return (
    <div className="max-w-[1220px] mx-auto space-y-5">
      {/* Top Status Banner */}
      <div className="ps-card p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Activity size={18} className="text-ps-blue" />
            <h1 className="text-xl font-bold text-ps-navy">
              {isScanning ? '4. Processing Photographs' : '4. Processing Summary'}
            </h1>
          </div>
          <p className="text-xs text-ps-muted">
            {scanProgress?.activeBackend ?? gpuReport?.activeBackendName ?? 'Auto'} · Direct read-only source access
          </p>
        </div>

        <div className="flex items-center gap-6">
          <div className="text-right">
            <p className="text-[11px] uppercase tracking-wider font-semibold text-ps-muted">
              Elapsed
            </p>
            <p className="text-lg font-bold font-mono tabular-nums text-ps-navy">
              {formatElapsed(elapsedSeconds)}
            </p>
          </div>

          <div className="text-right">
            <p className="text-[11px] uppercase tracking-wider font-semibold text-ps-muted">
              Completion
            </p>
            <p className="text-lg font-bold font-mono tabular-nums text-ps-blue">{pct}%</p>
          </div>

          {isScanning ? (
            <button
              type="button"
              onClick={onCancelScan}
              className="px-4 py-2.5 rounded-xl bg-ps-error-bg hover:bg-ps-error-bg text-ps-error border border-ps-error-border text-xs font-bold tracking-wide transition-colors cursor-pointer"
            >
              CANCEL
            </button>
          ) : (
            photoCount > 0 && (
              <button
                type="button"
                onClick={onContinueToReview}
                className="px-5 py-2.5 rounded-xl bg-ps-success hover:bg-ps-success text-white text-xs font-bold flex items-center gap-2 shadow-sm transition-colors cursor-pointer"
              >
                <span>Open Review Workspace</span>
                <ArrowRight size={14} />
              </button>
            )
          )}
        </div>
      </div>

      {/* Removable Drive Disconnected Recovery Alert */}
      {isDriveDisconnected && (
        <section className="p-5 rounded-[14px] bg-ps-warn-bg border border-ps-warn-border flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div className="flex items-start gap-3.5 min-w-0">
            <AlertTriangle size={20} className="text-ps-warning shrink-0 mt-0.5" />
            <div className="space-y-1 min-w-0">
              <h2 className="text-sm font-bold text-ps-navy">
                SD Card / Drive ({disconnectedDriveName}) dilepas saat proses berjalan
              </h2>
              <p className="text-xs text-ps-warn-text leading-relaxed">
                Pemrosesan dihentikan dengan aman tanpa menghapus foto asli. Sebanyak{' '}
                <strong className="font-mono">{processed}</strong> dari{' '}
                <strong className="font-mono">{total}</strong> foto sudah tersimpan. Sambungkan kembali drive sumber lalu klik Lanjutkan.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onResumeSession}
              className="px-4 py-2.5 rounded-xl bg-ps-blue hover:bg-ps-blue-hover text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-sm transition-colors cursor-pointer whitespace-nowrap"
            >
              <Play size={13} fill="currentColor" />
              <span>Sambungkan Ulang & Lanjutkan</span>
            </button>
            {savedSession && (
              <button
                type="button"
                onClick={onDiscardSavedSession}
                className="px-3.5 py-2.5 rounded-xl bg-ps-card hover:bg-ps-bg-soft border border-ps-border text-xs font-semibold text-ps-text transition-colors cursor-pointer whitespace-nowrap"
              >
                Hapus Sesi
              </button>
            )}
          </div>
        </section>
      )}

      {scanError && (
        <div className="p-4 rounded-xl bg-ps-error-bg border border-ps-error-border text-xs text-ps-error-text">
          {scanError}
        </div>
      )}

      {/* Main Progress Card */}
      <section className="ps-card p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <h2 className="text-base font-bold text-ps-navy">{headline}</h2>
            <p className="text-xs font-mono text-ps-muted truncate">
              {scanProgress?.currentFile
                ? `Current file: ${scanProgress.currentFile}`
                : isDriveDisconnected
                  ? 'Waiting for source drive reconnection...'
                  : isCompleted
                    ? `Processed ${photoCount} photographs cleanly`
                    : 'Initializing decode workers...'}
            </p>
          </div>

          <div className="flex items-center gap-4 text-xs font-mono tabular-nums">
            <span className="px-2.5 py-1 rounded-lg bg-ps-bg-soft border border-ps-border text-ps-navy font-semibold">
              {processed} / {total || '—'}
            </span>
            {(scanProgress?.photosPerSec || lastProfile?.photosPerSec) ? (
              <span className="text-ps-blue font-semibold">
                {(scanProgress?.photosPerSec ?? lastProfile?.photosPerSec ?? 0).toFixed(1)} photos/s
              </span>
            ) : null}
            {scanProgress && scanProgress.failedCount > 0 && (
              <span className="text-ps-error font-semibold">
                {scanProgress.failedCount} failed
              </span>
            )}
          </div>
        </div>

        {/* Large Blue Progress Bar */}
        <div className="w-full h-3.5 rounded-full bg-ps-bg border border-ps-border overflow-hidden">
          <div
            className={`h-full rounded-full transition-all duration-300 ${
              isDriveDisconnected
                ? 'bg-ps-warning'
                : hasError
                  ? 'bg-ps-error'
                  : isCompleted
                    ? 'bg-ps-success'
                    : 'bg-ps-blue'
            }`}
            style={{ width: `${pct}%` }}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-ps-muted">
          <span>
            CR2 Decode Time:{' '}
            {(scanProgress?.cr2DecodeMs ?? lastProfile?.stages.cr2DecodeMs ?? 0).toFixed(1)} ms
          </span>
          <span>
            GPU Inference Time:{' '}
            {(scanProgress?.gpuInferenceMs ?? lastProfile?.stages.gpuInferenceMs ?? 0).toFixed(1)} ms
          </span>
        </div>
      </section>

      {/* Two-Column Pipeline Stages & Live Hardware + Recent Feed */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <section className="lg:col-span-7 ps-card p-5 space-y-3">
          <h3 className="text-sm font-bold text-ps-navy pb-2 border-b border-ps-border">
            Pipeline Processing Stages
          </h3>
          <div className="divide-y divide-ps-border">
            {stageNames.map((name, idx) => {
              const state = getStageState(idx);
              return (
                <div
                  key={name}
                  className="py-2.5 flex items-center justify-between gap-3 text-xs"
                >
                  <div className="flex items-center gap-2.5">
                    {state === 'completed' ? (
                      <CheckCircle2 size={15} className="text-ps-success shrink-0" />
                    ) : state === 'running' ? (
                      <Loader2 size={15} className="text-ps-blue animate-spin shrink-0" />
                    ) : state === 'failed' ? (
                      <XCircle size={15} className="text-ps-error shrink-0" />
                    ) : (
                      <Circle size={15} className="text-ps-border-strong shrink-0" />
                    )}
                    <span
                      className={
                        state === 'pending'
                          ? 'text-ps-muted'
                          : state === 'failed'
                            ? 'font-semibold text-ps-error'
                            : 'font-medium text-ps-navy'
                      }
                    >
                      {name}
                    </span>
                  </div>

                  <span
                    className={`text-[11px] font-mono font-semibold uppercase ${
                      state === 'completed'
                        ? 'text-ps-success'
                        : state === 'running'
                          ? 'text-ps-blue'
                          : state === 'failed'
                            ? 'text-ps-error'
                            : 'text-ps-muted'
                    }`}
                  >
                    {state}
                  </span>
                </div>
              );
            })}
          </div>
        </section>

        <div className="lg:col-span-5 space-y-5">
          <section className="ps-card p-5 space-y-3.5">
            <div className="flex items-center justify-between pb-2 border-b border-ps-border">
              <div className="flex items-center gap-2">
                <Cpu size={15} className="text-ps-blue" />
                <h3 className="text-sm font-bold text-ps-navy">Hardware Monitor</h3>
              </div>
              <button
                type="button"
                onClick={onOpenGpuMonitor}
                className="text-xs font-semibold text-ps-blue hover:underline cursor-pointer"
              >
                Full Details
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="p-3 rounded-xl bg-ps-bg-soft border border-ps-border">
                <span className="text-ps-muted">CPU Utilization</span>
                <p className="text-lg font-bold font-mono tabular-nums text-ps-navy mt-0.5">
                  {telemetry ? `${telemetry.cpuUtilizationPercent.toFixed(0)}%` : '—'}
                </p>
              </div>
              <div className="p-3 rounded-xl bg-ps-bg-soft border border-ps-border">
                <span className="text-ps-muted">GPU Engine</span>
                <p className="text-lg font-bold font-mono tabular-nums text-ps-blue mt-0.5">
                  {telemetry?.gpuUtilizationAvailable && telemetry.gpuUtilizationPercent !== null
                    ? `${telemetry.gpuUtilizationPercent.toFixed(0)}%`
                    : 'N/A'}
                </p>
              </div>
              <div className="p-3 rounded-xl bg-ps-bg-soft border border-ps-border">
                <span className="text-ps-muted">VRAM Usage</span>
                <p className="text-sm font-bold font-mono tabular-nums text-ps-text mt-1">
                  {telemetry?.gpuMemoryUsedMb !== null && telemetry?.gpuMemoryUsedMb !== undefined
                    ? `${telemetry.gpuMemoryUsedMb} / ${telemetry.gpuMemoryTotalMb ?? '—'} MB`
                    : 'N/A'}
                </p>
              </div>
              <div className="p-3 rounded-xl bg-ps-bg-soft border border-ps-border">
                <span className="text-ps-muted">Workers / Batch</span>
                <p className="text-sm font-bold font-mono tabular-nums text-ps-text mt-1">
                  {workerCount === 0 ? 'Auto' : workerCount} · Batch{' '}
                  {telemetry?.currentBatchSize ?? gpuReport?.activeProfile.batchSize ?? 1}
                </p>
              </div>
            </div>
          </section>

          <section className="ps-card p-5 space-y-3">
            <div className="flex items-center justify-between pb-2 border-b border-ps-border">
              <h3 className="text-sm font-bold text-ps-navy">Recently Processed</h3>
              <span className="text-[11px] font-mono text-ps-muted">
                {recentProcessed.length} events
              </span>
            </div>

            {recentProcessed.length === 0 ? (
              <p className="text-xs text-ps-muted py-4 text-center">
                Processed filenames appear here as batches complete.
              </p>
            ) : (
              <div className="max-h-56 overflow-y-auto divide-y divide-ps-border">
                {recentProcessed.map((entry, idx) => (
                  <div
                    key={`${entry.fileName}-${entry.processedIndex}-${idx}`}
                    className="py-2 flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <FileImage size={13} className="text-ps-blue shrink-0" />
                      <span className="font-mono text-ps-text truncate">{entry.fileName}</span>
                    </div>
                    <span className="text-[11px] font-mono text-ps-muted shrink-0">
                      #{entry.processedIndex} · {entry.timestamp}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
