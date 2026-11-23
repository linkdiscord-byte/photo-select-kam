import {
  Check,
  ChevronDown,
  ChevronRight,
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
} from '../types/photo';

interface SettingsScreenProps {
  themeMode: ThemeMode;
  processingMode: ProcessingMode;
  thresholds: QualityThresholds;
  onPreviewThemeMode: (mode: ThemeMode) => void;
  onSaveSettings: (settings: PersistedAppSettings) => Promise<void>;
  onResetSettings: () => Promise<void>;
  onClearThumbnailCache: () => Promise<number>;
}

type SharpnessLevel = 'low' | 'balanced' | 'high';
type RecommendationStyle = 'relaxed' | 'balanced' | 'strict';
type SimilarityTolerance = 'tight' | 'standard' | 'broad';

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

function recommendationStyleFromThreshold(value: number): RecommendationStyle {
  if (value < 54) return 'relaxed';
  if (value > 67) return 'strict';
  return 'balanced';
}

function thresholdFromRecommendationStyle(style: RecommendationStyle): number {
  if (style === 'relaxed') return 48;
  if (style === 'strict') return 74;
  return 60;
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
  themeMode,
  processingMode,
  thresholds,
  onPreviewThemeMode,
  onSaveSettings,
  onResetSettings,
  onClearThumbnailCache,
}: SettingsScreenProps) {
  const [draftTheme, setDraftTheme] = useState<ThemeMode>(themeMode);
  const [draftProcessingMode, setDraftProcessingMode] = useState<ProcessingMode>(processingMode);
  const [draftThresholds, setDraftThresholds] = useState<QualityThresholds>(thresholds);
  const [isAdvancedOpen, setIsAdvancedOpen] = useState(false);

  const [isSaving, setIsSaving] = useState(false);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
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
    JSON.stringify(draftThresholds) !== JSON.stringify(thresholds);

  const handleThemeSelect = (mode: ThemeMode) => {
    setSaveNotice(null);
    setDraftTheme(mode);
    onPreviewThemeMode(mode);
  };

  const handleSave = async () => {
    setIsSaving(true);
    setSaveNotice(null);
    try {
      await onSaveSettings({
        themeMode: draftTheme,
        processingMode: draftProcessingMode,
        thresholds: draftThresholds,
      });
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
  const recommendationStyle = recommendationStyleFromThreshold(
    draftThresholds.recommendedScoreThreshold,
  );
  const similarityTolerance = similarityToleranceFromThreshold(
    draftThresholds.similarityThreshold,
  );

  const themeCards: { id: ThemeMode; label: string; caption: string }[] = [
    { id: 'light', label: 'Light', caption: 'Bright light-blue workspace' },
    { id: 'dark', label: 'Dark', caption: 'Low-glare dark navy surface' },
    { id: 'system', label: 'System Default', caption: 'Match Windows appearance' },
  ];

  const processingModes: {
    id: ProcessingMode;
    label: string;
    description: string;
  }[] = [
    {
      id: 'automatic',
      label: 'Automatic',
      description: 'Automatically optimizes processing based on available hardware.',
    },
    {
      id: 'battery',
      label: 'Battery Friendly',
      description: 'Reduces resource consumption.',
    },
    {
      id: 'performance',
      label: 'Maximum Performance',
      description: 'Uses available system resources to accelerate photo analysis.',
    },
  ];

  return (
    <div className="max-w-[820px] mx-auto space-y-6 py-1">
      {/* Header */}
      <header className="space-y-1">
        <h1 className="text-2xl font-bold tracking-tight text-ps-navy">Settings</h1>
        <p className="text-sm text-ps-muted">Customize your photo selection experience.</p>
      </header>

      {/* A. Appearance */}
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
                {/* Miniature visual theme preview */}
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

      {/* B. Photo Quality */}
      <section className="ps-card p-6 space-y-6">
        <div className="space-y-0.5">
          <h2 className="text-base font-bold text-ps-navy">Photo Quality</h2>
          <p className="text-xs text-ps-muted">
            Control how PhotoSelect AI evaluates sharpness, exposure, and top recommendations.
          </p>
        </div>

        {/* Blur Detection */}
        <div className="space-y-3 pt-1">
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

        <div className="border-t border-ps-border" />

        {/* Photo Recommendations */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium text-ps-navy">Photo recommendations</span>
            <span className="text-xs text-ps-muted">
              {recommendationStyle === 'relaxed'
                ? 'Includes more usable shots'
                : recommendationStyle === 'strict'
                  ? 'Selects only standout frames'
                  : 'Balanced quality standard'}
            </span>
          </div>
          <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-ps-bg-soft border border-ps-border">
            {(
              [
                { id: 'relaxed', label: 'Relaxed' },
                { id: 'balanced', label: 'Balanced' },
                { id: 'strict', label: 'Strict' },
              ] as { id: RecommendationStyle; label: string }[]
            ).map((opt) => {
              const active = recommendationStyle === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() =>
                    updateThreshold(
                      'recommendedScoreThreshold',
                      thresholdFromRecommendationStyle(opt.id),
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
      </section>

      {/* C. Similar Photos */}
      <section className="ps-card p-6 space-y-4">
        <div className="space-y-0.5">
          <h2 className="text-base font-bold text-ps-navy">Similar Photos</h2>
          <p className="text-xs text-ps-muted">
            Find photographs that look alike, including burst sequences and matching RAW/JPEG files.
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
              description="Organize look-alike shots together so you can compare and pick the best frame."
            />

            <SwitchToggle
              checked={draftThresholds.detectRawPlusJpegPairs}
              disabled={!draftThresholds.enableSimilarityDetection}
              onChange={(checked) => updateThreshold('detectRawPlusJpegPairs', checked)}
              label="Detect RAW + JPEG pairs"
              description="Link matching Canon CR2 RAW and JPEG versions of the same photograph."
            />
          </div>
        </div>
      </section>

      {/* D. Performance */}
      <section className="ps-card p-6 space-y-4">
        <div className="space-y-0.5">
          <h2 className="text-base font-bold text-ps-navy">Performance</h2>
          <p className="text-xs text-ps-muted">
            Choose how PhotoSelect AI balances speed and power usage during photo scanning.
          </p>
        </div>

        <div className="space-y-2.5">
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
                className={`w-full p-3.5 rounded-xl border text-left flex items-start justify-between gap-3 transition-colors cursor-pointer ${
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
      </section>

      {/* Advanced (Collapsed by default) */}
      <section className="ps-card overflow-hidden">
        <button
          type="button"
          onClick={() => setIsAdvancedOpen((prev) => !prev)}
          aria-expanded={isAdvancedOpen}
          className="w-full px-6 py-4 flex items-center justify-between gap-3 text-left hover:bg-ps-bg-soft transition-colors cursor-pointer"
        >
          <span className="text-sm font-semibold text-ps-navy">Advanced</span>
          {isAdvancedOpen ? (
            <ChevronDown size={16} className="text-ps-muted shrink-0" />
          ) : (
            <ChevronRight size={16} className="text-ps-muted shrink-0" />
          )}
        </button>

        {isAdvancedOpen && (
          <div className="px-6 pb-6 pt-4 border-t border-ps-border space-y-5">
            {/* Similarity Matching Tolerance */}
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

            {/* Thumbnail Cache Cleanup */}
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="space-y-0.5">
                <p className="text-sm font-medium text-ps-navy">Thumbnail Cache</p>
                <p className="text-xs text-ps-muted">
                  {cacheNotice ??
                    'Clear cached preview images stored on disk if thumbnails look outdated.'}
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
