export type SelectionStatus = 'Recommended' | 'Review' | 'Rejected';

export type FilterMode =
  | 'All'
  | 'Recommended'
  | 'Review'
  | 'Rejected'
  | 'RAW'
  | 'Blurry'
  | 'Duplicates'
  | 'Errors';

export type SortMode = 'name' | 'quality' | 'sharpness';

export interface QualityThresholds {
  blurSharpnessThreshold: number;
  recommendedScoreThreshold: number;
  darkBrightnessThreshold: number;
  brightBrightnessThreshold: number;
}

export const DEFAULT_THRESHOLDS: QualityThresholds = {
  blurSharpnessThreshold: 25,
  recommendedScoreThreshold: 60,
  darkBrightnessThreshold: 22,
  brightBrightnessThreshold: 82,
};

export interface PhotoItem {
  id: string;
  fileName: string;
  path: string;
  fileSize: number;
  format: string;
  isRaw: boolean;
  width: number | null;
  height: number | null;
  thumbnailPath: string | null;
  sharpnessScore: number | null;
  brightnessScore: number | null;
  qualityScore: number | null;
  isBlurry: boolean;
  exposureStatus: string;
  selectionStatus: SelectionStatus;
  dhash: string | null;
  duplicateGroup: string | null;
  decodeSource: string | null;
  error: string | null;
}

export interface ScanProgress {
  processed: number;
  total: number;
  currentFile: string;
  failedCount: number;
  cancelled: boolean;
  photosPerSec?: number;
  activeBackend?: string;
  batchSize?: number;
  cr2DecodeMs?: number;
  gpuInferenceMs?: number;
}
