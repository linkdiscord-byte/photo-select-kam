import { open } from '@tauri-apps/plugin-dialog';
import {
  Check,
  ChevronDown,
  ChevronRight,
  FolderOpen,
  HardDrive,
  Loader2,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  DEFAULT_THRESHOLDS,
  type PersistedAppSettings,
  type ProcessingMode,
  type QualityThresholds,
  type ThemeMode,
  type WorkspaceStorageInfo,
} from '../types/photo';

interface SettingsScreenProps {
  runningInTauri: boolean;
  themeMode: ThemeMode;
  processingMode: ProcessingMode;
  thresholds: QualityThresholds;
  storageConfig: WorkspaceStorageInfo | null;
  gpuPreference: string;
  activeBackendName: string;
  onPreviewThemeMode: (mode: ThemeMode) => void;
  onSaveSettings: (settings: PersistedAppSettings, gpuPreference: string) => Promise<void>;
  onResetSettings: () => Promise<void>;
  onClearThumbnailCache: () => Promise<number>;
  onChangeWorkingDirectory: (workingDir: string) => Promise<void>;
  onResetWorkingDirectory: () => Promise<void>;
}

type SharpnessLevel = 'low' | 'balanced' | 'high';
type SimilarityTolerance = 'tight' | 'standard' | 'broad';

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

function sharpnessLevelFromThreshold(value: number): SharpnessLevel {
  if (value <= 19) return 'low';
  if (value >= 32) return 'high';
  return 'balanced';
}

function thresholdFromSharpnessLevel(level: SharpnessLevel): number {
  if (level === 'low') return 15;
  if (level === 'high') return 38;
  return 25;
}

// Maps recommendedScoreThreshold (35..90) <-> intuitive target recommendation percentage (65%..10%)
function percentageFromScoreThreshold(scoreThreshold: number): number {
  const clamped = Math.min(90, Math.max(35, scoreThreshold));
  // 35 -> 65%, 60 -> 35%, 74 -> 20%, 90 -> 10%
  return Math.round(65 - ((clamped - 35) / 55) * 55);
}

function scoreThresholdFromPercentage(pct: number): number {
  const clamped = Math.min(65, Math.max(10, pct));
  return Math.round(35 + ((65 - clamped) / 55) * 55);
}

function similarityToleranceFromThreshold(value: number): SimilarityTolerance {
  if (value <= 4) return 'tight';
  if (value >= 8) return 'broad';
  return 'standard';
}

function thresholdFromSimilarityTolerance(tolerance: SimilarityTolerance): number {
  if (tolerance === 'tight') return 3;
  if (tolerance === 'broad') return 10;
  return 6;
}

function SwitchToggle({
  checked,
  disabled = false,
  onChange,
  label,
  description,
}: {
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  description?: string;
}) {
  return (
    <label
      className={`flex items-center justify-between gap-4 py-1 ${
        disabled ? 'opacity-45 pointer-events-none' : 'cursor-pointer'
      }`}
    >
      <div className="space-y-0.5 min-w-0">
        <span className="block text-sm font-medium text-ps-navy">{label}</span>
        {description && (
          <span className="block text-xs text-ps-muted leading-relaxed">{description}</span>
        )}
      </div>

      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
          checked ? 'bg-ps-blue' : 'bg-ps-border-strong'
        }`}
      >
        <span
          className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform ${
            checked ? 'translate-x-6' : 'translate-x-1'
          }`}
        />
      </button>
    </label>
  );
}

export default function SettingsScreen({
  runningInTauri,
  themeMode,
  processingMode,
  thresholds,
  storageConfig,
  gpuPreference,
  activeBackendName,
  onPreviewThemeMode,
  onSaveSettings,
  onResetSettings,
  onClearThumbnailCache,
  onChangeWorkingDirectory,
  onResetWorkingDirectory,
}: SettingsScreenProps) {
  const [draftTheme, setDraftTheme] = useState<ThemeMode>(themeMode);
  const [draftProcessingMode, setDraftProcessingMode] = useState<ProcessingMode>(processingMode);
  const [draftThresholds, setDraftThresholds] = useState<QualityThresholds>(thresholds);
  const [draftGpuPref, setDraftGpuPref] = useState<string>(gpuPreference || 'auto');
  const [isAdvancedOpen, setIsAdvancedOpen] = useState(false);

  const [isSaving, setIsSaving] = useState(false);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [isUpdatingDir, setIsUpdatingDir] = useState(false);
  const [storageNotice, setStorageNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(
    null,
  );
  const [isClearingCache, setIsClearingCache] = useState(false);
  const [cacheNotice, setCacheNotice] = useState<string | null>(null);

  useEffect(() => {
    setDraftTheme(themeMode);
  }, [themeMode]);

  useEffect(() => {
    setDraftProcessingMode(processingMode);
  }, [processingMode]);

  useEffect(() => {
    setDraftThresholds(thresholds);
  }, [thresholds]);

  useEffect(() => {
    setDraftGpuPref(gpuPreference || 'auto');
  }, [gpuPreference]);

  const updateThreshold = <K extends keyof QualityThresholds>(
    key: K,
    value: QualityThresholds[K],
  ) => {
    setSaveNotice(null);
    setDraftThresholds((prev) => ({ ...prev, [key]: value }));
  };

  const isDirty =
    draftTheme !== themeMode ||
    draftProcessingMode !== processingMode ||
    draftGpuPref !== (gpuPreference || 'auto') ||
    JSON.stringify(draftThresholds) !== JSON.stringify(thresholds);

  const handleThemeSelect = (mode: ThemeMode) => {
    setSaveNotice(null);
    setDraftTheme(mode);
    onPreviewThemeMode(mode);
  };

  const handlePickWorkingDirectory = async () => {
    setStorageNotice(null);
    if (!runningInTauri) {
      setStorageNotice({
        type: 'err',
        text: 'Pemilihan folder kerja memerlukan aplikasi desktop PhotoSelect AI.',
      });
      return;
    }
    const chosen = await open({
      directory: true,
      multiple: false,
      defaultPath: storageConfig?.effectiveWorkingDir,
      title: 'Pilih Working Directory (Folder Cache, Thumbnail & Sesi)',
    });
    if (typeof chosen === 'string' && chosen.trim()) {
      setIsUpdatingDir(true);
      try {
        await onChangeWorkingDirectory(chosen);
        setStorageNotice({
          type: 'ok',
          text: 'Working Directory berhasil diperbarui. Thumbnail, preview, dan cache akan disimpan di lokasi baru.',
        });
      } catch (err) {
        setStorageNotice({
          type: 'err',
          text: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setIsUpdatingDir(false);
      }
    }
  };

  const handleResetWorkingDir = async () => {
    setStorageNotice(null);
    setIsUpdatingDir(true);
    try {
      await onResetWorkingDirectory();
      setStorageNotice({
        type: 'ok',
        text: 'Working Directory dikembalikan ke lokasi bawaan sistem.',
      });
    } catch (err) {
      setStorageNotice({
        type: 'err',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setIsUpdatingDir(false);
    }
  };

  const handleSave = async () => {
    setIsSaving(true);
    setSaveNotice(null);
    try {
      await onSaveSettings(
        {
          themeMode: draftTheme,
          processingMode: draftProcessingMode,
          thresholds: draftThresholds,
        },
        draftGpuPref,
      );
      setSaveNotice('Preferences saved');
    } catch (err) {
      setSaveNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setIsSaving(false);
    }
  };

  const handleReset = async () => {
    setIsSaving(true);
    setSaveNotice(null);
    try {
      setDraftTheme('light');
      setDraftProcessingMode('automatic');
      setDraftGpuPref('auto');
      setDraftThresholds({ ...DEFAULT_THRESHOLDS });
      await onResetSettings();
      setSaveNotice('Default settings restored');
    } finally {
      setIsSaving(false);
    }
  };

  const handleClearCache = async () => {
    setIsClearingCache(true);
    setCacheNotice(null);
    try {
      const removed = await onClearThumbnailCache();
      setCacheNotice(`Cleared ${removed} cached preview ${removed === 1 ? 'file' : 'files'}.`);
    } catch (err) {
      setCacheNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setIsClearingCache(false);
    }
  };

  const sharpnessLevel = sharpnessLevelFromThreshold(draftThresholds.blurSharpnessThreshold);
  const targetRecommendPct = percentageFromScoreThreshold(draftThresholds.recommendedScoreThreshold);
  const similarityTolerance = similarityToleranceFromThreshold(
    draftThresholds.similarityThreshold,
  );

  const themeCards: { id: ThemeMode; label: string; caption: string }[] = [
    { id: 'light', label: 'Light', caption: 'Bright light-blue workspace' },
    { id: 'dark', label: 'Dark', caption: 'Low-glare dark navy surface' },
    { id: 'system', label: 'System Default', caption: 'Match Windows appearance' },
  ];

  const computeOptions: { id: string; label: string; description: string }[] = [
    {
      id: 'auto',
      label: 'Automatic (GPU / CPU)',
      description: `Uses GPU acceleration when available (${activeBackendName}), with safe CPU fallback.`,
    },
    {
      id: 'directml',
      label: 'Prioritize GPU',
      description: 'Prefers graphics card acceleration for large batches.',
    },
    {
      id: 'cpu',
      label: 'CPU Only',
      description: 'Runs image evaluation strictly on the processor.',
    },
  ];

  const processingModes: {
    id: ProcessingMode;
    label: string;
    description: string;
  }[] = [
    {
      id: 'automatic',
      label: 'Automatic',
      description: 'Balances speed and system responsiveness.',
    },
    {
      id: 'battery',
      label: 'Battery Friendly',
      description: 'Lowers background load when working unplugged.',
    },
    {
      id: 'performance',
      label: 'Maximum Speed',
      description: 'Uses full available resources to finish large shoots faster.',
    },
  ];

  return (
    <div className="max-w-[840px] mx-auto space-y-6 py-1">
      {/* Header */}
      <header className="space-y-1">
        <h1 className="text-2xl font-bold tracking-tight text-ps-navy">Settings</h1>
        <p className="text-sm text-ps-muted">
          Configure workspace storage, selection standards, and appearance.
        </p>
      </header>

      {/* A. Working Directory (Multi-Drive Storage) */}
      <section className="ps-card p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-0.5">
            <h2 className="text-base font-bold text-ps-navy">Working Directory</h2>
            <p className="text-xs text-ps-muted">
              Choose any drive (D:, E:, external SSD) for thumbnails, previews, cache, temp, and session data so Drive C: stays light.
            </p>
          </div>
          {storageConfig && (
            <span className="text-[11px] font-semibold text-ps-blue px-2.5 py-1 rounded-lg bg-ps-bg-soft border border-ps-border">
              {storageConfig.isCustom ? 'Custom Location' : 'Default Location'}
            </span>
          )}
        </div>

        <div className="p-4 rounded-xl bg-ps-bg-soft border border-ps-border space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0">
              <HardDrive size={17} className="text-ps-blue shrink-0 mt-0.5" />
              <div className="min-w-0 space-y-0.5">
                <p
                  className="text-xs font-mono font-semibold text-ps-navy break-all"
                  title={storageConfig?.effectiveWorkingDir}
                >
                  {storageConfig?.effectiveWorkingDir ?? 'Default Application Cache'}
                </p>
                {storageConfig && (
                  <p className="text-[11px] text-ps-muted tabular-nums">
                    Drive {storageConfig.driveLabel}
                    {storageConfig.freeBytes !== null &&
                      ` · ${formatBytes(storageConfig.freeBytes)} available`}
                    {' · '}
                    {storageConfig.writable ? 'Writable' : 'Read-only'}
                  </p>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={isUpdatingDir}
                onClick={handlePickWorkingDirectory}
                className="px-3.5 py-2 rounded-xl bg-ps-blue hover:bg-ps-blue-hover disabled:opacity-60 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
              >
                {isUpdatingDir ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : (
                  <FolderOpen size={13} />
                )}
                <span>Select Folder</span>
              </button>

              {storageConfig?.isCustom && (
                <button
                  type="button"
                  disabled={isUpdatingDir}
                  onClick={handleResetWorkingDir}
                  className="px-3 py-2 rounded-xl bg-ps-card hover:bg-ps-bg border border-ps-border text-xs font-semibold text-ps-text transition-colors cursor-pointer whitespace-nowrap"
                >
                  Reset Default
                </button>
              )}
            </div>
          </div>

          <p className="text-[11px] text-ps-muted">
            Subfolders managed automatically: <span className="font-mono">thumbnails/</span> ·{' '}
            <span className="font-mono">previews/</span> · <span className="font-mono">cache/</span> ·{' '}
            <span className="font-mono">temp/</span> · <span className="font-mono">sessions/</span>
          </p>
        </div>

        {storageNotice && (
          <p
            className={`px-3 py-2 rounded-xl border text-xs ${
              storageNotice.type === 'ok'
                ? 'bg-ps-success-bg border-ps-success-border text-ps-success-text'
                : 'bg-ps-error-bg border-ps-error-border text-ps-error-text'
            }`}
          >
            {storageNotice.text}
          </p>
        )}
      </section>

      {/* B. Appearance */}
      <section className="ps-card p-6 space-y-4">
        <div className="space-y-0.5">
          <h2 className="text-base font-bold text-ps-navy">Appearance</h2>
          <p className="text-xs text-ps-muted">Choose how PhotoSelect AI looks on your screen.</p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {themeCards.map((card) => {
            const active = draftTheme === card.id;
            return (
              <button
                key={card.id}
                type="button"
                onClick={() => handleThemeSelect(card.id)}
                className={`p-3.5 rounded-xl border text-left transition-colors space-y-3 cursor-pointer ${
                  active
                    ? 'border-ps-blue bg-ps-bg-soft ring-1 ring-ps-blue/30'
                    : 'border-ps-border bg-ps-card hover:bg-ps-bg-soft hover:border-ps-border-strong'
                }`}
              >
                <div
                  aria-hidden="true"
                  className="h-16 rounded-lg overflow-hidden border border-ps-border flex"
                >
                  {card.id === 'light' && (
                    <div className="w-full h-full bg-[#EAF5FF] p-2 flex gap-1.5">
                      <div className="w-5 rounded bg-white border border-[#DCEAF6]" />
                      <div className="flex-1 rounded bg-white border border-[#DCEAF6] p-1.5 space-y-1">
                        <div className="h-1.5 w-8 rounded-full bg-[#248BE0]" />
                        <div className="h-1.5 w-12 rounded-full bg-[#DCEAF6]" />
                      </div>
                    </div>
                  )}
                  {card.id === 'dark' && (
                    <div className="w-full h-full bg-[#0C1622] p-2 flex gap-1.5">
                      <div className="w-5 rounded bg-[#18293D] border border-[#253C57]" />
                      <div className="flex-1 rounded bg-[#18293D] border border-[#253C57] p-1.5 space-y-1">
                        <div className="h-1.5 w-8 rounded-full bg-[#3A99ED]" />
                        <div className="h-1.5 w-12 rounded-full bg-[#253C57]" />
                      </div>
                    </div>
                  )}
                  {card.id === 'system' && (
                    <div className="w-full h-full flex">
                      <div className="w-1/2 h-full bg-[#EAF5FF] p-2 flex items-center justify-center">
                        <div className="w-full h-full rounded bg-white border border-[#DCEAF6] p-1.5">
                          <div className="h-1.5 w-5 rounded-full bg-[#248BE0]" />
                        </div>
                      </div>
                      <div className="w-1/2 h-full bg-[#0C1622] p-2 flex items-center justify-center">
                        <div className="w-full h-full rounded bg-[#18293D] border border-[#253C57] p-1.5">
                          <div className="h-1.5 w-5 rounded-full bg-[#3A99ED]" />
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                <div className="flex items-start justify-between gap-2">
                  <div className="space-y-0.5 min-w-0">
                    <p className="text-sm font-semibold text-ps-navy">{card.label}</p>
                    <p className="text-xs text-ps-muted truncate">{card.caption}</p>
                  </div>
                  {active && (
                    <span className="w-5 h-5 rounded-full bg-ps-blue text-white flex items-center justify-center shrink-0 mt-0.5">
                      <Check size={12} />
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* C. Photo Quality & Recommended Percentage */}
      <section className="ps-card p-6 space-y-6">
        <div className="space-y-0.5">
          <h2 className="text-base font-bold text-ps-navy">Photo Quality & Selection</h2>
          <p className="text-xs text-ps-muted">
            Control recommended photo percentage, sharpness sensitivity, and lighting checks.
          </p>
        </div>

        {/* Recommended Photo Percentage */}
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="space-y-0.5">
              <span className="block text-sm font-medium text-ps-navy">
                Target Recommended Photos
              </span>
              <span className="block text-xs text-ps-muted">
                Selects roughly the top {targetRecommendPct}% sharpest, best-exposed frames.
              </span>
            </div>
            <span className="text-sm font-bold font-mono tabular-nums text-ps-blue">
              ~{targetRecommendPct}%
            </span>
          </div>

          <input
            type="range"
            min={15}
            max={60}
            step={5}
            value={targetRecommendPct}
            onChange={(e) =>
              updateThreshold(
                'recommendedScoreThreshold',
                scoreThresholdFromPercentage(Number(e.target.value)),
              )
            }
            className="w-full ps-range"
          />

          <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-ps-bg-soft border border-ps-border">
            {[
              { label: 'Strict (~20%)', pct: 20 },
              { label: 'Balanced (~35%)', pct: 35 },
              { label: 'Generous (~50%)', pct: 50 },
            ].map((preset) => {
              const active = Math.abs(targetRecommendPct - preset.pct) <= 7;
              return (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() =>
                    updateThreshold(
                      'recommendedScoreThreshold',
                      scoreThresholdFromPercentage(preset.pct),
                    )
                  }
                  className={`py-2 px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                    active
                      ? 'bg-ps-card text-ps-navy shadow-xs border border-ps-border'
                      : 'text-ps-muted hover:text-ps-navy'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="border-t border-ps-border" />

        {/* Blur Detection */}
        <div className="space-y-3">
          <SwitchToggle
            checked={draftThresholds.enableBlurDetection}
            onChange={(checked) => updateThreshold('enableBlurDetection', checked)}
            label="Blur detection"
            description="Automatically identify soft or out-of-focus photographs."
          />

          <div
            className={`space-y-2 pt-1 ${
              draftThresholds.enableBlurDetection ? '' : 'opacity-45 pointer-events-none'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-ps-text">Sharpness sensitivity</span>
              <span className="text-xs text-ps-muted">
                {sharpnessLevel === 'low'
                  ? 'More forgiving with gentle softness'
                  : sharpnessLevel === 'high'
                    ? 'Strict focus requirement'
                    : 'Balanced for everyday shooting'}
              </span>
            </div>
            <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-ps-bg-soft border border-ps-border">
              {(
                [
                  { id: 'low', label: 'Low' },
                  { id: 'balanced', label: 'Balanced' },
                  { id: 'high', label: 'High' },
                ] as { id: SharpnessLevel; label: string }[]
              ).map((opt) => {
                const active = sharpnessLevel === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() =>
                      updateThreshold(
                        'blurSharpnessThreshold',
                        thresholdFromSharpnessLevel(opt.id),
                      )
                    }
                    className={`py-2 px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                      active
                        ? 'bg-ps-card text-ps-navy shadow-xs border border-ps-border'
                        : 'text-ps-muted hover:text-ps-navy'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className="border-t border-ps-border" />

        {/* Exposure Detection */}
        <div className="space-y-3">
          <SwitchToggle
            checked={draftThresholds.enableExposureAnalysis}
            onChange={(checked) => updateThreshold('enableExposureAnalysis', checked)}
            label="Exposure detection"
            description="Check whether photographs are properly lit."
          />

          <div
            className={`pl-4 border-l border-ps-border space-y-2.5 ${
              draftThresholds.enableExposureAnalysis ? '' : 'opacity-45 pointer-events-none'
            }`}
          >
            <SwitchToggle
              checked={draftThresholds.detectUnderexposed}
              disabled={!draftThresholds.enableExposureAnalysis}
              onChange={(checked) => updateThreshold('detectUnderexposed', checked)}
              label="Detect underexposed photographs"
              description="Flag frames that appear too dark or lose shadow detail."
            />
            <SwitchToggle
              checked={draftThresholds.detectOverexposed}
              disabled={!draftThresholds.enableExposureAnalysis}
              onChange={(checked) => updateThreshold('detectOverexposed', checked)}
              label="Detect overexposed photographs"
              description="Flag frames with bright or clipped highlights."
            />
          </div>
        </div>
      </section>

      {/* D. Similar Photos */}
      <section className="ps-card p-6 space-y-4">
        <div className="space-y-0.5">
          <h2 className="text-base font-bold text-ps-navy">Similar Photos</h2>
          <p className="text-xs text-ps-muted">
            Group burst sequences and link matching Canon CR2 RAW + JPEG files across folders or drives.
          </p>
        </div>

        <div className="space-y-3 pt-1">
          <SwitchToggle
            checked={draftThresholds.enableSimilarityDetection}
            onChange={(checked) => updateThreshold('enableSimilarityDetection', checked)}
            label="Enable similar photo detection"
          />

          <div
            className={`space-y-3 pt-2 border-t border-ps-border ${
              draftThresholds.enableSimilarityDetection ? '' : 'opacity-45 pointer-events-none'
            }`}
          >
            <SwitchToggle
              checked={draftThresholds.groupSimilarPhotos}
              disabled={!draftThresholds.enableSimilarityDetection}
              onChange={(checked) => updateThreshold('groupSimilarPhotos', checked)}
              label="Automatically group similar photographs"
              description="Organize look-alike shots together so you can pick the sharpest frame."
            />

            <SwitchToggle
              checked={draftThresholds.detectRawPlusJpegPairs}
              disabled={!draftThresholds.enableSimilarityDetection}
              onChange={(checked) => updateThreshold('detectRawPlusJpegPairs', checked)}
              label="Detect RAW + JPEG pairs"
              description="Link matching CR2 and JPEG files from the same shot."
            />
          </div>
        </div>
      </section>

      {/* E. CPU / GPU & Performance */}
      <section className="ps-card p-6 space-y-5">
        <div className="space-y-0.5">
          <h2 className="text-base font-bold text-ps-navy">Processing Mode (CPU / GPU)</h2>
          <p className="text-xs text-ps-muted">
            Choose automatic hardware acceleration or run strictly on CPU.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          {computeOptions.map((opt) => {
            const active = draftGpuPref === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setSaveNotice(null);
                  setDraftGpuPref(opt.id);
                }}
                className={`p-3.5 rounded-xl border text-left space-y-1 transition-colors cursor-pointer ${
                  active
                    ? 'border-ps-blue bg-ps-bg-soft'
                    : 'border-ps-border bg-ps-card hover:bg-ps-bg-soft'
                }`}
              >
                <p className="text-xs font-bold text-ps-navy">{opt.label}</p>
                <p className="text-[11px] text-ps-muted leading-relaxed">{opt.description}</p>
              </button>
            );
          })}
        </div>

        <div className="border-t border-ps-border pt-4 space-y-2.5">
          <p className="text-xs font-semibold text-ps-navy">Speed & Power Profile</p>
          <div className="space-y-2">
            {processingModes.map((mode) => {
              const active = draftProcessingMode === mode.id;
              return (
                <button
                  key={mode.id}
                  type="button"
                  onClick={() => {
                    setSaveNotice(null);
                    setDraftProcessingMode(mode.id);
                  }}
                  className={`w-full p-3 rounded-xl border text-left flex items-start justify-between gap-3 transition-colors cursor-pointer ${
                    active
                      ? 'border-ps-blue bg-ps-bg-soft'
                      : 'border-ps-border bg-ps-card hover:bg-ps-bg-soft hover:border-ps-border-strong'
                  }`}
                >
                  <div className="space-y-0.5">
                    <p className="text-sm font-semibold text-ps-navy">{mode.label}</p>
                    <p className="text-xs text-ps-muted">{mode.description}</p>
                  </div>
                  <span
                    className={`mt-0.5 w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${
                      active ? 'border-ps-blue bg-ps-blue' : 'border-ps-border-strong'
                    }`}
                  >
                    {active && <span className="w-1.5 h-1.5 rounded-full bg-white" />}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* Advanced Settings (Collapsed by default) */}
      <section className="ps-card overflow-hidden">
        <button
          type="button"
          onClick={() => setIsAdvancedOpen((prev) => !prev)}
          aria-expanded={isAdvancedOpen}
          className="w-full px-6 py-4 flex items-center justify-between gap-3 text-left hover:bg-ps-bg-soft transition-colors cursor-pointer"
        >
          <span className="text-sm font-semibold text-ps-navy">Advanced Settings</span>
          {isAdvancedOpen ? (
            <ChevronDown size={16} className="text-ps-muted shrink-0" />
          ) : (
            <ChevronRight size={16} className="text-ps-muted shrink-0" />
          )}
        </button>

        {isAdvancedOpen && (
          <div className="px-6 pb-6 pt-4 border-t border-ps-border space-y-5">
            <div
              className={`space-y-2 ${
                draftThresholds.enableSimilarityDetection ? '' : 'opacity-45 pointer-events-none'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium text-ps-navy">Burst grouping strictness</span>
                <span className="text-xs text-ps-muted">
                  {similarityTolerance === 'tight'
                    ? 'Near-identical frames only'
                    : similarityTolerance === 'broad'
                      ? 'Includes wider framing changes'
                      : 'Recommended for burst sequences'}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-ps-bg-soft border border-ps-border">
                {(
                  [
                    { id: 'tight', label: 'Tight' },
                    { id: 'standard', label: 'Standard' },
                    { id: 'broad', label: 'Broad' },
                  ] as { id: SimilarityTolerance; label: string }[]
                ).map((opt) => {
                  const active = similarityTolerance === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() =>
                        updateThreshold(
                          'similarityThreshold',
                          thresholdFromSimilarityTolerance(opt.id),
                        )
                      }
                      className={`py-2 px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                        active
                          ? 'bg-ps-card text-ps-navy shadow-xs border border-ps-border'
                          : 'text-ps-muted hover:text-ps-navy'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="border-t border-ps-border" />

            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="space-y-0.5">
                <p className="text-sm font-medium text-ps-navy">Preview & Thumbnail Cache</p>
                <p className="text-xs text-ps-muted">
                  {cacheNotice ??
                    'Clear cached thumbnails and previews stored in your Working Directory.'}
                </p>
              </div>
              <button
                type="button"
                disabled={isClearingCache}
                onClick={handleClearCache}
                className="px-4 py-2 rounded-xl bg-ps-bg-soft hover:bg-ps-bg border border-ps-border text-xs font-semibold text-ps-navy inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
              >
                {isClearingCache ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <Trash2 size={14} className="text-ps-muted" />
                )}
                <span>Clear Cache</span>
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Bottom Actions */}
      <footer className="flex flex-wrap items-center justify-between gap-3 pt-2 pb-4">
        <button
          type="button"
          disabled={isSaving}
          onClick={handleReset}
          className="px-4 py-2.5 rounded-xl bg-ps-card hover:bg-ps-bg-soft border border-ps-border text-xs font-semibold text-ps-text inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
        >
          <RotateCcw size={14} />
          <span>Reset to Defaults</span>
        </button>

        <div className="flex items-center gap-3">
          {(saveNotice || isDirty) && (
            <span className="text-xs text-ps-muted">
              {saveNotice ?? 'Unsaved changes'}
            </span>
          )}
          <button
            type="button"
            disabled={isSaving}
            onClick={handleSave}
            className="px-6 py-2.5 rounded-xl bg-ps-blue hover:bg-ps-blue-hover disabled:opacity-60 text-white text-sm font-semibold inline-flex items-center gap-2 shadow-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {isSaving && <Loader2 size={15} className="animate-spin" />}
            <span>Save Changes</span>
          </button>
        </div>
      </footer>
    </div>
  );
}
