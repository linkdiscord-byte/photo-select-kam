export type DuplicateStrategy = 'skip' | 'rename';

export interface LightroomConfig {
  enabled: boolean;
  watchedFolder: string;
  destinationFolder: string;
  duplicateStrategy: DuplicateStrategy;
}

export const DEFAULT_LIGHTROOM_CONFIG: LightroomConfig = {
  enabled: false,
  watchedFolder: '',
  destinationFolder: '',
  duplicateStrategy: 'skip',
};

export interface LightroomConnectionReport {
  status: string;
  watchedFolderExists: boolean;
  watchedFolderWritable: boolean;
  watchedFolderEmpty: boolean;
  existingItemsCount: number;
  destinationFolderValid: boolean;
  foldersConflict: boolean;
  lightroomRunning: boolean | null;
  message: string;
}

export interface LightroomFileTransferResult {
  sourcePath: string;
  fileName: string;
  destinationPath: string | null;
  status: 'copied' | 'skipped_duplicate' | 'failed';
  bytesCopied: number;
  error: string | null;
}

export interface LightroomTransferProgress {
  processed: number;
  total: number;
  currentFile: string;
  copiedCount: number;
  skippedCount: number;
  failedCount: number;
}

export interface LightroomTransferReport {
  summaryStatus: string;
  watchedFolder: string;
  totalRequested: number;
  copiedCount: number;
  skippedCount: number;
  failedCount: number;
  importNote: string;
  results: LightroomFileTransferResult[];
}
