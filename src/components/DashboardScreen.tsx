import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronRight,
  FolderOpen,
  FolderUp,
  HardDrive,
  Play,
  Send,
  Settings,
  X,
} from 'lucide-react';
import type { LightroomConfig } from '../types/lightroom';
import type {
  ImportSourceSelection,
  PersistedSessionState,
  PhotoItem,
  RecentFolderMeta,
  WorkspaceStorageInfo,
} from '../types/photo';

interface DashboardScreenProps {
  photos: PhotoItem[];
  importSelection: ImportSourceSelection | null;
  recentFolders: string[];
  recentFolderMeta?: Record<string, RecentFolderMeta>;
  lightroomConfig: LightroomConfig;
  storageConfig: WorkspaceStorageInfo | null;
  savedSession: PersistedSessionState | null;
  onStartImport: () => void;
  onSelectRecentFolder: (folder: string) => void;
  onGoToReview: () => void;
  onGoToLightroom: () => void;
  onGoToSettings: () => void;
  onResumeSession: () => void;
  onDiscardSavedSession: () => void;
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

function formatOpenedDate(isoDate: string): string | null {
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export default function DashboardScreen({
  photos,
  importSelection,
  recentFolders,
  recentFolderMeta = {},
  lightroomConfig,
  storageConfig,
  savedSession,
  onStartImport,
  onSelectRecentFolder,
  onGoToReview,
  onGoToLightroom,
  onGoToSettings,
  onResumeSession,
  onDiscardSavedSession,
}: DashboardScreenProps) {
  const recommendedCount = photos.filter((p) => p.selectionStatus === 'Recommended').length;

  const loadedCount =
    photos.length > 0 ? photos.length : (importSelection?.inspection.totalFiles ?? 0);

  const activeFolderName =
    importSelection?.mode === 'folder' && importSelection.folderPath
      ? getFolderName(importSelection.folderPath)
      : importSelection && importSelection.inspection.totalFiles > 0
        ? importSelection.inspection.sourceLabel
        : null;

  const activeDriveLabel = importSelection?.inspection.driveRoot ?? null;

  const lightroomConfigured = Boolean(
    lightroomConfig.enabled && lightroomConfig.watchedFolder.trim(),
  );

  const appStatusLabel =
    savedSession && savedSession.status === 'paused_drive_disconnected'
      ? `Paused (${savedSession.disconnectedDrive ?? 'Drive'} disconnected)`
      : photos.length > 0
        ? 'Review ready'
        : importSelection && importSelection.inspection.totalFiles > 0
          ? 'Ready to process'
          : 'Ready for import';

  return (
    <div className="max-w-[1120px] mx-auto space-y-6 py-1">
      {/* Dashboard Header */}
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-ps-navy">Dashboard</h1>
          <p className="text-sm text-ps-muted">
            Select photographs directly from SD cards, external drives, or any local folder.
          </p>
        </div>

        <p className="text-xs text-ps-muted">
          Status: <span className="font-semibold text-ps-navy">{appStatusLabel}</span>
          {storageConfig && (
            <>
              {' · '}
              Workspace:{' '}
              <span className="font-mono text-ps-text" title={storageConfig.effectiveWorkingDir}>
                {storageConfig.driveLabel}
              </span>
            </>
          )}
        </p>
      </header>

      {/* Interrupted / Resumable Session Banner */}
      {savedSession && savedSession.remainingPaths.length > 0 && (
        <section className="rounded-[14px] bg-ps-warn-bg border border-ps-warn-border p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex items-start gap-3.5 min-w-0">
            <AlertTriangle size={20} className="text-ps-warning shrink-0 mt-0.5" />
            <div className="space-y-1 min-w-0">
              <h2 className="text-sm font-bold text-ps-navy">
                Unfinished session found ({savedSession.completedPhotos.length} of{' '}
                {savedSession.allSourcePaths.length} photos completed)
              </h2>
              <p className="text-xs text-ps-warn-text leading-relaxed">
                {savedSession.status === 'paused_drive_disconnected'
                  ? `Drive ${savedSession.disconnectedDrive ?? savedSession.sourceDriveRoot ?? ''} was disconnected during analysis. Reconnect the drive and resume without losing progress.`
                  : 'Resume your saved analysis progress from where it stopped.'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onResumeSession}
              className="px-4 py-2 rounded-xl bg-ps-blue hover:bg-ps-blue-hover text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-xs transition-colors cursor-pointer whitespace-nowrap"
            >
              <Play size={13} fill="currentColor" />
              <span>Resume Session</span>
            </button>
            <button
              type="button"
              onClick={onDiscardSavedSession}
              title="Discard saved session"
              className="p-2 rounded-xl bg-ps-card hover:bg-ps-bg-soft border border-ps-border text-ps-muted hover:text-ps-error transition-colors cursor-pointer"
            >
              <X size={14} />
            </button>
          </div>
        </section>
      )}

      {/* Primary Action Card */}
      <section className="rounded-[14px] bg-ps-bg-soft border border-ps-blue/35 p-6 md:p-7 shadow-[var(--ps-shadow)] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-5">
        <div className="flex items-start gap-4 min-w-0">
          <div className="w-12 h-12 rounded-xl bg-ps-card border border-ps-border flex items-center justify-center text-ps-blue shrink-0">
            <FolderUp size={22} />
          </div>
          <div className="space-y-1 min-w-0">
            <h2 className="text-lg font-bold text-ps-navy">Start Selecting Photos</h2>
            <p className="text-sm text-ps-muted">
              Read directly from SD Card, USB Drive, D:, E:, F:, or any folder without copying files to C:.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onStartImport}
          className="px-6 py-3 rounded-xl bg-ps-blue hover:bg-ps-blue-hover text-white text-sm font-semibold inline-flex items-center justify-center gap-2 shadow-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <span>Import Photos</span>
          <ArrowRight size={16} />
        </button>
      </section>

      {/* Two Primary Summary Cards */}
      <section className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="ps-card p-5 space-y-1.5">
          <p className="text-xs font-semibold text-ps-muted">Active Session</p>
          <div className="flex items-baseline gap-2">
            <span className="text-2xl font-bold font-mono tabular-nums text-ps-navy">
              {loadedCount}
            </span>
            <span className="text-xs text-ps-muted">
              {loadedCount === 1 ? 'photograph' : 'photographs'}
            </span>
          </div>
          <p
            className="text-xs text-ps-muted truncate"
            title={
              importSelection?.mode === 'folder' && importSelection.folderPath
                ? importSelection.folderPath
                : activeFolderName ?? undefined
            }
          >
            {activeFolderName
              ? `${activeFolderName}${activeDriveLabel ? ` · ${activeDriveLabel}` : ''}`
              : 'No folder loaded'}
          </p>
        </div>

        {photos.length > 0 ? (
          <button
            type="button"
            onClick={onGoToReview}
            className="ps-card p-5 space-y-1.5 text-left hover:border-ps-border-strong hover:bg-ps-bg-soft transition-colors cursor-pointer"
          >
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-ps-muted">AI Recommended</p>
              <ChevronRight size={15} className="text-ps-muted shrink-0" />
            </div>
            <p className="text-2xl font-bold font-mono tabular-nums text-ps-success">
              {recommendedCount}
            </p>
            <p className="text-xs text-ps-muted">Your best selected shots ready to review.</p>
          </button>
        ) : (
          <div className="ps-card p-5 space-y-1.5">
            <p className="text-xs font-semibold text-ps-muted">AI Recommended</p>
            <p className="text-2xl font-bold font-mono tabular-nums text-ps-success">
              {recommendedCount}
            </p>
            <p className="text-xs text-ps-muted">Your best selected shots.</p>
          </div>
        )}
      </section>

      {/* Recently Opened Folders */}
      <section className="space-y-3">
        <div className="space-y-0.5">
          <h2 className="text-base font-bold text-ps-navy">Recently Opened</h2>
          <p className="text-xs text-ps-muted">
            Continue working on a previous photography session.
          </p>
        </div>

        {recentFolders.length === 0 ? (
          <div className="ps-card px-5 py-4 flex items-center gap-3.5">
            <div className="w-9 h-9 rounded-lg bg-ps-bg-soft border border-ps-border flex items-center justify-center text-ps-blue shrink-0">
              <FolderOpen size={17} />
            </div>
            <div className="space-y-0.5">
              <p className="text-sm font-semibold text-ps-navy">No recent folders yet</p>
              <p className="text-xs text-ps-muted">
                Your recently opened photography folders will appear here.
              </p>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {recentFolders.map((folder) => {
              const folderName = getFolderName(folder);
              const folderLocation = getFolderLocation(folder);
              const meta = recentFolderMeta[folder];
              const openedDate = meta ? formatOpenedDate(meta.lastAccessedAt) : null;
              const hasCount = typeof meta?.photoCount === 'number';

              return (
                <button
                  key={folder}
                  type="button"
                  onClick={() => onSelectRecentFolder(folder)}
                  title={folder}
                  className="ps-card p-3.5 flex items-start gap-3 text-left hover:border-ps-border-strong hover:bg-ps-bg-soft transition-colors cursor-pointer"
                >
                  <FolderOpen size={17} className="text-ps-blue shrink-0 mt-0.5" />
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <p className="text-sm font-semibold text-ps-navy truncate">{folderName}</p>
                    <p className="text-xs text-ps-muted truncate">{folderLocation}</p>
                    {(hasCount || openedDate) && (
                      <p className="text-[11px] text-ps-muted tabular-nums pt-0.5 truncate">
                        {hasCount &&
                          `${meta.photoCount} ${meta.photoCount === 1 ? 'photo' : 'photos'}`}
                        {hasCount && openedDate && ' · '}
                        {openedDate}
                      </p>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Quick Access */}
      <section className="space-y-3">
        <h2 className="text-base font-bold text-ps-navy">Quick Access</h2>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <button
            type="button"
            onClick={onGoToSettings}
            className="ps-card p-5 flex flex-col justify-between gap-4 text-left hover:border-ps-border-strong hover:bg-ps-bg-soft transition-colors cursor-pointer"
          >
            <div className="space-y-2.5">
              <div className="w-9 h-9 rounded-lg bg-ps-bg-soft border border-ps-border flex items-center justify-center text-ps-blue">
                <Settings size={17} />
              </div>
              <div className="space-y-1">
                <h3 className="text-sm font-bold text-ps-navy">Photo Selection Settings</h3>
                <p className="text-xs text-ps-muted leading-relaxed">
                  Adjust quality standards, recommended percentage, and appearance.
                </p>
              </div>
            </div>
            <span className="text-xs font-semibold text-ps-blue inline-flex items-center gap-1">
              <span>Open Settings</span>
              <ChevronRight size={14} />
            </span>
          </button>

          <button
            type="button"
            onClick={onGoToSettings}
            className="ps-card p-5 flex flex-col justify-between gap-4 text-left hover:border-ps-border-strong hover:bg-ps-bg-soft transition-colors cursor-pointer"
          >
            <div className="space-y-2.5">
              <div className="w-9 h-9 rounded-lg bg-ps-bg-soft border border-ps-border flex items-center justify-center text-ps-blue">
                <HardDrive size={17} />
              </div>
              <div className="space-y-1">
                <h3 className="text-sm font-bold text-ps-navy">Working Directory</h3>
                <p
                  className="text-xs text-ps-muted leading-relaxed truncate"
                  title={storageConfig?.effectiveWorkingDir}
                >
                  {storageConfig
                    ? `${storageConfig.isCustom ? 'Custom' : 'Default'} · ${storageConfig.effectiveWorkingDir}`
                    : 'Configure drive for thumbnails, previews, and cache.'}
                </p>
              </div>
            </div>
            <span className="text-xs font-semibold text-ps-blue inline-flex items-center gap-1">
              <span>Change Location</span>
              <ChevronRight size={14} />
            </span>
          </button>

          <button
            type="button"
            onClick={onGoToLightroom}
            className="ps-card p-5 flex flex-col justify-between gap-4 text-left hover:border-ps-border-strong hover:bg-ps-bg-soft transition-colors cursor-pointer"
          >
            <div className="space-y-2.5">
              <div className="w-9 h-9 rounded-lg bg-ps-bg-soft border border-ps-border flex items-center justify-center text-ps-blue">
                <Send size={17} />
              </div>
              <div className="space-y-1">
                <h3 className="text-sm font-bold text-ps-navy">Adobe Lightroom Classic</h3>
                <p className="text-xs text-ps-muted leading-relaxed">
                  Send your selected original photos directly to Lightroom Classic.
                </p>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 text-xs">
              <span
                className={`inline-flex items-center gap-1.5 font-medium ${
                  lightroomConfigured ? 'text-ps-success' : 'text-ps-muted'
                }`}
              >
                <CheckCircle2 size={13} />
                <span>{lightroomConfigured ? 'Configured' : 'Not configured'}</span>
              </span>
              <ChevronRight size={14} className="text-ps-blue shrink-0" />
            </div>
          </button>
        </div>
      </section>
    </div>
  );
}
