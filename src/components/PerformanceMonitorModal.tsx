import { useMemo } from 'react';
import {
  Activity,
  AlertTriangle,
  Cpu,
  Gauge,
  Loader2,
  Play,
  RefreshCw,
  X,
} from 'lucide-react';
import type {
  BenchmarkSuiteReport,
  HardwareMetricsSnapshot,
  PipelineProfileReport,
} from '../types/gpu';

interface PerformanceMonitorModalProps {
  telemetry: HardwareMetricsSnapshot | null;
  profile: PipelineProfileReport | null;
  benchmark: BenchmarkSuiteReport | null;
  workerCount: number;
  selectedFolder: string | null;
  isRunningBenchmark: boolean;
  errorMessage: string | null;
  onRefreshTelemetry: () => void;
  onWorkerCountChange: (count: number) => void;
  onRunBenchmark: () => void;
  onClose: () => void;
}

interface StageRow {
  label: string;
  domain: 'Decode' | 'CPU' | 'GPU' | 'IPC';
  ms: number;
}

export default function PerformanceMonitorModal({
  telemetry,
  profile,
  benchmark,
  workerCount,
  selectedFolder,
  isRunningBenchmark,
  errorMessage,
  onRefreshTelemetry,
  onWorkerCountChange,
  onRunBenchmark,
  onClose,
}: PerformanceMonitorModalProps) {
  const stageRows: StageRow[] = useMemo(() => {
    if (!profile) return [];
    const s = profile.stages;
    return [
      { label: 'CR2 RAW Decoding', domain: 'Decode', ms: s.cr2DecodeMs },
      { label: 'JPEG / Standard Decoding', domain: 'Decode', ms: s.jpegDecodeMs },
      { label: 'Image Preprocessing & Resize', domain: 'CPU', ms: s.preprocessResizeMs },
      { label: 'Tensor Creation (Pooled FP32)', domain: 'CPU', ms: s.tensorCreateMs },
      { label: 'CPU-to-GPU Upload Transfer', domain: 'GPU', ms: s.cpuToGpuTransferMs },
      { label: 'GPU Compute Inference Kernel', domain: 'GPU', ms: s.gpuInferenceMs },
      { label: 'GPU-to-CPU Readback Transfer', domain: 'GPU', ms: s.gpuToCpuTransferMs },
      { label: 'Blur Detection (CPU Fallback)', domain: 'CPU', ms: s.blurDetectionMs },
      { label: 'Quality & Exposure Scoring', domain: 'CPU', ms: s.qualityScoringMs },
      { label: 'Thumbnail JPEG Encoding', domain: 'CPU', ms: s.thumbnailEncodeMs },
      { label: 'Similarity Detection (dHash)', domain: 'CPU', ms: s.similarityDetectionMs },
      { label: 'Result Aggregation', domain: 'CPU', ms: s.resultAggregationMs },
      { label: 'UI Progress IPC Events', domain: 'IPC', ms: s.uiUpdateMs },
    ];
  }, [profile]);

  const maxStageMs = useMemo(
    () => Math.max(0.01, ...stageRows.map((r) => r.ms)),
    [stageRows],
  );

  const totalStageSum = useMemo(
    () => stageRows.reduce((acc, r) => acc + r.ms, 0),
    [stageRows],
  );

  const vramUsagePct = useMemo(() => {
    if (
      !telemetry ||
      telemetry.gpuMemoryUsedMb === null ||
      !telemetry.gpuMemoryTotalMb ||
      telemetry.gpuMemoryTotalMb <= 0
    ) {
      return null;
    }
    return Math.min(
      100,
      Math.round((telemetry.gpuMemoryUsedMb / telemetry.gpuMemoryTotalMb) * 100),
    );
  }, [telemetry]);

  return (
    <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
      <div className="w-full max-w-4xl bg-neutral-950 border border-neutral-800 rounded-xl overflow-hidden flex flex-col max-h-[92vh]">
        <div className="flex items-center justify-between px-5 py-4 border-b border-neutral-800 bg-neutral-900">
          <div>
            <h2 className="text-base font-semibold text-neutral-100 flex items-center gap-2">
              <Gauge size={17} className="text-blue-400" />
              Pipeline Profiler &amp; Hardware Monitor
            </h2>
            <p className="text-xs text-neutral-400 mt-0.5">
              Real-time CPU/GPU telemetry · 13-stage timing breakdown · Adaptive batching benchmark
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onRefreshTelemetry}
              className="px-2.5 py-1.5 rounded bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-xs flex items-center gap-1.5 whitespace-nowrap shrink-0"
              title="Sample live hardware counters now"
            >
              <RefreshCw size={13} />
              Refresh
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded hover:bg-neutral-800 text-neutral-400 hover:text-neutral-100"
              aria-label="Close performance monitor"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="p-5 overflow-y-auto space-y-6 text-xs">
          {errorMessage && (
            <div className="p-3 rounded-lg bg-red-950/40 border border-red-800 text-red-200 flex items-start gap-2">
              <AlertTriangle size={15} className="text-red-400 shrink-0 mt-0.5" />
              <span>{errorMessage}</span>
            </div>
          )}

          {/* Section 1: Real-time Hardware Counters */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-semibold text-neutral-200 flex items-center gap-1.5">
                <Activity size={14} className="text-blue-400" />
                Live Hardware Telemetry
              </h3>
              <div className="flex items-center gap-2 text-neutral-400">
                <label htmlFor="worker-count-select">Decode Workers:</label>
                <select
                  id="worker-count-select"
                  value={workerCount}
                  onChange={(e) => onWorkerCountChange(Number(e.target.value))}
                  className="bg-neutral-900 border border-neutral-800 rounded px-2 py-1 text-neutral-100 text-xs"
                >
                  <option value={0}>Auto (Safe 2–4)</option>
                  <option value={1}>1 Worker (Low RAM / Dual-Core)</option>
                  <option value={2}>2 Workers</option>
                  <option value={4}>4 Workers</option>
                  <option value={6}>6 Workers</option>
                  <option value={8}>8 Workers</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
              <div className="p-3.5 rounded-lg bg-neutral-900 border border-neutral-800 space-y-2">
                <div className="flex items-center justify-between text-neutral-400">
                  <span>CPU Utilization</span>
                  <span className="font-mono tabular-nums text-neutral-100 font-semibold">
                    {telemetry ? `${telemetry.cpuUtilizationPercent.toFixed(1)}%` : '—'}
                  </span>
                </div>
                <div className="w-full h-1.5 bg-neutral-800 rounded overflow-hidden">
                  <div
                    className="h-full bg-blue-500 transition-all"
                    style={{
                      width: `${Math.min(100, telemetry?.cpuUtilizationPercent ?? 0)}%`,
                    }}
                  />
                </div>
                <p className="text-[11px] text-neutral-500">OS GetSystemTimes</p>
              </div>

              <div className="p-3.5 rounded-lg bg-neutral-900 border border-neutral-800 space-y-2">
                <div className="flex items-center justify-between text-neutral-400">
                  <span>GPU Utilization</span>
                  <span className="font-mono tabular-nums text-neutral-100 font-semibold">
                    {telemetry?.gpuUtilizationAvailable && telemetry.gpuUtilizationPercent !== null
                      ? `${telemetry.gpuUtilizationPercent.toFixed(1)}%`
                      : 'N/A'}
                  </span>
                </div>
                <div className="w-full h-1.5 bg-neutral-800 rounded overflow-hidden">
                  <div
                    className="h-full bg-emerald-500 transition-all"
                    style={{
                      width: `${
                        telemetry?.gpuUtilizationAvailable &&
                        telemetry.gpuUtilizationPercent !== null
                          ? Math.min(100, telemetry.gpuUtilizationPercent)
                          : 0
                      }%`,
                    }}
                  />
                </div>
                <p className="text-[11px] text-neutral-500 truncate" title={telemetry?.gpuUtilizationSource}>
                  {telemetry?.gpuUtilizationSource ?? 'Sampling...'}
                </p>
              </div>

              <div className="p-3.5 rounded-lg bg-neutral-900 border border-neutral-800 space-y-2">
                <div className="flex items-center justify-between text-neutral-400">
                  <span>GPU Memory</span>
                  <span className="font-mono tabular-nums text-neutral-100 font-semibold">
                    {telemetry?.gpuMemoryUsedMb !== null && telemetry?.gpuMemoryUsedMb !== undefined
                      ? `${telemetry.gpuMemoryUsedMb} MB`
                      : '—'}
                  </span>
                </div>
                <div className="w-full h-1.5 bg-neutral-800 rounded overflow-hidden">
                  <div
                    className="h-full bg-amber-500 transition-all"
                    style={{ width: `${vramUsagePct ?? 0}%` }}
                  />
                </div>
                <p className="text-[11px] text-neutral-500 font-mono tabular-nums">
                  Budget {telemetry?.gpuMemoryBudgetMb ?? '—'} / {telemetry?.gpuMemoryTotalMb ?? '—'} MB
                </p>
              </div>

              <div className="p-3.5 rounded-lg bg-neutral-900 border border-neutral-800 space-y-1">
                <span className="text-neutral-400 block">Execution Engine</span>
                <p className="font-semibold text-neutral-100 truncate">
                  {telemetry?.activeBackend ?? 'Not initialized'}
                </p>
                <p className="text-[11px] text-neutral-400 font-mono tabular-nums">
                  {telemetry?.activeProfileTier ?? '—'} · Batch {telemetry?.currentBatchSize ?? 1}
                </p>
                <p className="text-[11px] text-neutral-500">
                  {telemetry?.inferenceVerified ? 'Verified Active' : 'CPU Fallback Mode'}
                </p>
              </div>
            </div>

            {telemetry?.telemetryNote && (
              <p className="text-[11px] text-neutral-400 px-1">{telemetry.telemetryNote}</p>
            )}
          </section>

          {/* Section 2: Last Scan Pipeline Stage Profiling */}
          <section className="space-y-3 border-t border-neutral-800 pt-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-semibold text-neutral-200 flex items-center gap-1.5">
                <Cpu size={14} className="text-emerald-400" />
                Full Image Pipeline Profile
              </h3>
              {profile && (
                <div className="flex flex-wrap items-center gap-2 text-[11px] text-neutral-400 font-mono tabular-nums">
                  <span>{profile.totalPhotos} photos</span>
                  <span aria-hidden="true">·</span>
                  <span>{profile.cr2Count} CR2 / {profile.standardCount} std</span>
                  <span aria-hidden="true">·</span>
                  <span>{profile.photosPerSec.toFixed(1)} photos/s</span>
                  <span aria-hidden="true">·</span>
                  <span>{profile.avgMsPerPhoto.toFixed(1)} ms/photo</span>
                </div>
              )}
            </div>

            {!profile ? (
              <div className="p-4 rounded-lg bg-neutral-900 border border-neutral-800 text-neutral-400">
                Scan a photo folder or run the benchmark below to capture exact CPU, decode, and
                GPU kernel timings across all 13 pipeline stages.
              </div>
            ) : (
              <div className="space-y-3">
                <div className="grid grid-cols-2 md:grid-cols-5 gap-2.5 text-[11px]">
                  <div className="p-2.5 rounded-lg bg-neutral-900 border border-neutral-800">
                    <span className="text-neutral-400 block">Wall Time</span>
                    <span className="font-mono tabular-nums text-sm font-semibold text-neutral-100">
                      {profile.totalWallMs.toFixed(1)} ms
                    </span>
                  </div>
                  <div className="p-2.5 rounded-lg bg-neutral-900 border border-neutral-800">
                    <span className="text-neutral-400 block">Image Decoding</span>
                    <span className="font-mono tabular-nums text-sm font-semibold text-neutral-100">
                      {profile.imageDecodingTotalMs.toFixed(1)} ms
                    </span>
                  </div>
                  <div className="p-2.5 rounded-lg bg-neutral-900 border border-neutral-800">
                    <span className="text-neutral-400 block">CPU Thread Time</span>
                    <span className="font-mono tabular-nums text-sm font-semibold text-neutral-100">
                      {profile.cpuProcessingMs.toFixed(1)} ms
                    </span>
                  </div>
                  <div className="p-2.5 rounded-lg bg-neutral-900 border border-neutral-800">
                    <span className="text-neutral-400 block">GPU Transfer + Kernel</span>
                    <span className="font-mono tabular-nums text-sm font-semibold text-emerald-300">
                      {profile.gpuInferenceTotalMs.toFixed(1)} ms
                    </span>
                  </div>
                  <div className="p-2.5 rounded-lg bg-neutral-900 border border-neutral-800">
                    <span className="text-neutral-400 block">Primary Bottleneck</span>
                    <span className="font-semibold text-amber-300 block truncate" title={profile.bottleneckStage}>
                      {profile.bottleneckStage} ({profile.bottleneckSharePercent.toFixed(0)}%)
                    </span>
                  </div>
                </div>

                <div className="rounded-lg border border-neutral-800 overflow-hidden bg-neutral-900/40">
                  <div className="grid grid-cols-12 px-3 py-2 bg-neutral-900 border-b border-neutral-800 text-[11px] font-medium text-neutral-400">
                    <span className="col-span-5">Pipeline Stage</span>
                    <span className="col-span-2">Subsystem</span>
                    <span className="col-span-3">Relative Load</span>
                    <span className="col-span-2 text-right">Time (ms)</span>
                  </div>
                  {stageRows.map((row) => {
                    const barPct = Math.round((row.ms / maxStageMs) * 100);
                    const sharePct = totalStageSum > 0 ? (row.ms / totalStageSum) * 100 : 0;
                    const barColor =
                      row.domain === 'GPU'
                        ? 'bg-emerald-500'
                        : row.domain === 'Decode'
                          ? 'bg-amber-500'
                          : row.domain === 'IPC'
                            ? 'bg-neutral-500'
                            : 'bg-blue-500';
                    return (
                      <div
                        key={row.label}
                        className="grid grid-cols-12 items-center px-3 py-1.5 border-b last:border-b-0 border-neutral-800/70 text-[11px]"
                      >
                        <span className="col-span-5 text-neutral-200 truncate">{row.label}</span>
                        <span className="col-span-2 text-neutral-400 font-mono">{row.domain}</span>
                        <div className="col-span-3 flex items-center gap-2 pr-2">
                          <div className="flex-1 h-1.5 bg-neutral-800 rounded overflow-hidden">
                            <div
                              className={`h-full ${barColor}`}
                              style={{ width: `${barPct}%` }}
                            />
                          </div>
                          <span className="w-9 text-right font-mono tabular-nums text-neutral-500">
                            {sharePct.toFixed(0)}%
                          </span>
                        </div>
                        <span className="col-span-2 text-right font-mono tabular-nums text-neutral-100">
                          {row.ms.toFixed(2)}
                        </span>
                      </div>
                    );
                  })}
                </div>

                <p className="text-[11px] text-neutral-500 font-mono tabular-nums">
                  Config: {profile.activeBackend} · {profile.activeProfile} · Batch{' '}
                  {profile.batchSize} ({profile.gpuBatchesExecuted} batches,{' '}
                  {profile.gpuPhotosProcessed} GPU / {profile.cpuFallbackPhotosProcessed} CPU) ·{' '}
                  {profile.workerThreads} worker threads
                </p>
              </div>
            )}
          </section>

          {/* Section 3: CPU vs GPU Benchmark (10 / 100 / 300 mixed CR2 + JPEG) */}
          <section className="space-y-3 border-t border-neutral-800 pt-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="font-semibold text-neutral-200">
                  CPU-Only vs GPU Pipeline Benchmark (10 / 100 / 300 Mixed CR2 + JPEG)
                </h3>
                <p className="text-[11px] text-neutral-400 mt-0.5">
                  {selectedFolder
                    ? `Samples real photos from ${selectedFolder} with cold cache per pass.`
                    : 'Generates realistic mixed Canon CR2 + JPEG sets with cold cache per pass.'}
                </p>
              </div>
              <button
                type="button"
                disabled={isRunningBenchmark}
                onClick={onRunBenchmark}
                className="px-4 py-2 rounded bg-blue-600 hover:bg-blue-700 disabled:bg-neutral-800 disabled:text-neutral-500 text-white text-xs font-medium flex items-center gap-2 whitespace-nowrap shrink-0"
              >
                {isRunningBenchmark ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <Play size={14} />
                )}
                {isRunningBenchmark ? 'Running 10 / 100 / 300 Benchmark...' : 'Run Benchmark Suite'}
              </button>
            </div>

            {benchmark && (
              <div className="space-y-2.5">
                <div className="text-[11px] text-neutral-400 flex flex-wrap items-center gap-2">
                  <span>{benchmark.sourceLabel}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono text-neutral-300">{benchmark.hardwareSummary}</span>
                </div>

                <div className="rounded-lg border border-neutral-800 overflow-hidden bg-neutral-900/40">
                  <div className="grid grid-cols-12 px-3 py-2 bg-neutral-900 border-b border-neutral-800 text-[11px] font-medium text-neutral-400">
                    <span className="col-span-2">Batch Size</span>
                    <span className="col-span-2">Format Mix</span>
                    <span className="col-span-3 text-right">CPU-Only Time / Rate</span>
                    <span className="col-span-3 text-right">GPU Active Time / Rate</span>
                    <span className="col-span-2 text-right">Speedup</span>
                  </div>
                  {benchmark.results.map((r) => (
                    <div
                      key={r.photoCount}
                      className="grid grid-cols-12 items-center px-3 py-2 border-b last:border-b-0 border-neutral-800/70 text-[11px] font-mono tabular-nums"
                    >
                      <span className="col-span-2 text-neutral-100 font-semibold">
                        {r.photoCount} photos
                      </span>
                      <span className="col-span-2 text-neutral-400">
                        {r.cr2Count} CR2 · {r.jpegCount} JPG
                      </span>
                      <span className="col-span-3 text-right text-neutral-300">
                        {r.cpuWallMs.toFixed(0)} ms ({r.cpuPhotosPerSec.toFixed(1)}/s)
                      </span>
                      <span className="col-span-3 text-right text-emerald-300">
                        {r.gpuWallMs.toFixed(0)} ms ({r.gpuPhotosPerSec.toFixed(1)}/s) · b{r.gpuBatchSize}
                      </span>
                      <span className="col-span-2 text-right font-semibold text-blue-300">
                        {r.speedupFactor.toFixed(2)}×
                      </span>
                    </div>
                  ))}
                </div>
                <p className="text-[11px] text-neutral-500">{benchmark.notes}</p>
              </div>
            )}
          </section>
        </div>

        <div className="px-5 py-3 border-t border-neutral-800 bg-neutral-900 flex items-center justify-between">
          <span className="text-[11px] text-neutral-500">
            Persistent D3D12 compute session caches compiled shaders &amp; pooled buffers across scans.
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded bg-neutral-800 hover:bg-neutral-700 text-neutral-200 text-xs whitespace-nowrap shrink-0"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
