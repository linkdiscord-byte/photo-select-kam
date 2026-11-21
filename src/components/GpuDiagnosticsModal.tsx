import { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  HardDrive,
  Loader2,
  Play,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';
import type { GpuCompatibilityReport } from '../types/gpu';

interface GpuDiagnosticsModalProps {
  report: GpuCompatibilityReport | null;
  isTesting: boolean;
  errorMessage: string | null;
  onClose: () => void;
  onRunTest: (preference?: string) => void;
}

export default function GpuDiagnosticsModal({
  report,
  isTesting,
  errorMessage,
  onClose,
  onRunTest,
}: GpuDiagnosticsModalProps) {
  const [preference, setPreference] = useState<string>(report?.preference || 'auto');

  const statusTone =
    !report
      ? 'border-neutral-800 bg-neutral-900 text-neutral-300'
      : report.status === 'GPU ACCELERATION ACTIVE'
        ? 'border-emerald-500/40 bg-emerald-950/30 text-emerald-200'
        : report.status === 'GPU PARTIALLY SUPPORTED' || report.status === 'GPU DETECTED'
          ? 'border-amber-500/40 bg-amber-950/30 text-amber-200'
          : report.status === 'GPU NOT SUPPORTED'
            ? 'border-red-500/40 bg-red-950/30 text-red-200'
            : 'border-blue-500/40 bg-blue-950/30 text-blue-200';

  return (
    <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
      <div className="w-full max-w-3xl bg-neutral-950 border border-neutral-800 rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        <div className="flex items-center justify-between px-5 py-4 border-b border-neutral-800 bg-neutral-900">
          <div>
            <h2 className="text-base font-semibold text-neutral-100 flex items-center gap-2">
              <Cpu size={17} className="text-blue-400" />
              GPU Acceleration &amp; Hardware Compatibility
            </h2>
            <p className="text-xs text-neutral-400">
              Multi-backend engine (DirectML, CUDA, TensorRT, D3D12 Compute, CPU Fallback) —
              NVIDIA GeForce 820M through RTX 5090
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded hover:bg-neutral-800 text-neutral-400 hover:text-neutral-100"
            aria-label="Close GPU diagnostics"
          >
            <X size={18} />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-5 text-xs">
          {errorMessage && (
            <div className="p-3 rounded-lg bg-red-950/40 border border-red-700/60 text-red-200 flex items-start gap-2">
              <AlertTriangle size={15} className="text-red-400 shrink-0 mt-0.5" />
              <span>{errorMessage}</span>
            </div>
          )}

          {report && (
            <>
              <div className={`p-3.5 rounded-lg border space-y-1.5 ${statusTone}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-semibold text-sm">
                    {report.status === 'GPU ACCELERATION ACTIVE' ? (
                      <CheckCircle2 size={16} className="text-emerald-400" />
                    ) : report.status === 'GPU NOT SUPPORTED' ? (
                      <XCircle size={16} className="text-red-400" />
                    ) : (
                      <Activity size={16} />
                    )}
                    <span>{report.status}</span>
                  </div>
                  <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-black/40 border border-white/10">
                    Active Backend: {report.activeBackendName}
                  </span>
                </div>
                <p className="text-xs opacity-90">{report.statusSummary}</p>
                <p className="text-[11px] opacity-75">{report.vramManagementNote}</p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="p-3 rounded-lg bg-neutral-900 border border-neutral-800 space-y-1.5">
                  <span className="text-[10px] uppercase tracking-wider text-neutral-400 block">
                    Selected Hardware Adapter
                  </span>
                  {report.chosenAdapter ? (
                    <>
                      <p className="font-semibold text-neutral-100 text-sm">
                        {report.chosenAdapter.name}
                      </p>
                      <div className="text-[11px] text-neutral-300 space-y-0.5 font-mono">
                        <p>
                          Arch: {report.chosenAdapter.nvidiaArchitecture} · CC:{' '}
                          {report.chosenAdapter.computeCapabilityStr}
                        </p>
                        <p>
                          VRAM: {report.chosenAdapter.dedicatedVramMb} MB total ·{' '}
                          {report.chosenAdapter.availableVramBudgetMb} MB free budget
                        </p>
                        <p>
                          Driver: {report.chosenAdapter.driverVersion} · D3D12 FL:{' '}
                          {report.chosenAdapter.d3d12MaxFeatureLevel ?? 'None'}
                        </p>
                        {report.chosenAdapter.cudaDriverVersion && (
                          <p>Max Driver CUDA: {report.chosenAdapter.cudaDriverVersion}</p>
                        )}
                      </div>
                      {report.chosenAdapter.notes.map((n, i) => (
                        <p key={i} className="text-[11px] text-amber-300 pt-1">
                          {n}
                        </p>
                      ))}
                    </>
                  ) : (
                    <p className="text-neutral-400">
                      No discrete or integrated hardware GPU detected on this system.
                    </p>
                  )}
                </div>

                <div className="p-3 rounded-lg bg-neutral-900 border border-neutral-800 space-y-1.5">
                  <span className="text-[10px] uppercase tracking-wider text-neutral-400 block">
                    Active AI Model Profile
                  </span>
                  <p className="font-semibold text-neutral-100 text-sm">
                    {report.activeProfile.label}
                  </p>
                  <div className="text-[11px] text-neutral-300 space-y-0.5 font-mono">
                    <p>Model: {report.activeProfile.modelId}</p>
                    <p>
                      Input: {report.activeProfile.inputWidth}×{report.activeProfile.inputHeight} ·
                      Batch: {report.activeProfile.batchSize}
                    </p>
                    <p>
                      VRAM Budget: ~{report.activeProfile.estimatedVramMb} MB · Opset{' '}
                      {report.activeProfile.opsetVersion} ({report.activeProfile.precision})
                    </p>
                  </div>
                  <p className="text-[11px] text-neutral-400 pt-0.5">
                    {report.activeProfile.description}
                  </p>
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="font-semibold text-neutral-200 flex items-center gap-1.5">
                    <HardDrive size={14} />
                    Backend Priority Evaluation
                  </h3>
                  <div className="flex items-center gap-2">
                    <label className="text-neutral-400">Mode:</label>
                    <select
                      value={preference}
                      onChange={(e) => {
                        const next = e.target.value;
                        setPreference(next);
                        onRunTest(next);
                      }}
                      disabled={isTesting}
                      className="bg-neutral-900 border border-neutral-800 rounded px-2 py-1 text-neutral-100 text-xs"
                    >
                      <option value="auto">Auto (Best Compatible)</option>
                      <option value="directml">Prefer DirectML</option>
                      <option value="cuda">Prefer CUDA (if CC &amp; Driver Compatible)</option>
                      <option value="cpu">Force CPU Fallback</option>
                    </select>
                  </div>
                </div>

                <div className="rounded-lg border border-neutral-800 overflow-hidden">
                  {report.candidates.map((c) => (
                    <div
                      key={c.backend}
                      className={`px-3 py-2 flex items-start justify-between gap-3 border-b last:border-b-0 border-neutral-800/80 ${
                        c.selected ? 'bg-blue-950/25' : 'bg-neutral-900/50'
                      }`}
                    >
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-neutral-100">{c.backendName}</span>
                          {c.selected && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-600/30 text-blue-300 border border-blue-500/40 font-mono">
                              Selected
                            </span>
                          )}
                          <span
                            className={`text-[10px] px-1.5 py-0.5 rounded font-mono ${
                              c.eligible
                                ? 'bg-emerald-950/60 text-emerald-300'
                                : 'bg-neutral-800 text-neutral-400'
                            }`}
                          >
                            {c.eligible ? 'Eligible' : 'Unavailable'}
                          </span>
                        </div>
                        <p className="text-[11px] text-neutral-400 mt-0.5">{c.reason}</p>
                      </div>
                      <span className="text-[10px] font-mono text-neutral-500 shrink-0">
                        Priority #{c.priority}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <h3 className="font-semibold text-neutral-200 flex items-center gap-1.5">
                  <ShieldCheck size={14} />
                  Hardware Compatibility Test (7-Stage Verification)
                </h3>

                {report.testSteps.length === 0 ? (
                  <p className="text-neutral-400 p-3 rounded-lg bg-neutral-900 border border-neutral-800">
                    Compatibility test has not been executed yet. Click &ldquo;Run Compatibility
                    Test&rdquo; to verify driver availability, ONNX model loading, and live GPU
                    inference output.
                  </p>
                ) : (
                  <div className="rounded-lg border border-neutral-800 overflow-hidden">
                    {report.testSteps.map((step) => (
                      <div
                        key={step.stepNumber}
                        className="px-3 py-2 border-b last:border-b-0 border-neutral-800/80 bg-neutral-900/40 flex items-start justify-between gap-3"
                      >
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="text-neutral-500 font-mono">#{step.stepNumber}</span>
                            <span className="font-medium text-neutral-100">{step.name}</span>
                          </div>
                          <p className="text-[11px] text-neutral-400 mt-0.5">{step.detail}</p>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="text-[10px] font-mono text-neutral-500">
                            {step.durationMs.toFixed(1)} ms
                          </span>
                          <span
                            className={`text-[10px] px-1.5 py-0.5 rounded font-mono ${
                              step.status === 'PASS'
                                ? 'bg-emerald-600/20 text-emerald-300'
                                : step.status === 'WARN'
                                  ? 'bg-amber-600/20 text-amber-300'
                                  : step.status === 'SKIPPED'
                                    ? 'bg-neutral-800 text-neutral-400'
                                    : 'bg-red-600/20 text-red-300'
                            }`}
                          >
                            {step.status}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-neutral-800 bg-neutral-900 flex items-center justify-between gap-2">
          <span className="text-[11px] text-neutral-400">
            GPU acceleration is marked ACTIVE only after actual inference output passes validation.
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded bg-neutral-800 hover:bg-neutral-700 text-neutral-300 text-xs"
            >
              Close
            </button>
            <button
              type="button"
              disabled={isTesting}
              onClick={() => onRunTest(preference)}
              className="px-4 py-2 rounded bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium flex items-center gap-1.5 disabled:opacity-50"
            >
              {isTesting ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}
              {isTesting ? 'Running Verification...' : 'Run Compatibility Test'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
