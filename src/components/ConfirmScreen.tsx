import {
  ArrowLeft,
  CheckCircle2,
  Cpu,
  FolderOpen,
  Play,
  Sliders,
  Timer,
} from 'lucide-react';
import type { GpuCompatibilityReport, PipelineProfileReport } from '../types/gpu';
import type { ImportSourceSelection, QualityThresholds } from '../types/photo';

interface ConfirmScreenProps {
  selection: ImportSourceSelection;
  thresholds: QualityThresholds;
  gpuReport: GpuCompatibilityReport | null;
  workerCount: number;
  lastProfile: PipelineProfileReport | null;
  isScanning: boolean;
  onBackToSettings: () => void;
  onStartProcessing: () => void;
}

function formatDurationMs(ms: number): string {
  const totalSec = Math.max(1, Math.round(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export default function ConfirmScreen({
  selection,
  thresholds,
  gpuReport,
  workerCount,
  lastProfile,
  isScanning,
  onBackToSettings,
  onStartProcessing,
}: ConfirmScreenProps) {
  const { inspection } = selection;

  // Estimate strictly from real recorded run throughput when available; never fabricate estimates.
  const hasRealBaseline = Boolean(lastProfile && lastProfile.avgMsPerPhoto > 0);
  const estimatedMs =
    hasRealBaseline && lastProfile
      ? lastProfile.avgMsPerPhoto * inspection.totalFiles
      : null;

  return (
    <div className="max-w-[1040px] mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-ps-navy">3. Confirm Analysis Plan</h1>
          <p className="text-sm text-ps-muted">
            Verify your photo batch, AI rules, and hardware acceleration before starting processing.
          </p>
        </div>

        <button
          type="button"
          onClick={onBackToSettings}
          className="px-4 py-2 rounded-xl bg-ps-card hover:bg-ps-bg-soft border border-ps-border text-xs font-semibold text-ps-text flex items-center gap-1.5 transition-colors"
        >
          <ArrowLeft size={14} />
          <span>Back to Settings</span>
        </button>
      </div>

      {/* Confirmation Summary Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        {/* Source Summary */}
        <section className="ps-card p-5 space-y-4">
          <div className="flex items-center gap-2.5 pb-3 border-b border-ps-border">
            <div className="w-8 h-8 rounded-lg bg-ps-bg text-ps-blue flex items-center justify-center">
              <FolderOpen size={16} />
            </div>
            <div>
              <h2 className="text-sm font-bold text-ps-navy">Photo Source</h2>
              <p className="text-[11px] text-ps-muted">
                {inspection.sourceMode === 'folder' ? 'Folder scan' : 'Selected files batch'}
              </p>
            </div>
          </div>

          <div className="p-3 rounded-xl bg-ps-bg-soft border border-ps-border">
            <p className="text-xs font-mono text-ps-navy break-all">{inspection.sourceLabel}</p>
          </div>

          <div className="grid grid-cols-2 gap-3 text-xs">
            <div className="p-3 rounded-xl bg-ps-bg-soft border border-ps-border">
              <span className="text-ps-muted">Total Photographs</span>
              <p className="text-lg font-bold font-mono tabular-nums text-ps-navy mt-0.5">
                {inspection.totalFiles}
              </p>
            </div>
            <div className="p-3 rounded-xl bg-ps-bg-soft border border-ps-border">
              <span className="text-ps-muted">Total Payload Size</span>
              <p className="text-lg font-bold font-mono tabular-nums text-ps-text mt-0.5">
                {formatBytes(inspection.totalSizeBytes)}
              </p>
            </div>
            <div className="p-3 rounded-xl bg-ps-bg-soft border border-ps-border">
              <span className="text-ps-muted">Canon CR2 RAW</span>
              <p className="text-base font-bold font-mono tabular-nums text-ps-blue mt-0.5">
                {inspection.cr2Count}
              </p>
            </div>
            <div className="p-3 rounded-xl bg-ps-bg-soft border border-ps-border">
              <span className="text-ps-muted">JPEG / Other</span>
              <p className="text-base font-bold font-mono tabular-nums text-ps-text mt-0.5">
                {inspection.jpegCount + inspection.otherCount}
              </p>
            </div>
          </div>
        </section>

        {/* AI & Hardware Summary */}
        <section className="ps-card p-5 space-y-4">
          <div className="flex items-center gap-2.5 pb-3 border-b border-ps-border">
            <div className="w-8 h-8 rounded-lg bg-ps-bg text-ps-blue flex items-center justify-center">
              <Sliders size={16} />
            </div>
            <div>
              <h2 className="text-sm font-bold text-ps-navy">Pipeline & Hardware</h2>
              <p className="text-[11px] text-ps-muted">Selected thresholds and acceleration engine</p>
            </div>
          </div>

          <div className="space-y-2.5 text-xs">
            <div className="flex items-center justify-between py-1.5 border-b border-ps-border">
              <span className="text-ps-muted">Blur Detection</span>
              <span className="font-semibold text-ps-navy">
                {thresholds.enableBlurDetection
                  ? `Active (Sharpness ≥ ${thresholds.blurSharpnessThreshold})`
                  : 'Disabled'}
              </span>
            </div>
            <div className="flex items-center justify-between py-1.5 border-b border-ps-border">
              <span className="text-ps-muted">Recommended Quality Cutoff</span>
              <span className="font-mono font-semibold text-ps-success">
                Score ≥ {thresholds.recommendedScoreThreshold}
              </span>
            </div>
            <div className="flex items-center justify-between py-1.5 border-b border-ps-border">
              <span className="text-ps-muted">Exposure Window</span>
              <span className="font-mono font-semibold text-ps-text">
                {thresholds.enableExposureAnalysis
                  ? `${thresholds.darkBrightnessThreshold}% – ${thresholds.brightBrightnessThreshold}%`
                  : 'Disabled'}
              </span>
            </div>
            <div className="flex items-center justify-between py-1.5 border-b border-ps-border">
              <span className="text-ps-muted">Similarity Clustering</span>
              <span className="font-semibold text-ps-navy">
                {thresholds.enableSimilarityDetection && thresholds.groupSimilarPhotos
                  ? `Enabled (dHash ≤ ${thresholds.similarityThreshold} bits)`
                  : 'Disabled'}
              </span>
            </div>
            <div className="flex items-center justify-between py-1.5">
              <span className="text-ps-muted flex items-center gap-1.5">
                <Cpu size={13} className="text-ps-blue" />
                <span>Compute Backend</span>
              </span>
              <span className="font-semibold text-ps-blue">
                {gpuReport?.activeBackendName ?? 'Auto'} ·{' '}
                {workerCount === 0 ? 'Auto workers' : `${workerCount} workers`}
              </span>
            </div>
          </div>
        </section>
      </div>

      {/* Estimate + Start CTA Banner */}
      <section className="ps-card p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 bg-ps-card">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-ps-bg text-ps-blue flex items-center justify-center shrink-0">
            <Timer size={20} />
          </div>
          <div className="space-y-0.5">
            <p className="text-sm font-bold text-ps-navy flex items-center gap-2">
              {estimatedMs !== null ? (
                <>
                  <span>Estimated duration: ~{formatDurationMs(estimatedMs)}</span>
                  <CheckCircle2 size={15} className="text-ps-success" />
                </>
              ) : (
                <span>Ready for full pipeline analysis</span>
              )}
            </p>
            <p className="text-xs text-ps-muted">
              {estimatedMs !== null && lastProfile
                ? `Projected from your previous scan average (${lastProfile.avgMsPerPhoto.toFixed(1)} ms/photo on ${lastProfile.activeBackend}).`
                : 'Live elapsed timer and real throughput (photos/sec) will stream once processing starts.'}
            </p>
          </div>
        </div>

        <button
          type="button"
          disabled={isScanning || inspection.totalFiles === 0}
          onClick={onStartProcessing}
          className="px-7 py-3 rounded-xl bg-ps-blue hover:bg-ps-blue-hover disabled:bg-ps-blue/40 text-white text-sm font-bold tracking-wide flex items-center justify-center gap-2.5 shadow-sm transition-colors shrink-0"
        >
          <Play size={16} fill="currentColor" />
          <span>START PROCESSING</span>
        </button>
      </section>
    </div>
  );
}
