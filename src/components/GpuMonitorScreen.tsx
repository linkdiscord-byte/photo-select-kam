import { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Gauge,
  Loader2,
  Play,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import type {
  BenchmarkSuiteReport,
  GpuCompatibilityReport,
  HardwareMetricsSnapshot,
  PipelineProfileReport,
} from '../types/gpu';

interface GpuMonitorScreenProps {
  report: GpuCompatibilityReport | null;
  telemetry: HardwareMetricsSnapshot | null;
  profile: PipelineProfileReport | null;
  benchmark: BenchmarkSuiteReport | null;
  workerCount: number;
  selectedFolder: string | null;
  isTestingGpu: boolean;
  isRunningBenchmark: boolean;
  gpuError: string | null;
  perfError: string | null;
  onRunGpuTest: (preference?: string) => void;
  onRefreshTelemetry: () => void;
  onWorkerCountChange: (count: number) => void;
  onRunBenchmark: () => void;
}

interface StageRow {
  label: string;
  domain: 'Decode' | 'CPU' | 'GPU' | 'IPC';
  ms: number;
}

function formatHexId(id: number): string {
  return `0x${id.toString(16).toUpperCase().padStart(4, '0')}`;
}

export default function GpuMonitorScreen({
  report,
  telemetry,
  profile,
  benchmark,
  workerCount,
  selectedFolder,
  isTestingGpu,
  isRunningBenchmark,
  gpuError,
  perfError,
  onRunGpuTest,
  onRefreshTelemetry,
  onWorkerCountChange,
  onRunBenchmark,
}: GpuMonitorScreenProps) {
  const [preference, setPreference] = useState<string>(report?.preference || 'auto');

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

  const statusTone = !report
    ? 'bg-ps-bg-soft border-ps-border text-ps-text'
    : report.status === 'GPU ACCELERATION ACTIVE'
      ? 'bg-ps-success-bg border-ps-success-border text-ps-success-text'
      : report.status === 'GPU PARTIALLY SUPPORTED' || report.status === 'GPU DETECTED'
        ? 'bg-ps-warn-bg border-ps-warn-border text-ps-warn-text'
        : report.status === 'GPU NOT SUPPORTED'
          ? 'bg-ps-error-bg border-ps-error-border text-ps-error-text'
          : 'bg-ps-bg border-ps-border-strong text-ps-navy';

  return (
    <div className="max-w-[1260px] mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-ps-navy flex items-center gap-2">
            <Gauge size={20} className="text-ps-blue" />
            <span>GPU Monitor &amp; Pipeline Profiler</span>
          </h1>
          <p className="text-sm text-ps-muted">
            Real-time Windows DirectML / CUDA / CPU hardware telemetry, 7-stage compatibility verification, and 13-stage timing analysis.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onRefreshTelemetry}
            className="px-3.5 py-2 rounded-xl bg-ps-card hover:bg-ps-bg-soft border border-ps-border text-xs font-semibold text-ps-text flex items-center gap-1.5"
          >
            <RefreshCw size={13} />
            <span>Refresh Counters</span>
          </button>

          <button
            type="button"
            disabled={isTestingGpu}
            onClick={() => onRunGpuTest(preference)}
            className="px-4 py-2 rounded-xl bg-ps-blue hover:bg-ps-blue-hover disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 shadow-xs"
          >
            {isTestingGpu ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}
            <span>{isTestingGpu ? 'Testing GPU...' : 'Run GPU Verification'}</span>
          </button>
        </div>
      </div>

      {(gpuError || perfError) && (
        <div className="p-3.5 rounded-xl bg-ps-error-bg border border-ps-error-border text-xs text-ps-error-text flex items-start gap-2">
          <AlertTriangle size={15} className="text-ps-error shrink-0 mt-0.5" />
          <span>{gpuError ?? perfError}</span>
        </div>
      )}

      {/* GPU Status Banner */}
      {report && (
        <section className={`p-4 rounded-2xl border space-y-1.5 ${statusTone}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-bold text-sm">
              {report.status === 'GPU ACCELERATION ACTIVE' ? (
                <CheckCircle2 size={17} className="text-ps-success" />
              ) : report.status === 'GPU NOT SUPPORTED' ? (
                <XCircle size={17} className="text-ps-error" />
              ) : (
                <Activity size={17} />
              )}
              <span>{report.status}</span>
            </div>
            <span className="font-mono text-xs font-semibold px-2.5 py-0.5 rounded-lg bg-ps-card/80 border border-ps-border text-ps-navy">
              Active Backend: {report.activeBackendName}
            </span>
          </div>
          <p className="text-xs">{report.statusSummary}</p>
          <p className="text-[11px] opacity-80">{report.vramManagementNote}</p>
        </section>
      )}

      {/* Live Hardware Telemetry Cards */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="ps-card p-4 space-y-2">
          <div className="flex items-center justify-between text-xs text-ps-muted">
            <span>CPU Utilization</span>
            <span className="font-mono font-bold text-ps-navy text-sm">
              {telemetry ? `${telemetry.cpuUtilizationPercent.toFixed(1)}%` : '—'}
            </span>
          </div>
          <div className="w-full h-2 bg-ps-bg rounded-full overflow-hidden">
            <div
              className="h-full bg-ps-blue transition-all"
              style={{ width: `${Math.min(100, telemetry?.cpuUtilizationPercent ?? 0)}%` }}
            />
          </div>
          <p className="text-[11px] text-ps-muted">OS GetSystemTimes</p>
        </div>

        <div className="ps-card p-4 space-y-2">
          <div className="flex items-center justify-between text-xs text-ps-muted">
            <span>GPU Utilization</span>
            <span className="font-mono font-bold text-ps-success text-sm">
              {telemetry?.gpuUtilizationAvailable && telemetry.gpuUtilizationPercent !== null
                ? `${telemetry.gpuUtilizationPercent.toFixed(1)}%`
                : 'N/A'}
            </span>
          </div>
          <div className="w-full h-2 bg-ps-bg rounded-full overflow-hidden">
            <div
              className="h-full bg-ps-success transition-all"
              style={{
                width: `${
                  telemetry?.gpuUtilizationAvailable && telemetry.gpuUtilizationPercent !== null
                    ? Math.min(100, telemetry.gpuUtilizationPercent)
                    : 0
                }%`,
              }}
            />
          </div>
          <p className="text-[11px] text-ps-muted truncate" title={telemetry?.gpuUtilizationSource}>
            {telemetry?.gpuUtilizationSource ?? 'Sampling...'}
          </p>
        </div>

        <div className="ps-card p-4 space-y-2">
          <div className="flex items-center justify-between text-xs text-ps-muted">
            <span>Dedicated GPU Memory</span>
            <span className="font-mono font-bold text-ps-navy text-sm">
              {telemetry?.gpuMemoryUsedMb !== null && telemetry?.gpuMemoryUsedMb !== undefined
                ? `${telemetry.gpuMemoryUsedMb} MB`
                : '—'}
            </span>
          </div>
          <div className="w-full h-2 bg-ps-bg rounded-full overflow-hidden">
            <div
              className="h-full bg-ps-warning transition-all"
              style={{ width: `${vramUsagePct ?? 0}%` }}
            />
          </div>
          <p className="text-[11px] font-mono text-ps-muted">
            Budget {telemetry?.gpuMemoryBudgetMb ?? '—'} / {telemetry?.gpuMemoryTotalMb ?? '—'} MB
          </p>
        </div>

        <div className="ps-card p-4 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-ps-muted">
            <span>Decode Workers</span>
            <select
              value={workerCount}
              onChange={(e) => onWorkerCountChange(Number(e.target.value))}
              className="bg-ps-bg-soft border border-ps-border rounded-lg px-2 py-1 text-ps-navy text-xs font-mono"
            >
              <option value={0}>Auto (2–4)</option>
              <option value={1}>1</option>
              <option value={2}>2</option>
              <option value={4}>4</option>
              <option value={6}>6</option>
              <option value={8}>8</option>
            </select>
          </div>
          <p className="text-sm font-bold text-ps-navy truncate">
            {telemetry?.activeBackend ?? report?.activeBackendName ?? 'Detecting'}
          </p>
          <p className="text-[11px] font-mono text-ps-muted">
            {telemetry?.activeProfileTier ?? report?.activeProfile.tier ?? '—'} · Batch{' '}
            {telemetry?.currentBatchSize ?? report?.activeProfile.batchSize ?? 1}
          </p>
        </div>
      </section>

      {/* Adapter Details + DirectML/Backend Evaluation */}
      {report && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Adapter Card */}
          <section className="lg:col-span-5 ps-card p-5 space-y-4 text-xs">
            <h2 className="text-sm font-bold text-ps-navy pb-2 border-b border-ps-border">
              GPU Adapter &amp; Runtime Details
            </h2>

            {report.chosenAdapter ? (
              <div className="space-y-2.5">
                <p className="text-base font-bold text-ps-navy">{report.chosenAdapter.name}</p>
                <div className="grid grid-cols-2 gap-2 font-mono text-[11px]">
                  <div className="p-2.5 rounded-xl bg-ps-bg-soft border border-ps-border">
                    <span className="text-ps-muted block">Vendor / Device ID</span>
                    <span className="font-semibold text-ps-navy">
                      {formatHexId(report.chosenAdapter.vendorId)} /{' '}
                      {formatHexId(report.chosenAdapter.deviceId)}
                    </span>
                  </div>
                  <div className="p-2.5 rounded-xl bg-ps-bg-soft border border-ps-border">
                    <span className="text-ps-muted block">Arch / Compute</span>
                    <span className="font-semibold text-ps-navy">
                      {report.chosenAdapter.nvidiaArchitecture} ·{' '}
                      {report.chosenAdapter.computeCapabilityStr}
                    </span>
                  </div>
                  <div className="p-2.5 rounded-xl bg-ps-bg-soft border border-ps-border">
                    <span className="text-ps-muted block">Dedicated / Shared</span>
                    <span className="font-semibold text-ps-navy">
                      {report.chosenAdapter.dedicatedVramMb} / {report.chosenAdapter.sharedMemoryMb}{' '}
                      MB
                    </span>
                  </div>
                  <div className="p-2.5 rounded-xl bg-ps-bg-soft border border-ps-border">
                    <span className="text-ps-muted block">DirectML / D3D12</span>
                    <span className="font-semibold text-ps-blue">
                      {report.runtime.directmlDeviceCreatable
                        ? 'Initialized'
                        : report.runtime.directmlDllAvailable
                          ? 'DLL Present'
                          : 'Unavailable'}
                    </span>
                  </div>
                </div>
                <p className="text-[11px] font-mono text-ps-muted">
                  Driver: {report.chosenAdapter.driverVersion} · D3D12{' '}
                  {report.chosenAdapter.d3d12MaxFeatureLevel ?? 'None'}
                  {report.chosenAdapter.cudaDriverVersion
                    ? ` · CUDA ${report.chosenAdapter.cudaDriverVersion}`
                    : ''}
                </p>
              </div>
            ) : (
              <p className="text-ps-muted">No hardware GPU adapter detected; CPU fallback active.</p>
            )}

            <div className="pt-2 border-t border-ps-border space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-ps-navy">Backend Mode</span>
                <select
                  value={preference}
                  onChange={(e) => {
                    const next = e.target.value;
                    setPreference(next);
                    onRunGpuTest(next);
                  }}
                  disabled={isTestingGpu}
                  className="bg-ps-bg-soft border border-ps-border rounded-lg px-2.5 py-1 text-ps-navy text-xs"
                >
                  <option value="auto">Auto (Best Compatible)</option>
                  <option value="directml">Prefer DirectML</option>
                  <option value="cuda">Prefer CUDA</option>
                  <option value="cpu">Force CPU Fallback</option>
                </select>
              </div>

              <div className="space-y-1.5">
                {report.candidates.map((c) => (
                  <div
                    key={c.backend}
                    className={`p-2.5 rounded-xl border ${
                      c.selected
                        ? 'bg-ps-bg border-ps-blue'
                        : 'bg-ps-bg-soft border-ps-border'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-ps-navy">{c.backendName}</span>
                      <span
                        className={`text-[10px] font-mono font-semibold ${
                          c.selected
                            ? 'text-ps-blue'
                            : c.eligible
                              ? 'text-ps-success'
                              : 'text-ps-muted'
                        }`}
                      >
                        {c.selected ? 'ACTIVE' : c.eligible ? 'ELIGIBLE' : 'UNAVAILABLE'}
                      </span>
                    </div>
                    <p className="text-[11px] text-ps-muted mt-0.5">{c.reason}</p>
                  </div>
                ))}
              </div>
            </div>
          </section>

          {/* 7-Stage Hardware Compatibility Test */}
          <section className="lg:col-span-7 ps-card p-5 space-y-3 text-xs">
            <div className="flex items-center justify-between pb-2 border-b border-ps-border">
              <h2 className="text-sm font-bold text-ps-navy flex items-center gap-2">
                <ShieldCheck size={16} className="text-ps-blue" />
                <span>7-Stage Hardware Compatibility Verification</span>
              </h2>
              {report.lastTestLatencyMs !== null && (
                <span className="font-mono text-[11px] text-ps-muted">
                  Last latency: {report.lastTestLatencyMs.toFixed(2)} ms
                </span>
              )}
            </div>

            {report.testSteps.length === 0 ? (
              <p className="text-ps-muted p-4 rounded-xl bg-ps-bg-soft border border-ps-border">
                Click &ldquo;Run GPU Verification&rdquo; above to test DirectML/CUDA session
                creation, tensor execution, and numerical accuracy.
              </p>
            ) : (
              <div className="divide-y divide-ps-border rounded-xl border border-ps-border overflow-hidden">
                {report.testSteps.map((step) => (
                  <div
                    key={step.stepNumber}
                    className="px-3.5 py-2.5 bg-ps-card flex items-start justify-between gap-3"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-ps-muted">#{step.stepNumber}</span>
                        <span className="font-semibold text-ps-navy">{step.name}</span>
                      </div>
                      <p className="text-[11px] text-ps-muted mt-0.5">{step.detail}</p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0 font-mono">
                      <span className="text-[11px] text-ps-muted">
                        {step.durationMs.toFixed(1)} ms
                      </span>
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-md ${
                          step.status === 'PASS'
                            ? 'bg-ps-success-bg text-ps-success'
                            : step.status === 'WARN'
                              ? 'bg-ps-warn-bg text-ps-warn-text'
                              : step.status === 'SKIPPED'
                                ? 'bg-ps-bg-soft text-ps-muted'
                                : 'bg-ps-error-bg text-ps-error'
                        }`}
                      >
                        {step.status}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* 13-Stage Pipeline Profile */}
      <section className="ps-card p-5 space-y-4 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-ps-border">
          <h2 className="text-sm font-bold text-ps-navy flex items-center gap-2">
            <Cpu size={16} className="text-ps-blue" />
            <span>13-Stage Pipeline Timing Breakdown</span>
          </h2>
          {profile && (
            <span className="font-mono text-[11px] text-ps-muted">
              {profile.totalPhotos} photos · {profile.photosPerSec.toFixed(1)}/s ·{' '}
              {profile.avgMsPerPhoto.toFixed(1)} ms avg · Bottleneck: {profile.bottleneckStage} (
              {profile.bottleneckSharePercent.toFixed(0)}%)
            </span>
          )}
        </div>

        {!profile ? (
          <p className="text-ps-muted p-4 rounded-xl bg-ps-bg-soft border border-ps-border">
            Scan a folder or run the benchmark suite below to inspect CR2 decoding, preprocessing,
            thumbnail encoding, and GPU inference durations.
          </p>
        ) : (
          <div className="rounded-xl border border-ps-border overflow-hidden">
            <div className="grid grid-cols-12 px-4 py-2 bg-ps-bg-soft border-b border-ps-border font-semibold text-ps-muted">
              <span className="col-span-5">Stage</span>
              <span className="col-span-2">Subsystem</span>
              <span className="col-span-3">Share</span>
              <span className="col-span-2 text-right">Duration</span>
            </div>
            {stageRows.map((row) => {
              const barPct = Math.round((row.ms / maxStageMs) * 100);
              const sharePct = totalStageSum > 0 ? (row.ms / totalStageSum) * 100 : 0;
              const barColor =
                row.domain === 'GPU'
                  ? 'bg-ps-success'
                  : row.domain === 'Decode'
                    ? 'bg-ps-warning'
                    : row.domain === 'IPC'
                      ? 'bg-ps-muted'
                      : 'bg-ps-blue';
              return (
                <div
                  key={row.label}
                  className="grid grid-cols-12 items-center px-4 py-2 border-b last:border-b-0 border-ps-border bg-ps-card"
                >
                  <span className="col-span-5 text-ps-navy font-medium truncate">{row.label}</span>
                  <span className="col-span-2 font-mono text-ps-muted">{row.domain}</span>
                  <div className="col-span-3 flex items-center gap-2 pr-3">
                    <div className="flex-1 h-2 bg-ps-bg rounded-full overflow-hidden">
                      <div className={`h-full ${barColor}`} style={{ width: `${barPct}%` }} />
                    </div>
                    <span className="w-9 text-right font-mono text-ps-muted">
                      {sharePct.toFixed(0)}%
                    </span>
                  </div>
                  <span className="col-span-2 text-right font-mono font-semibold text-ps-navy">
                    {row.ms.toFixed(2)} ms
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* CPU vs GPU Benchmark Suite */}
      <section className="ps-card p-5 space-y-4 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-ps-navy">
              CPU-Only vs GPU Pipeline Benchmark (10 / 100 / 300 Mixed CR2 + JPEG)
            </h2>
            <p className="text-[11px] text-ps-muted">
              {selectedFolder
                ? `Samples real photos from ${selectedFolder} with cold cache per pass.`
                : 'Uses deterministic mixed Canon CR2 + JPEG suite with cold cache per pass.'}
            </p>
          </div>

          <button
            type="button"
            disabled={isRunningBenchmark}
            onClick={onRunBenchmark}
            className="px-4 py-2 rounded-xl bg-ps-blue hover:bg-ps-blue-hover disabled:bg-ps-blue/40 text-white text-xs font-semibold flex items-center gap-2"
          >
            {isRunningBenchmark ? (
              <Loader2 size={14} className="animate-spin" />
            ) : (
              <Play size={14} />
            )}
            <span>{isRunningBenchmark ? 'Running Benchmark...' : 'Run Benchmark Suite'}</span>
          </button>
        </div>

        {benchmark && (
          <div className="rounded-xl border border-ps-border overflow-hidden">
            <div className="grid grid-cols-12 px-4 py-2 bg-ps-bg-soft border-b border-ps-border font-semibold text-ps-muted">
              <span className="col-span-2">Batch</span>
              <span className="col-span-2">Mix</span>
              <span className="col-span-3 text-right">CPU-Only</span>
              <span className="col-span-3 text-right">GPU Active</span>
              <span className="col-span-2 text-right">Speedup</span>
            </div>
            {benchmark.results.map((r) => (
              <div
                key={r.photoCount}
                className="grid grid-cols-12 items-center px-4 py-2.5 border-b last:border-b-0 border-ps-border bg-ps-card font-mono"
              >
                <span className="col-span-2 font-bold text-ps-navy">{r.photoCount} photos</span>
                <span className="col-span-2 text-ps-muted">
                  {r.cr2Count} CR2 · {r.jpegCount} JPG
                </span>
                <span className="col-span-3 text-right text-ps-text">
                  {r.cpuWallMs.toFixed(0)} ms ({r.cpuPhotosPerSec.toFixed(1)}/s)
                </span>
                <span className="col-span-3 text-right text-ps-success font-semibold">
                  {r.gpuWallMs.toFixed(0)} ms ({r.gpuPhotosPerSec.toFixed(1)}/s)
                </span>
                <span className="col-span-2 text-right font-bold text-ps-blue">
                  {r.speedupFactor.toFixed(2)}×
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
