import { useEffect, useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import {
  AlertCircle,
  ArrowRight,
  FileImage,
  FolderOpen,
  FolderUp,
  HardDrive,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Usb,
} from 'lucide-react';
import type {
  ImportInspectionReport,
  ImportSourceSelection,
  RecentFolderMeta,
  StorageDriveInfo,
} from '../types/photo';

interface ImportScreenProps {
  runningInTauri: boolean;
  selection: ImportSourceSelection | null;
  recentFolders: string[];
  recentFolderMeta?: Record<string, RecentFolderMeta>;
  storageDrives: StorageDriveInfo[];
  isInspecting: boolean;
  inspectError: string | null;
  onInspectFolder: (folderPath: string) => Promise<void>;
  onInspectFiles: (filePaths: string[]) => Promise<void>;
  onRemoveRecentFolder: (folderPath: string) => void;
  onRefreshDrives: () => Promise<void>;
  onContinueToSettings: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function getFolderName(folderPath: string): string {
  const cleaned = folderPath.replace(/[\\/]+$/, '');
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || folderPath;
}

function getFolderLocation(folderPath: string): string {
  const cleaned = folderPath.replace(/[\\/]+$/, '');
  const lastSep = Math.max(cleaned.lastIndexOf('/'), cleaned.lastIndexOf('\\'));
  if (lastSep <= 0) return folderPath;
  return cleaned.slice(0, lastSep);
}

function formatAccessDate(isoDate: string): string | null {
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export default function ImportScreen({
  runningInTauri,
  selection,
  recentFolders,
  recentFolderMeta = {},
  storageDrives,
  isInspecting,
  inspectError,
  onInspectFolder,
  onInspectFiles,
  onRemoveRecentFolder,
  onRefreshDrives,
  onContinueToSettings,
}: ImportScreenProps) {
  const [isDragOver, setIsDragOver] = useState(false);
  const [dropNotice, setDropNotice] = useState<string | null>(null);
  const [refreshingDrives, setRefreshingDrives] = useState(false);

  useEffect(() => {
    if (!runningInTauri) return;
    let unlisten: (() => void) | undefined;

    getCurrentWebview()
      .onDragDropEvent((event) => {
        if (event.payload.type === 'enter' || event.payload.type === 'over') {
          setIsDragOver(true);
        } else if (event.payload.type === 'leave') {
          setIsDragOver(false);
        } else if (event.payload.type === 'drop') {
          setIsDragOver(false);
          setDropNotice(null);
          const droppedPaths = event.payload.paths;
          if (droppedPaths && droppedPaths.length > 0) {
            if (droppedPaths.length === 1) {
              onInspectFolder(droppedPaths[0]).catch(() => {
                onInspectFiles(droppedPaths);
              });
            } else {
              onInspectFiles(droppedPaths);
            }
          }
        }
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});

    return () => {
      if (unlisten) unlisten();
    };
  }, [runningInTauri, onInspectFolder, onInspectFiles]);

  const handleSelectFolder = async (defaultPath?: string) => {
    setDropNotice(null);
    if (!runningInTauri) {
      setDropNotice('Folder picking requires running PhotoSelect AI in the desktop application.');
      return;
    }
    const chosen = await open({
      directory: true,
      multiple: false,
      defaultPath,
      title: defaultPath ? `Select Folder on ${defaultPath}` : 'Select Photo Shoot Folder',
    });
    if (typeof chosen === 'string' && chosen.trim()) {
      await onInspectFolder(chosen);
    }
  };

  const handleBrowseFiles = async () => {
    setDropNotice(null);
    if (!runningInTauri) {
      setDropNotice('File browsing requires running PhotoSelect AI in the desktop application.');
      return;
    }
    const chosen = await open({
      directory: false,
      multiple: true,
      title: 'Select Photographic Files',
      filters: [
        {
          name: 'Supported Photos',
          extensions: ['cr2', 'CR2', 'jpg', 'jpeg', 'png', 'webp', 'tif', 'tiff', 'bmp'],
        },
      ],
    });
    if (Array.isArray(chosen) && chosen.length > 0) {
      await onInspectFiles(chosen);
    }
  };

  const handleRefresh = async () => {
    setRefreshingDrives(true);
    try {
      await onRefreshDrives();
    } finally {
      setRefreshingDrives(false);
    }
  };

  const inspection: ImportInspectionReport | null = selection?.inspection ?? null;
  const hasSelectedPhotos = Boolean(inspection && inspection.totalFiles > 0);
  const previewFiles = inspection ? inspection.sampleFiles.slice(0, 8) : [];

  return (
    <div className="max-w-[1040px] mx-auto space-y-7 py-2">
      {/* Page Header */}
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-ps-navy">Add Photos</h1>
          <p className="text-sm text-ps-muted">
            Select photos or a folder from any drive to begin AI-powered photo culling.
          </p>
        </div>

        <p className="text-xs text-ps-muted inline-flex items-center gap-1.5">
          <ShieldCheck size={14} className="text-ps-blue shrink-0" />
          <span>Direct read-only access · Originals stay untouched on source drive</span>
        </p>
      </header>

      {/* Main Drag-and-Drop Container */}
      <section
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragOver(true);
        }}
        onDragLeave={() => setIsDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragOver(false);
          if (!runningInTauri) {
            setDropNotice(
              'Browser preview cannot read local OS filesystem paths. Launch the Windows desktop app to drag-and-drop folders or photographs.',
            );
          }
        }}
        className={`ps-card px-6 py-12 sm:px-10 border-2 border-dashed transition-colors text-center space-y-5 ${
          isDragOver
            ? 'border-ps-blue bg-ps-bg-soft'
            : 'border-ps-blue/40 hover:border-ps-blue/70 bg-ps-card'
        }`}
      >
        <div className="w-14 h-14 mx-auto rounded-2xl bg-ps-bg border border-ps-border flex items-center justify-center text-ps-blue">
          {isInspecting ? <Loader2 size={26} className="animate-spin" /> : <FolderUp size={26} />}
        </div>

        <div className="space-y-1.5 max-w-md mx-auto">
          <h2 className="text-lg font-bold text-ps-navy">
            {isInspecting ? 'Inspecting photographs...' : 'Drag & drop photographs here'}
          </h2>
          <p className="text-sm text-ps-muted">
            Choose directly from SD Card, USB Drive, D:, E:, F:, or any local folder
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
          <button
            type="button"
            disabled={isInspecting}
            onClick={() => handleSelectFolder()}
            className="px-5 py-2.5 rounded-xl bg-ps-blue hover:bg-ps-blue-hover disabled:opacity-60 text-white text-sm font-semibold inline-flex items-center gap-2 shadow-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <FolderOpen size={16} />
            <span>Select Folder</span>
          </button>

          <button
            type="button"
            disabled={isInspecting}
            onClick={handleBrowseFiles}
            className="px-5 py-2.5 rounded-xl bg-ps-bg-soft hover:bg-ps-bg disabled:opacity-60 text-ps-navy border border-ps-border text-sm font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <FileImage size={16} className="text-ps-blue" />
            <span>Browse Files</span>
          </button>
        </div>
      </section>

      {/* Connected Drives & SD Cards Quick Access */}
      {storageDrives.length > 0 && (
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div className="space-y-0.5">
              <h2 className="text-base font-bold text-ps-navy">Connected Drives & Cards</h2>
              <p className="text-xs text-ps-muted">
                Open a drive directly to select your shoot folder without copying files to C:.
              </p>
            </div>
            <button
              type="button"
              disabled={refreshingDrives}
              onClick={handleRefresh}
              className="px-3 py-1.5 rounded-xl bg-ps-card hover:bg-ps-bg-soft border border-ps-border text-xs font-semibold text-ps-text inline-flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <RefreshCw size={13} className={refreshingDrives ? 'animate-spin' : ''} />
              <span>Refresh Drives</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {storageDrives.map((drive) => {
              const isRemovable = drive.driveType === 'removable';
              return (
                <button
                  key={drive.driveLetter}
                  type="button"
                  disabled={isInspecting}
                  onClick={() => handleSelectFolder(drive.driveLetter)}
                  className="ps-card p-3.5 flex items-start gap-3 text-left hover:border-ps-blue/60 hover:bg-ps-bg-soft transition-colors cursor-pointer disabled:opacity-60"
                >
                  <div className="w-9 h-9 rounded-lg bg-ps-bg border border-ps-border flex items-center justify-center text-ps-blue shrink-0">
                    {isRemovable ? <Usb size={17} /> : <HardDrive size={17} />}
                  </div>
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <p className="text-sm font-semibold text-ps-navy truncate">
                      {drive.label} ({drive.driveLetter.replace(/[\\]+$/, '')})
                    </p>
                    <p className="text-[11px] text-ps-muted truncate">{drive.driveTypeLabel}</p>
                    {drive.totalBytes > 0 && (
                      <p className="text-[11px] text-ps-muted tabular-nums">
                        {formatBytes(drive.freeBytes)} free of {formatBytes(drive.totalBytes)}
                      </p>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Error / Runtime Notice */}
      {(inspectError || dropNotice) && (
        <div className="p-4 rounded-xl bg-ps-error-bg border border-ps-error-border text-xs text-ps-error-text flex items-start gap-2.5">
          <AlertCircle size={16} className="text-ps-error shrink-0 mt-0.5" />
          <p>{inspectError ?? dropNotice}</p>
        </div>
      )}

      {/* Selected Source Summary (shown only after file/folder selection) */}
      {hasSelectedPhotos && inspection && (
        <section className="ps-card p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div className="min-w-0 space-y-1">
              <p className="text-sm font-semibold text-ps-navy truncate" title={inspection.sourceLabel}>
                {inspection.sourceLabel}
              </p>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ps-muted tabular-nums">
                <span className="font-semibold text-ps-text">
                  {inspection.totalFiles}{' '}
                  {inspection.totalFiles === 1 ? 'photograph' : 'photographs'} detected
                </span>
                {inspection.driveRoot && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      {inspection.driveType === 'removable' ? 'SD Card / USB' : 'Drive'}{' '}
                      {inspection.driveRoot}
                    </span>
                  </>
                )}
                {inspection.cr2Count > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{inspection.cr2Count} CR2</span>
                  </>
                )}
                {inspection.jpegCount > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{inspection.jpegCount} JPEG</span>
                  </>
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={onContinueToSettings}
              className="px-6 py-2.5 rounded-xl bg-ps-blue hover:bg-ps-blue-hover text-white text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <span>Continue</span>
              <ArrowRight size={15} />
            </button>
          </div>

          {previewFiles.length > 0 && (
            <div className="pt-4 border-t border-ps-border space-y-2.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                {previewFiles.map((file) => (
                  <div
                    key={file.path}
                    className="px-3 py-2 rounded-lg bg-ps-bg-soft flex items-center gap-2.5 min-w-0"
                    title={file.fileName}
                  >
                    <FileImage size={14} className="text-ps-blue shrink-0" />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-medium text-ps-navy truncate">{file.fileName}</p>
                      <p className="text-[11px] text-ps-muted tabular-nums">
                        {file.format.toUpperCase()} · {formatBytes(file.fileSize)}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
              {inspection.totalFiles > previewFiles.length && (
                <p className="text-xs text-ps-muted tabular-nums">
                  Showing {previewFiles.length} of {inspection.totalFiles} selected photographs
                </p>
              )}
            </div>
          )}
        </section>
      )}

      {/* Recently Used Folders */}
      <section className="space-y-3.5">
        <div className="space-y-0.5">
          <h2 className="text-base font-bold text-ps-navy">Recently Used</h2>
          <p className="text-xs text-ps-muted">
            Quickly reopen your previous photography sessions.
          </p>
        </div>

        {recentFolders.length === 0 ? (
          <p className="text-xs text-ps-muted py-1">
            No recent sessions yet. Reopenable shoot folders will appear here once selected.
          </p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {recentFolders.map((folder) => {
              const isSelected =
                selection?.mode === 'folder' && selection.folderPath === folder;
              const folderName = getFolderName(folder);
              const folderLocation = getFolderLocation(folder);
              const meta = recentFolderMeta[folder];
              const formattedDate = meta ? formatAccessDate(meta.lastAccessedAt) : null;
              const hasCount = typeof meta?.photoCount === 'number';

              return (
                <div
                  key={folder}
                  className={`ps-card p-3.5 flex items-start justify-between gap-2 transition-colors ${
                    isSelected
                      ? 'border-ps-blue bg-ps-bg-soft'
                      : 'hover:border-ps-border-strong hover:bg-ps-bg-soft'
                  }`}
                >
                  <button
                    type="button"
                    disabled={isInspecting}
                    onClick={() => onInspectFolder(folder)}
                    className="flex items-start gap-3 min-w-0 flex-1 text-left cursor-pointer disabled:opacity-60"
                    title={folder}
                  >
                    <FolderOpen size={17} className="text-ps-blue shrink-0 mt-0.5" />
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <p className="text-sm font-semibold text-ps-navy truncate">{folderName}</p>
                      <p className="text-xs text-ps-muted truncate">{folderLocation}</p>
                      {(formattedDate || hasCount) && (
                        <p className="text-[11px] text-ps-muted tabular-nums pt-0.5 truncate">
                          {formattedDate}
                          {formattedDate && hasCount && ' · '}
                          {hasCount &&
                            `${meta.photoCount} ${meta.photoCount === 1 ? 'photo' : 'photos'}`}
                        </p>
                      )}
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => onRemoveRecentFolder(folder)}
                    title="Remove from recent sessions"
                    aria-label={`Remove ${folderName} from recent sessions`}
                    className="p-1.5 rounded-lg text-ps-muted hover:text-ps-error hover:bg-ps-card transition-colors shrink-0 cursor-pointer"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
