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

export type ThemeMode = 'light' | 'dark' | 'system';

export type ProcessingMode = 'automatic' | 'battery' | 'performance';

export type WorkflowStepId =
  | 'import'
  | 'settings'
  | 'confirm'
  | 'process'
  | 'review'
  | 'export';

export type SidebarNavId =
  | 'dashboard'
  | 'import'
  | 'processing'
  | 'library'
  | 'recommended'
  | 'review'
  | 'rejected'
  | 'similar'
  | 'gpu-monitor'
  | 'lightroom'
  | 'settings';

export interface QualityThresholds {
  blurSharpnessThreshold: number;
  recommendedScoreThreshold: number;
  darkBrightnessThreshold: number;
  brightBrightnessThreshold: number;
  enableBlurDetection: boolean;
  enableExposureAnalysis: boolean;
  detectUnderexposed: boolean;
  detectOverexposed: boolean;
  enableSharpnessEvaluation: boolean;
  enableSimilarityDetection: boolean;
  similarityThreshold: number;
  groupSimilarPhotos: boolean;
  detectRawPlusJpegPairs: boolean;
}

export const DEFAULT_THRESHOLDS: QualityThresholds = {
  blurSharpnessThreshold: 25,
  recommendedScoreThreshold: 60,
  darkBrightnessThreshold: 22,
  brightBrightnessThreshold: 82,
  enableBlurDetection: true,
  enableExposureAnalysis: true,
  detectUnderexposed: true,
  detectOverexposed: true,
  enableSharpnessEvaluation: true,
  enableSimilarityDetection: true,
  similarityThreshold: 6,
  groupSimilarPhotos: true,
  detectRawPlusJpegPairs: true,
};

export interface PersistedAppSettings {
  themeMode: ThemeMode;
  processingMode: ProcessingMode;
  thresholds: QualityThresholds;
}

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
  driveDisconnected?: boolean;
  disconnectedDrive?: string | null;
  photosPerSec?: number;
  activeBackend?: string;
  batchSize?: number;
  cr2DecodeMs?: number;
  gpuInferenceMs?: number;
}

export interface ImportFileSummary {
  fileName: string;
  path: string;
  format: string;
  isRaw: boolean;
  fileSize: number;
}

export interface ImportInspectionReport {
  sourceMode: 'folder' | 'files';
  sourceLabel: string;
  driveRoot?: string | null;
  driveType?: string;
  totalFiles: number;
  cr2Count: number;
  jpegCount: number;
  otherCount: number;
  totalSizeBytes: number;
  duplicateNameCount: number;
  sampleFiles: ImportFileSummary[];
}

export interface ImportSourceSelection {
  mode: 'folder' | 'files';
  folderPath: string | null;
  filePaths: string[];
  inspection: ImportInspectionReport;
}

export interface RecentFolderMeta {
  lastAccessedAt: string;
  photoCount: number;
}

export interface StorageDriveInfo {
  driveLetter: string;
  label: string;
  driveType: 'removable' | 'fixed' | 'network' | 'other' | string;
  driveTypeLabel: string;
  freeBytes: number;
  totalBytes: number;
  isReady: boolean;
  isSystemDrive: boolean;
}

export interface WorkspaceStorageInfo {
  customWorkingDir: string | null;
  effectiveWorkingDir: string;
  isCustom: boolean;
  thumbnailsDir: string;
  previewsDir: string;
  cacheDir: string;
  tempDir: string;
  sessionsDir: string;
  freeBytes: number | null;
  totalBytes: number | null;
  writable: boolean;
  driveLabel: string;
}

export interface FolderStorageInfo {
  path: string;
  exists: boolean;
  writable: boolean;
  driveRoot: string;
  driveType: string;
  freeBytes: number | null;
  totalBytes: number | null;
}

export interface PersistedSessionState {
  sessionId: string;
  sourceMode: 'folder' | 'files' | string;
  sourceFolder: string | null;
  sourceDriveRoot: string | null;
  sourceDriveType: string;
  allSourcePaths: string[];
  completedPhotos: PhotoItem[];
  remainingPaths: string[];
  status: 'in_progress' | 'paused_drive_disconnected' | 'cancelled' | 'completed' | string;
  disconnectedDrive: string | null;
  thresholds: QualityThresholds;
  updatedAtSecs: number;
}

export interface ScanSessionResult {
  photos: PhotoItem[];
  status: 'completed' | 'cancelled' | 'paused_drive_disconnected' | string;
  totalFiles: number;
  processedFiles: number;
  remainingFiles: number;
  disconnectedDrive: string | null;
  sessionId: string;
  canResume: boolean;
}
