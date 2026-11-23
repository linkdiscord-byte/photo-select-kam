import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cpu,
  Gauge,
  Info,
  Loader2,
  Play,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Zap,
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

type SimpleProcessingChoice = 'auto' | 'gpu' | 'cpu';

interface StageRow {
  label: string;
  domain: 'Decode' | 'CPU' | 'GPU' | 'IPC';
  ms: number;
}

function formatHexId(id: number): string {
  return `0x${id.toString(16).toUpperCase().padStart(4, '0')}`;
}

function formatDuration(ms: number): string {
  if (ms >= 1000) {
    return `${(ms / 1000).toFixed(2)} detik`;
  }
  return `${ms.toFixed(0)} ms`;
}

function translateBottleneckStage(stage: string): string {
  const normalized = stage.toLowerCase();
  if (normalized.includes('cr2')) return 'Membaca Foto RAW (CR2)';
  if (normalized.includes('jpeg') || normalized.includes('standard')) return 'Membaca Foto JPEG';
  if (normalized.includes('preprocess') || normalized.includes('resize')) return 'Persiapan Foto';
  if (normalized.includes('tensor')) return 'Menyiapkan Data Analisis';
  if (normalized.includes('cpu-to-gpu') || normalized.includes('upload')) return 'Mengirim Data ke GPU';
  if (normalized.includes('gpu inference') || normalized.includes('kernel')) return 'Analisis Kartu Grafis';
  if (normalized.includes('gpu-to-cpu') || normalized.includes('readback')) return 'Menerima Hasil dari GPU';
  if (normalized.includes('blur')) return 'Deteksi Ketajaman Foto';
  if (normalized.includes('quality')) return 'Penilaian Kualitas Foto';
  if (normalized.includes('thumbnail')) return 'Membuat Pratinjau Thumbnail';
  if (normalized.includes('similarity') || normalized.includes('dhash')) return 'Deteksi Foto Serupa';
  if (normalized.includes('aggregation')) return 'Menyusun Hasil Analisis';
  if (normalized.includes('ui') || normalized.includes('ipc')) return 'Memperbarui Tampilan';
  return stage;
}

function deriveSimpleChoice(pref?: string): SimpleProcessingChoice {
  if (pref === 'cpu') return 'cpu';
  if (pref === 'directml' || pref === 'cuda') return 'gpu';
  return 'auto';
}

function resolveSafeBackendPreference(
  choice: SimpleProcessingChoice,
  report: GpuCompatibilityReport | null,
): string {
  if (choice === 'cpu') return 'cpu';
  if (choice === 'auto') return 'auto';

  // When the user chooses "Gunakan GPU", pick only an eligible GPU backend.
  // Never force CUDA on GPUs that do not support CUDA (e.g., legacy Kepler/DirectML-only cards).
  const candidates = report?.candidates ?? [];
  const tensorrtEligible = candidates.some((c) => c.backend === 'TensorRT' && c.eligible);
  const cudaEligible = candidates.some((c) => c.backend === 'Cuda' && c.eligible);
  const directmlEligible = candidates.some((c) => c.backend === 'DirectML' && c.eligible);

  if (cudaEligible || tensorrtEligible) return 'cuda';
  if (directmlEligible) return 'directml';
  return 'auto';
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
  const [selectedChoice, setSelectedChoice] = useState<SimpleProcessingChoice>(() =>
    deriveSimpleChoice(report?.preference),
  );
  const [showStageDetails, setShowStageDetails] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);

  useEffect(() => {
    if (report?.preference) {
      setSelectedChoice(deriveSimpleChoice(report.preference));
    }
  }, [report?.preference]);

  const isGpuActuallyActive = Boolean(
    report &&
      report.status === 'GPU ACCELERATION ACTIVE' &&
      report.inferenceVerified &&
      report.activeBackend !== 'CpuFallback',
  );

  const hasDeviceProblem = Boolean(
    gpuError ||
      (report &&
        (report.status === 'GPU NOT SUPPORTED' ||
          report.testSteps.some((step) => step.status === 'FAIL'))),
  );

  const deviceStatus = useMemo(() => {
    if (hasDeviceProblem) {
      return {
        label: 'Mengalami masalah',
        badgeClass: 'bg-ps-error-bg border-ps-error-border text-ps-error-text',
        dotClass: 'bg-ps-error',
      };
    }
    if (!report) {
      return {
        label: 'Tidak terdeteksi',
        badgeClass: 'bg-ps-bg-soft border-ps-border text-ps-muted',
        dotClass: 'bg-ps-muted',
      };
    }
    if (!report.chosenAdapter) {
      return {
        label: 'Tidak terdeteksi',
        badgeClass: 'bg-ps-bg-soft border-ps-border text-ps-muted',
        dotClass: 'bg-ps-muted',
      };
    }
    if (isGpuActuallyActive) {
      return {
        label: 'Aktif',
        badgeClass: 'bg-ps-success-bg border-ps-success-border text-ps-success-text',
        dotClass: 'bg-ps-success',
      };
    }
    return {
      label: 'Tidak digunakan',
      badgeClass: 'bg-ps-warn-bg border-ps-warn-border text-ps-warn-text',
      dotClass: 'bg-ps-warning',
    };
  }, [hasDeviceProblem, isGpuActuallyActive, report]);

  const deviceCheckSummary = useMemo(() => {
    if (hasDeviceProblem) {
      return {
        message: 'Terjadi masalah pada perangkat.',
        tone: 'bg-ps-error-bg border-ps-error-border text-ps-error-text',
        icon: 'error' as const,
      };
    }
    if (!report) {
      return {
        message: 'GPU tidak tersedia, menggunakan CPU.',
        tone: 'bg-ps-bg-soft border-ps-border text-ps-text',
        icon: 'info' as const,
      };
    }
    if (isGpuActuallyActive) {
      return {
        message: 'Perangkat siap digunakan.',
        tone: 'bg-ps-success-bg border-ps-success-border text-ps-success-text',
        icon: 'ok' as const,
      };
    }
    return {
      message: 'GPU tidak tersedia, menggunakan CPU.',
      tone: 'bg-ps-warn-bg border-ps-warn-border text-ps-warn-text',
      icon: 'warn' as const,
    };
  }, [hasDeviceProblem, isGpuActuallyActive, report]);

  const gpuMemoryDisplay = useMemo(() => {
    const total = telemetry?.gpuMemoryTotalMb ?? report?.chosenAdapter?.dedicatedVramMb ?? null;
    const used = telemetry?.gpuMemoryUsedMb ?? null;
    if (total === null || total <= 0) return 'Tidak tersedia';
    if (used !== null) return `${used} / ${total} MB`;
    return `${total} MB`;
  }, [report?.chosenAdapter?.dedicatedVramMb, telemetry?.gpuMemoryTotalMb, telemetry?.gpuMemoryUsedMb]);

  const gpuUsagePercent =
    telemetry?.gpuUtilizationAvailable && telemetry.gpuUtilizationPercent !== null
      ? Math.min(100, Math.max(0, telemetry.gpuUtilizationPercent))
      : null;

  const cpuUsagePercent = telemetry
    ? Math.min(100, Math.max(0, telemetry.cpuUtilizationPercent))
    : null;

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

  const handleSelectMode = (choice: SimpleProcessingChoice) => {
    setSelectedChoice(choice);
    const backendPreference = resolveSafeBackendPreference(choice, report);
    onRunGpuTest(backendPreference);
  };

  return (
    <div className="max-w-[1160px] mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-ps-navy tracking-tight flex items-center gap-2.5">
            <Gauge size={22} className="text-ps-blue" />
            <span>Monitor Performa</span>
          </h1>
          <p className="text-sm text-ps-muted mt-1">
            Pantau penggunaan prosesor, kartu grafis, dan kecepatan analisis foto.
          </p>
        </div>

        <button
          type="button"
          onClick={onRefreshTelemetry}
          className="px-4 py-2 rounded-xl bg-ps-card hover:bg-ps-bg-soft border border-ps-border text-xs font-semibold text-ps-navy flex items-center gap-2 transition-colors"
        >
          <RefreshCw size={14} />
          <span>Perbarui Data</span>
        </button>
      </div>

      {(gpuError || perfError) && (
        <div className="p-3.5 rounded-xl bg-ps-error-bg border border-ps-error-border text-xs text-ps-error-text flex items-start gap-2.5">
          <AlertTriangle size={16} className="text-ps-error shrink-0 mt-0.5" />
          <span>{gpuError ?? perfError}</span>
        </div>
      )}

      {/* 1. Status Perangkat */}
      <section className="ps-card p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-ps-border">
          <div>
            <h2 className="text-base font-bold text-ps-navy">Status Perangkat</h2>
            <p className="text-xs text-ps-muted mt-0.5">
              Ringkasan kondisi perangkat keras yang sedang terbaca di komputer Anda.
            </p>
          </div>
          <span
            className={`inline-flex items-center gap-2 px-3 py-1 rounded-lg border text-xs font-semibold ${deviceStatus.badgeClass}`}
          >
            <span className={`w-2 h-2 rounded-full ${deviceStatus.dotClass}`} />
            <span>{deviceStatus.label}</span>
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="ps-card-soft p-4 space-y-1">
            <span className="text-xs text-ps-muted block">Kartu Grafis</span>
            <span
              className="text-sm font-bold text-ps-navy block truncate"
              title={report?.chosenAdapter?.name ?? 'Tidak terdeteksi'}
            >
              {report?.chosenAdapter?.name ?? 'Tidak terdeteksi'}
            </span>
          </div>

          <div className="ps-card-soft p-4 space-y-1">
            <span className="text-xs text-ps-muted block">Status</span>
            <span className="text-sm font-bold text-ps-navy block">{deviceStatus.label}</span>
          </div>

          <div className="ps-card-soft p-4 space-y-1">
            <span className="text-xs text-ps-muted block">Mode Pemrosesan</span>
            <span className="text-sm font-bold text-ps-navy block">
              {isGpuActuallyActive ? 'GPU' : 'CPU'}
            </span>
          </div>

          <div className="ps-card-soft p-4 space-y-1">
            <span className="text-xs text-ps-muted block">Memori Grafis</span>
            <span className="text-sm font-bold text-ps-navy block">{gpuMemoryDisplay}</span>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
          <div className="ps-card-soft p-4 space-y-2.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-ps-navy">Penggunaan GPU</span>
              <span className="font-mono font-bold text-ps-navy">
                {gpuUsagePercent !== null ? `${gpuUsagePercent.toFixed(0)}%` : 'Tidak tersedia'}
              </span>
            </div>
            <div className="w-full h-2.5 bg-ps-bg rounded-full overflow-hidden">
              <div
                className="h-full bg-ps-success transition-all duration-300"
                style={{ width: `${gpuUsagePercent ?? 0}%` }}
              />
            </div>
          </div>

          <div className="ps-card-soft p-4 space-y-2.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-ps-navy">Penggunaan CPU</span>
              <span className="font-mono font-bold text-ps-navy">
                {cpuUsagePercent !== null ? `${cpuUsagePercent.toFixed(0)}%` : '—'}
              </span>
            </div>
            <div className="w-full h-2.5 bg-ps-bg rounded-full overflow-hidden">
              <div
                className="h-full bg-ps-blue transition-all duration-300"
                style={{ width: `${cpuUsagePercent ?? 0}%` }}
              />
            </div>
          </div>
        </div>
      </section>

      {/* 2. Cara Pemrosesan & 3. Pemeriksaan Perangkat */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Cara Pemrosesan */}
        <section className="lg:col-span-7 ps-card p-6 space-y-4">
          <div>
            <h2 className="text-base font-bold text-ps-navy">Cara Pemrosesan</h2>
            <p className="text-xs text-ps-muted mt-1">
              Mode otomatis akan memilih perangkat yang paling sesuai dengan komputer Anda.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {[
              {
                id: 'auto' as const,
                title: 'Otomatis',
                badge: 'Direkomendasikan',
                desc: 'Pilih terbaik secara otomatis',
                icon: Sparkles,
              },
              {
                id: 'gpu' as const,
                title: 'Gunakan GPU',
                badge: null,
                desc: 'Utamakan kartu grafis',
                icon: Zap,
              },
              {
                id: 'cpu' as const,
                title: 'Gunakan CPU',
                badge: null,
                desc: 'Proses hanya lewat prosesor',
                icon: Cpu,
              },
            ].map((item) => {
              const active = selectedChoice === item.id;
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  disabled={isTestingGpu}
                  onClick={() => handleSelectMode(item.id)}
                  className={`p-3.5 rounded-xl border text-left transition-all disabled:opacity-60 ${
                    active
                      ? 'bg-ps-bg border-ps-blue ring-1 ring-ps-blue/30'
                      : 'bg-ps-bg-soft border-ps-border hover:border-ps-border-strong'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <Icon
                      size={16}
                      className={active ? 'text-ps-blue' : 'text-ps-muted'}
                    />
                    {item.badge && (
                      <span className="text-[10px] font-semibold px-2 py-0.5 rounded-md bg-ps-blue/10 text-ps-blue">
                        {item.badge}
                      </span>
                    )}
                  </div>
                  <p className="text-sm font-bold text-ps-navy">{item.title}</p>
                  <p className="text-[11px] text-ps-muted mt-0.5">{item.desc}</p>
                </button>
              );
            })}
          </div>

          {report?.chosenAdapter && (
            <div className="text-xs text-ps-muted pt-1">
              Kartu grafis terdeteksi:{' '}
              <span className="font-semibold text-ps-navy">{report.chosenAdapter.name}</span>
            </div>
          )}
        </section>

        {/* Pemeriksaan Perangkat */}
        <section className="lg:col-span-5 ps-card p-6 flex flex-col justify-between gap-4">
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <ShieldCheck size={18} className="text-ps-blue" />
              <h2 className="text-base font-bold text-ps-navy">Pemeriksaan Perangkat</h2>
            </div>

            <div className={`p-4 rounded-xl border text-sm font-medium flex items-center gap-3 ${deviceCheckSummary.tone}`}>
              {deviceCheckSummary.icon === 'ok' ? (
                <CheckCircle2 size={18} className="text-ps-success shrink-0" />
              ) : deviceCheckSummary.icon === 'error' ? (
                <AlertTriangle size={18} className="text-ps-error shrink-0" />
              ) : deviceCheckSummary.icon === 'warn' ? (
                <Activity size={18} className="text-ps-warning shrink-0" />
              ) : (
                <Info size={18} className="text-ps-muted shrink-0" />
              )}
              <span>{deviceCheckSummary.message}</span>
            </div>
          </div>

          <button
            type="button"
            disabled={isTestingGpu}
            onClick={() =>
              onRunGpuTest(resolveSafeBackendPreference(selectedChoice, report))
            }
            className="w-full py-2.5 px-4 rounded-xl bg-ps-blue hover:bg-ps-blue-hover disabled:opacity-50 text-white text-xs font-semibold flex items-center justify-center gap-2 transition-colors"
          >
            {isTestingGpu ? (
              <Loader2 size={15} className="animate-spin" />
            ) : (
              <Play size={15} />
            )}
            <span>{isTestingGpu ? 'Memeriksa Perangkat...' : 'Periksa Perangkat'}</span>
          </button>
        </section>
      </div>

      {/* 4. Kecepatan Analisis Foto */}
      <section className="ps-card p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-ps-navy">Kecepatan Analisis Foto</h2>
            <p className="text-xs text-ps-muted mt-0.5">
              Ringkasan kecepatan dari proses analisis foto terakhir.
            </p>
          </div>

          {profile && (
            <button
              type="button"
              onClick={() => setShowStageDetails((prev) => !prev)}
              className="px-3.5 py-2 rounded-xl bg-ps-bg-soft hover:bg-ps-bg border border-ps-border text-xs font-semibold text-ps-navy flex items-center gap-1.5 transition-colors"
            >
              {showStageDetails ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              <span>Lihat Detail Pemrosesan</span>
            </button>
          )}
        </div>

        {!profile ? (
          <div className="p-4 rounded-xl bg-ps-bg-soft border border-ps-border text-xs text-ps-muted">
            Belum ada data analisis. Impor folder foto atau jalankan uji kecepatan di bawah untuk melihat hasilnya.
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="ps-card-soft p-4 space-y-1">
                <span className="text-xs text-ps-muted block">Jumlah Foto</span>
                <span className="text-lg font-bold text-ps-navy block">
                  {profile.totalPhotos} foto
                </span>
              </div>

              <div className="ps-card-soft p-4 space-y-1">
                <span className="text-xs text-ps-muted block">Kecepatan Rata-rata</span>
                <span className="text-lg font-bold text-ps-blue block">
                  {profile.photosPerSec.toFixed(1)} foto/detik
                </span>
              </div>

              <div className="ps-card-soft p-4 space-y-1">
                <span className="text-xs text-ps-muted block">Total Waktu</span>
                <span className="text-lg font-bold text-ps-navy block">
                  {formatDuration(profile.totalWallMs)}
                </span>
              </div>

              <div className="ps-card-soft p-4 space-y-1">
                <span className="text-xs text-ps-muted block">Proses Terlama</span>
                <span
                  className="text-sm font-bold text-ps-navy block truncate"
                  title={translateBottleneckStage(profile.bottleneckStage)}
                >
                  {translateBottleneckStage(profile.bottleneckStage)}
                </span>
              </div>
            </div>

            {showStageDetails && (
              <div className="pt-2 space-y-2 text-xs">
                <div className="rounded-xl border border-ps-border overflow-hidden">
                  <div className="grid grid-cols-12 px-4 py-2.5 bg-ps-bg-soft border-b border-ps-border font-semibold text-ps-muted">
                    <span className="col-span-5">Tahap Pemrosesan</span>
                    <span className="col-span-2">Bagian</span>
                    <span className="col-span-3">Porsi</span>
                    <span className="col-span-2 text-right">Durasi</span>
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
                        <span className="col-span-5 text-ps-navy font-medium truncate">
                          {row.label}
                        </span>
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
              </div>
            )}
          </>
        )}
      </section>

      {/* 5. Perbandingan Kecepatan */}
      <section className="ps-card p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-ps-navy">Perbandingan Kecepatan</h2>
            <p className="text-xs text-ps-muted mt-0.5">
              Pengujian membandingkan waktu proses CPU dan GPU. Proses ini dapat memakan waktu beberapa saat.
            </p>
            {selectedFolder && (
              <p className="text-[11px] text-ps-muted mt-0.5 truncate">
                Menggunakan sampel foto dari folder aktif saat ini.
              </p>
            )}
          </div>

          <button
            type="button"
            disabled={isRunningBenchmark}
            onClick={onRunBenchmark}
            className="px-4 py-2 rounded-xl bg-ps-blue hover:bg-ps-blue-hover disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-2 transition-colors"
          >
            {isRunningBenchmark ? (
              <Loader2 size={14} className="animate-spin" />
            ) : (
              <Play size={14} />
            )}
            <span>{isRunningBenchmark ? 'Menguji Kecepatan...' : 'Uji Kecepatan'}</span>
          </button>
        </div>

        {!benchmark ? (
          <div className="p-4 rounded-xl bg-ps-bg-soft border border-ps-border text-xs text-ps-muted">
            Tekan &ldquo;Uji Kecepatan&rdquo; untuk membandingkan waktu pemrosesan CPU dan GPU untuk 10, 100, dan 300 foto.
          </div>
        ) : (
          <div className="rounded-xl border border-ps-border overflow-hidden text-xs">
            <div className="grid grid-cols-12 px-4 py-2.5 bg-ps-bg-soft border-b border-ps-border font-semibold text-ps-muted">
              <span className="col-span-3">Jumlah Foto</span>
              <span className="col-span-3 text-right">CPU</span>
              <span className="col-span-3 text-right">GPU</span>
              <span className="col-span-3 text-right">Hasil</span>
            </div>
            {benchmark.results.map((r) => {
              const gpuIsFaster = r.gpuWallMs < r.cpuWallMs;
              const gpuIsSlower = r.gpuWallMs > r.cpuWallMs;
              return (
                <div
                  key={r.photoCount}
                  className="grid grid-cols-12 items-center px-4 py-3 border-b last:border-b-0 border-ps-border bg-ps-card"
                >
                  <span className="col-span-3 font-bold text-ps-navy">
                    {r.photoCount} foto
                  </span>
                  <span className="col-span-3 text-right font-mono text-ps-text">
                    {formatDuration(r.cpuWallMs)}
                  </span>
                  <span className="col-span-3 text-right font-mono text-ps-text">
                    {formatDuration(r.gpuWallMs)}
                  </span>
                  <span className="col-span-3 text-right">
                    {gpuIsFaster ? (
                      <span className="font-semibold text-ps-success">
                        GPU lebih cepat {r.speedupFactor.toFixed(2)}×
                      </span>
                    ) : gpuIsSlower ? (
                      <span className="font-semibold text-ps-warn-text">
                        Lebih lambat ({r.speedupFactor.toFixed(2)}×)
                      </span>
                    ) : (
                      <span className="font-semibold text-ps-muted">Setara</span>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 6. Informasi Lanjutan (Collapsed by Default) */}
      <section className="ps-card overflow-hidden">
        <button
          type="button"
          onClick={() => setShowAdvanced((prev) => !prev)}
          className="w-full px-6 py-4 flex items-center justify-between text-left hover:bg-ps-bg-soft transition-colors"
        >
          <div>
            <h2 className="text-sm font-bold text-ps-navy">Informasi Lanjutan</h2>
            <p className="text-xs text-ps-muted mt-0.5">
              Detail teknis perangkat keras, driver, runtime, dan verifikasi sistem.
            </p>
          </div>
          {showAdvanced ? (
            <ChevronDown size={18} className="text-ps-muted shrink-0" />
          ) : (
            <ChevronRight size={18} className="text-ps-muted shrink-0" />
          )}
        </button>

        {showAdvanced && (
          <div className="px-6 pb-6 pt-2 border-t border-ps-border space-y-5 text-xs">
            {/* Hardware & Runtime Identity */}
            {report && (
              <div className="space-y-4">
                <div className="p-4 rounded-xl bg-ps-bg-soft border border-ps-border space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-ps-navy">{report.status}</span>
                    <span className="font-mono text-[11px] text-ps-muted">
                      Active Backend: {report.activeBackendName}
                    </span>
                  </div>
                  <p className="text-ps-text">{report.statusSummary}</p>
                  <p className="text-[11px] text-ps-muted">{report.vramManagementNote}</p>
                </div>

                {report.chosenAdapter && (
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3 font-mono text-[11px]">
                    <div className="p-3 rounded-xl bg-ps-bg-soft border border-ps-border">
                      <span className="text-ps-muted block">Vendor / Device ID</span>
                      <span className="font-semibold text-ps-navy">
                        {formatHexId(report.chosenAdapter.vendorId)} /{' '}
                        {formatHexId(report.chosenAdapter.deviceId)}
                      </span>
                    </div>
                    <div className="p-3 rounded-xl bg-ps-bg-soft border border-ps-border">
                      <span className="text-ps-muted block">Architecture / Compute</span>
                      <span className="font-semibold text-ps-navy">
                        {report.chosenAdapter.nvidiaArchitecture} ·{' '}
                        {report.chosenAdapter.computeCapabilityStr}
                      </span>
                    </div>
                    <div className="p-3 rounded-xl bg-ps-bg-soft border border-ps-border">
                      <span className="text-ps-muted block">Driver / D3D12 Feature</span>
                      <span className="font-semibold text-ps-navy">
                        {report.chosenAdapter.driverVersion} · D3D12{' '}
                        {report.chosenAdapter.d3d12MaxFeatureLevel ?? 'None'}
                      </span>
                    </div>
                    <div className="p-3 rounded-xl bg-ps-bg-soft border border-ps-border">
                      <span className="text-ps-muted block">Profile Tier / Batch / Opset</span>
                      <span className="font-semibold text-ps-navy">
                        {telemetry?.activeProfileTier ?? report.activeProfile.tier} · Batch{' '}
                        {telemetry?.currentBatchSize ?? report.activeProfile.batchSize} · Opset{' '}
                        {report.activeProfile.opsetVersion}
                      </span>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 font-mono text-[11px]">
                  <div className="p-3 rounded-xl bg-ps-bg-soft border border-ps-border">
                    <span className="text-ps-muted block">DirectML DLL / Init</span>
                    <span className="font-semibold text-ps-navy">
                      {report.runtime.directmlDeviceCreatable
                        ? 'Initialized'
                        : report.runtime.directmlDllAvailable
                          ? 'DLL Present'
                          : 'Unavailable'}
                    </span>
                  </div>
                  <div className="p-3 rounded-xl bg-ps-bg-soft border border-ps-border">
                    <span className="text-ps-muted block">CUDA / TensorRT</span>
                    <span className="font-semibold text-ps-navy">
                      CUDA {report.chosenAdapter?.cudaDriverVersion ?? 'N/A'} · TRT{' '}
                      {report.runtime.tensorrtRuntimeAvailable ? 'Available' : 'Unavailable'}
                    </span>
                  </div>
                  <div className="p-3 rounded-xl bg-ps-bg-soft border border-ps-border flex items-center justify-between gap-2">
                    <div>
                      <span className="text-ps-muted block">Decode Workers</span>
                      <span className="text-[10px] text-ps-muted">
                        {telemetry?.gpuUtilizationSource ?? 'OS GetSystemTimes'}
                      </span>
                    </div>
                    <select
                      value={workerCount}
                      onChange={(e) => onWorkerCountChange(Number(e.target.value))}
                      className="bg-ps-card border border-ps-border rounded-lg px-2 py-1 text-ps-navy text-xs font-mono"
                    >
                      <option value={0}>Auto (2–4)</option>
                      <option value={1}>1</option>
                      <option value={2}>2</option>
                      <option value={4}>4</option>
                      <option value={6}>6</option>
                      <option value={8}>8</option>
                    </select>
                  </div>
                </div>

                {/* Backend Candidates */}
                <div className="space-y-2">
                  <h3 className="font-bold text-ps-navy">Evaluasi Backend</h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                    {report.candidates.map((c) => (
                      <div
                        key={c.backend}
                        className={`p-3 rounded-xl border ${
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

                {/* 7-Stage Technical Verification Table */}
                {report.testSteps.length > 0 && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <h3 className="font-bold text-ps-navy">
                        Detail Verifikasi Perangkat (7 Tahap)
                      </h3>
                      {report.lastTestLatencyMs !== null && (
                        <span className="font-mono text-[11px] text-ps-muted">
                          Latency: {report.lastTestLatencyMs.toFixed(2)} ms
                        </span>
                      )}
                    </div>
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
                  </div>
                )}
              </div>
            )}

            {telemetry?.telemetryNote && (
              <p className="text-[11px] text-ps-muted font-mono">
                {telemetry.telemetryNote}
              </p>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
