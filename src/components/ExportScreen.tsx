import { useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { open } from '@tauri-apps/plugin-dialog';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FolderOpen,
  FolderOutput,
  Loader2,
  Send,
  Settings,
  X,
  XCircle,
} from 'lucide-react';
import type {
  DuplicateStrategy,
  LightroomConfig,
  LightroomConnectionReport,
  LightroomTransferProgress,
  LightroomTransferReport,
} from '../types/lightroom';
import type { PhotoItem } from '../types/photo';

interface ExportScreenProps {
  runningInTauri: boolean;
  allPhotos: PhotoItem[];
  selectedPhotos: PhotoItem[];
  lightroomConfig: LightroomConfig;
  lightroomConnection: LightroomConnectionReport | null;
  isTransferringLightroom: boolean;
  lightroomProgress: LightroomTransferProgress | null;
  lightroomReport: LightroomTransferReport | null;
  lightroomError: string | null;
  onSaveLightroomConfig: (
    config: LightroomConfig,
    report: LightroomConnectionReport | null,
  ) => void;
  onRequestSendToLightroom: () => void;
  onDismissLightroomReport: () => void;
  onDismissLightroomError: () => void;
  onBackToReview: () => void;
}

function formatTotalSize(bytes: number): string {
  if (bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) {
    return `${(mb / 1024).toFixed(2)} GB`;
  }
  return `${mb.toFixed(1)} MB`;
}

type SimpleLightroomStatus = {
  label:
    | 'Belum diatur'
    | 'Siap digunakan'
    | 'Folder tidak ditemukan'
    | 'Lightroom belum siap menerima foto';
  tone: 'neutral' | 'ok' | 'warn' | 'err';
  hint: string | null;
};

function getSimpleLightroomStatus(
  draft: LightroomConfig,
  report: LightroomConnectionReport | null,
): SimpleLightroomStatus {
  if (!draft.watchedFolder.trim()) {
    return {
      label: 'Belum diatur',
      tone: 'neutral',
      hint: 'Pilih folder pengiriman agar foto dapat dikirim ke Adobe Lightroom Classic.',
    };
  }

  if (report) {
    if (
      !report.watchedFolderExists ||
      !report.watchedFolderWritable ||
      report.status === 'Watched folder missing' ||
      report.status === 'Destination folder unavailable' ||
      report.foldersConflict
    ) {
      return {
        label: 'Folder tidak ditemukan',
        tone: 'err',
        hint: report.foldersConflict
          ? 'Folder pengiriman dan folder koleksi Lightroom harus berada di lokasi berbeda.'
          : 'Pastikan folder pengiriman tersedia dan dapat diakses.',
      };
    }

    if (report.status === 'Lightroom not detected' || report.lightroomRunning === false) {
      return {
        label: 'Lightroom belum siap menerima foto',
        tone: 'warn',
        hint: 'Folder siap, namun Adobe Lightroom Classic sedang belum terbuka.',
      };
    }

    if (!draft.enabled) {
      return {
        label: 'Lightroom belum siap menerima foto',
        tone: 'warn',
        hint: 'Aktifkan pengaturan pengiriman otomatis lalu simpan perubahan.',
      };
    }

    return {
      label: 'Siap digunakan',
      tone: 'ok',
      hint: null,
    };
  }

  if (!draft.enabled) {
    return {
      label: 'Lightroom belum siap menerima foto',
      tone: 'warn',
      hint: 'Simpan pengaturan Lightroom untuk memastikan folder siap digunakan.',
    };
  }

  return {
    label: 'Siap digunakan',
    tone: 'ok',
    hint: null,
  };
}

export default function ExportScreen({
  runningInTauri,
  allPhotos,
  selectedPhotos,
  lightroomConfig,
  lightroomConnection,
  isTransferringLightroom,
  lightroomProgress,
  lightroomReport,
  lightroomError,
  onSaveLightroomConfig,
  onRequestSendToLightroom,
  onDismissLightroomReport,
  onDismissLightroomError,
  onBackToReview,
}: ExportScreenProps) {
  // Folder export state
  const [exportFolder, setExportFolder] = useState<string>('');
  const [exportTargetGroup, setExportTargetGroup] = useState<'selected' | 'recommended'>(
    selectedPhotos.length > 0 ? 'selected' : 'recommended',
  );
  const [exportDuplicateStrategy, setExportDuplicateStrategy] =
    useState<DuplicateStrategy>('skip');
  const [isExportingFolder, setIsExportingFolder] = useState(false);
  const [folderExportProgress, setFolderExportProgress] =
    useState<LightroomTransferProgress | null>(null);
  const [folderExportReport, setFolderExportReport] = useState<LightroomTransferReport | null>(
    null,
  );
  const [folderExportError, setFolderExportError] = useState<string | null>(null);

  // Lightroom config state
  const [lrDraft, setLrDraft] = useState<LightroomConfig>(lightroomConfig);
  const [lrTestReport, setLrTestReport] = useState<LightroomConnectionReport | null>(
    lightroomConnection,
  );
  const [testingLr, setTestingLr] = useState(false);
  const [savingLr, setSavingLr] = useState(false);
  const [lrFeedback, setLrFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const isLrConfigured = Boolean(
    lightroomConfig.enabled && lightroomConfig.watchedFolder.trim(),
  );
  const [showLrSettings, setShowLrSettings] = useState<boolean>(!isLrConfigured);
  const watchedInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setLrDraft(lightroomConfig);
  }, [lightroomConfig]);

  useEffect(() => {
    setLrTestReport(lightroomConnection);
  }, [lightroomConnection]);

  useEffect(() => {
    if (!runningInTauri) return;
    let unlisten: (() => void) | undefined;
    listen<LightroomTransferProgress>('export-transfer-progress', (event) => {
      setFolderExportProgress(event.payload);
    })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => {
      if (unlisten) unlisten();
    };
  }, [runningInTauri]);

  const recommendedPhotos = useMemo(
    () => allPhotos.filter((p) => p.selectionStatus === 'Recommended'),
    [allPhotos],
  );

  const activeExportBatch =
    exportTargetGroup === 'selected' ? selectedPhotos : recommendedPhotos;

  const cr2SelectedCount = useMemo(
    () => selectedPhotos.filter((p) => p.isRaw).length,
    [selectedPhotos],
  );

  const totalSelectedBytes = useMemo(
    () => selectedPhotos.reduce((acc, p) => acc + p.fileSize, 0),
    [selectedPhotos],
  );

  const handleBrowseExportFolder = async () => {
    setFolderExportError(null);
    if (!runningInTauri) {
      setFolderExportError('Pemilihan folder memerlukan aplikasi desktop PhotoSelect AI.');
      return;
    }
    const chosen = await open({
      directory: true,
      multiple: false,
      title: 'Pilih Folder Tujuan Simpan Foto',
    });
    if (typeof chosen === 'string' && chosen.trim()) {
      setExportFolder(chosen);
    }
  };

  const handleExportToFolder = async () => {
    setFolderExportError(null);
    setFolderExportReport(null);
    if (!runningInTauri) {
      setFolderExportError('Penyimpanan file memerlukan aplikasi desktop PhotoSelect AI.');
      return;
    }
    if (!exportFolder.trim()) {
      setFolderExportError('Pilih folder tujuan terlebih dahulu.');
      return;
    }
    if (activeExportBatch.length === 0) {
      setFolderExportError('Belum ada foto dalam pilihan yang akan disimpan.');
      return;
    }

    setIsExportingFolder(true);
    setFolderExportProgress({
      processed: 0,
      total: activeExportBatch.length,
      currentFile: '',
      copiedCount: 0,
      skippedCount: 0,
      failedCount: 0,
    });

    try {
      const report = await invoke<LightroomTransferReport>('export_photos_to_folder', {
        destinationFolder: exportFolder,
        sourcePaths: activeExportBatch.map((p) => p.path),
        duplicateStrategy: exportDuplicateStrategy,
      });
      setFolderExportReport(report);
    } catch (e) {
      setFolderExportError(e instanceof Error ? e.message : String(e));
    } finally {
      setIsExportingFolder(false);
    }
  };

  const handleBrowseLrFolder = async (field: 'watchedFolder' | 'destinationFolder') => {
    setLrFeedback(null);
    if (!runningInTauri) {
      setLrFeedback({
        type: 'err',
        text: 'Pemilihan folder memerlukan aplikasi desktop PhotoSelect AI.',
      });
      return;
    }
    const chosen = await open({
      directory: true,
      multiple: false,
      title:
        field === 'watchedFolder'
          ? 'Pilih Folder Pengiriman Lightroom Classic'
          : 'Pilih Folder Koleksi Lightroom (Opsional)',
    });
    if (typeof chosen === 'string') {
      setLrDraft((prev) => ({
        ...prev,
        [field]: chosen,
        enabled: field === 'watchedFolder' && chosen.trim() ? true : prev.enabled,
      }));
    }
  };

  const handleTestLr = async () => {
    setLrFeedback(null);
    if (!runningInTauri) {
      setLrFeedback({
        type: 'err',
        text: 'Pemeriksaan folder memerlukan aplikasi desktop PhotoSelect AI.',
      });
      return;
    }
    setTestingLr(true);
    try {
      const res = await invoke<LightroomConnectionReport>('test_lightroom_connection', {
        config: lrDraft,
      });
      setLrTestReport(res);
    } catch (e) {
      setLrFeedback({ type: 'err', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setTestingLr(false);
    }
  };

  const handleSaveLr = async () => {
    setLrFeedback(null);
    if (!runningInTauri) {
      setLrFeedback({
        type: 'err',
        text: 'Menyimpan pengaturan memerlukan aplikasi desktop PhotoSelect AI.',
      });
      return;
    }
    setSavingLr(true);
    try {
      const saved = await invoke<LightroomConfig>('save_lightroom_config', { config: lrDraft });
      const latest = await invoke<LightroomConnectionReport>('test_lightroom_connection', {
        config: saved,
      });
      setLrTestReport(latest);
      onSaveLightroomConfig(saved, latest);
      setLrFeedback({ type: 'ok', text: 'Pengaturan Lightroom Classic berhasil disimpan.' });
    } catch (e) {
      setLrFeedback({ type: 'err', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setSavingLr(false);
    }
  };

  const handleOpenExplorer = async (folderPath: string) => {
    if (!runningInTauri || !folderPath.trim()) return;
    try {
      await invoke('open_folder_in_explorer', { folderPath });
    } catch (e) {
      setLrFeedback({ type: 'err', text: e instanceof Error ? e.message : String(e) });
    }
  };

  const handleOpenLightroomSetup = () => {
    setShowLrSettings(true);
    window.setTimeout(() => {
      watchedInputRef.current?.focus();
    }, 50);
  };

  const folderExportPct =
    folderExportProgress && folderExportProgress.total > 0
      ? Math.round((folderExportProgress.processed / folderExportProgress.total) * 100)
      : 0;

  const lrPct =
    lightroomProgress && lightroomProgress.total > 0
      ? Math.round((lightroomProgress.processed / lightroomProgress.total) * 100)
      : 0;

  const simpleLrStatus = getSimpleLightroomStatus(lrDraft, lrTestReport);

  const statusToneClasses =
    simpleLrStatus.tone === 'ok'
      ? 'bg-ps-success-bg border-ps-success-border text-ps-success-text'
      : simpleLrStatus.tone === 'warn'
        ? 'bg-ps-warn-bg border-ps-warn-border text-ps-warn-text'
        : simpleLrStatus.tone === 'err'
          ? 'bg-ps-error-bg border-ps-error-border text-ps-error-text'
          : 'bg-ps-bg-soft border-ps-border text-ps-text';

  return (
    <div className="max-w-[1160px] mx-auto space-y-6 py-1">
      {/* Screen Header */}
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-ps-navy">Export Foto</h1>
          <p className="text-sm text-ps-muted">
            Simpan foto pilihanmu ke folder komputer atau kirim langsung ke Adobe Lightroom Classic.
          </p>
        </div>

        <button
          type="button"
          onClick={onBackToReview}
          className="px-4 py-2 rounded-xl bg-ps-card hover:bg-ps-bg-soft border border-ps-border text-xs font-semibold text-ps-text inline-flex items-center gap-1.5 transition-colors cursor-pointer"
        >
          <ArrowLeft size={14} />
          <span>Kembali ke Review</span>
        </button>
      </header>

      {/* Ringkasan Foto (Maksimal 4 Kartu Ringkas) */}
      <section className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <div className="ps-card p-4 space-y-1">
          <p className="text-xs font-medium text-ps-muted">Foto Dipilih</p>
          <p className="text-2xl font-bold font-mono tabular-nums text-ps-blue">
            {selectedPhotos.length}
          </p>
        </div>

        <div className="ps-card p-4 space-y-1">
          <p className="text-xs font-medium text-ps-muted">Foto Direkomendasikan</p>
          <p className="text-2xl font-bold font-mono tabular-nums text-ps-success">
            {recommendedPhotos.length}
          </p>
        </div>

        <div className="ps-card p-4 space-y-1">
          <p className="text-xs font-medium text-ps-muted">Foto RAW (CR2)</p>
          <p className="text-2xl font-bold font-mono tabular-nums text-ps-navy">
            {cr2SelectedCount}
          </p>
        </div>

        <div className="ps-card p-4 space-y-1">
          <p className="text-xs font-medium text-ps-muted">Total Ukuran File</p>
          <p className="text-2xl font-bold font-mono tabular-nums text-ps-text">
            {formatTotalSize(totalSelectedBytes)}
          </p>
        </div>
      </section>

      {/* Dua Bagian Utama: 1. Simpan Foto ke Folder & 2. Kirim ke Lightroom Classic */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Bagian 1: Simpan Foto ke Folder */}
        <section className="lg:col-span-5 ps-card p-6 space-y-5">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-ps-bg-soft border border-ps-border text-ps-blue flex items-center justify-center shrink-0">
              <FolderOutput size={18} />
            </div>
            <div className="space-y-0.5">
              <h2 className="text-base font-bold text-ps-navy">Simpan Foto ke Folder</h2>
              <p className="text-xs text-ps-muted leading-relaxed">
                Simpan foto pilihanmu ke folder lain tanpa mengubah file aslinya.
              </p>
            </div>
          </div>

          <div className="space-y-4">
            {/* 1. Pilihan Foto */}
            <div className="space-y-2">
              <p className="text-xs font-semibold text-ps-navy">Pilihan foto</p>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setExportTargetGroup('selected')}
                  className={`py-2.5 px-3 rounded-xl border text-xs font-semibold transition-colors cursor-pointer ${
                    exportTargetGroup === 'selected'
                      ? 'bg-ps-blue text-white border-ps-blue shadow-xs'
                      : 'bg-ps-bg-soft text-ps-text border-ps-border hover:bg-ps-bg'
                  }`}
                >
                  Foto Dipilih ({selectedPhotos.length})
                </button>
                <button
                  type="button"
                  onClick={() => setExportTargetGroup('recommended')}
                  className={`py-2.5 px-3 rounded-xl border text-xs font-semibold transition-colors cursor-pointer ${
                    exportTargetGroup === 'recommended'
                      ? 'bg-ps-blue text-white border-ps-blue shadow-xs'
                      : 'bg-ps-bg-soft text-ps-text border-ps-border hover:bg-ps-bg'
                  }`}
                >
                  Semua Foto Direkomendasikan ({recommendedPhotos.length})
                </button>
              </div>
            </div>

            {/* 2. Folder Tujuan */}
            <div className="space-y-1.5">
              <label htmlFor="export-folder-input" className="block text-xs font-semibold text-ps-navy">
                Folder Tujuan
              </label>
              <div className="flex gap-2">
                <input
                  id="export-folder-input"
                  type="text"
                  value={exportFolder}
                  onChange={(e) => setExportFolder(e.target.value)}
                  placeholder="Pilih folder penyimpanan..."
                  className="flex-1 min-w-0 bg-ps-bg-soft border border-ps-border rounded-xl px-3 py-2 text-ps-navy text-xs focus:outline-none focus:border-ps-blue"
                />
                <button
                  type="button"
                  onClick={handleBrowseExportFolder}
                  className="px-3.5 py-2 rounded-xl bg-ps-bg-soft hover:bg-ps-bg border border-ps-border text-ps-navy text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <FolderOpen size={14} className="text-ps-blue" />
                  <span>Pilih Folder</span>
                </button>
              </div>
            </div>

            {/* 3. Jika terdapat nama file yang sama */}
            <div className="space-y-1.5">
              <label htmlFor="export-duplicate-select" className="block text-xs font-semibold text-ps-navy">
                Jika terdapat nama file yang sama
              </label>
              <select
                id="export-duplicate-select"
                value={exportDuplicateStrategy}
                onChange={(e) => setExportDuplicateStrategy(e.target.value as DuplicateStrategy)}
                className="w-full bg-ps-card border border-ps-border rounded-xl px-3 py-2.5 text-ps-navy text-xs focus:outline-none focus:border-ps-blue"
              >
                <option value="skip">Lewati foto yang sudah ada</option>
                <option value="rename">Simpan dengan nama berbeda</option>
              </select>
            </div>

            {/* Progres penyimpanan */}
            {isExportingFolder && folderExportProgress && (
              <div className="p-3.5 rounded-xl bg-ps-bg-soft border border-ps-border space-y-2 text-xs">
                <div className="flex items-center justify-between font-medium text-ps-navy tabular-nums">
                  <span>
                    Menyimpan {folderExportProgress.processed} dari {folderExportProgress.total} foto
                  </span>
                  <span className="font-mono">{folderExportPct}%</span>
                </div>
                <div className="w-full h-2 rounded-full bg-ps-border overflow-hidden">
                  <div
                    className="h-full bg-ps-blue transition-all"
                    style={{ width: `${folderExportPct}%` }}
                  />
                </div>
                <p className="text-[11px] text-ps-muted tabular-nums">
                  {folderExportProgress.copiedCount} berhasil disimpan ·{' '}
                  {folderExportProgress.failedCount} gagal
                </p>
              </div>
            )}

            {folderExportError && (
              <div className="p-3 rounded-xl bg-ps-error-bg border border-ps-error-border text-xs text-ps-error-text">
                {folderExportError}
              </div>
            )}

            {folderExportReport && (
              <div
                className={`p-3.5 rounded-xl border text-xs space-y-2 ${
                  folderExportReport.failedCount > 0
                    ? 'bg-ps-warn-bg border-ps-warn-border text-ps-warn-text'
                    : 'bg-ps-success-bg border-ps-success-border text-ps-success-text'
                }`}
              >
                <p className="font-semibold tabular-nums">
                  {folderExportReport.copiedCount} berhasil disimpan ·{' '}
                  {folderExportReport.skippedCount} dilewati ·{' '}
                  {folderExportReport.failedCount} gagal
                </p>
                <button
                  type="button"
                  onClick={() => handleOpenExplorer(folderExportReport.watchedFolder)}
                  className="inline-flex items-center gap-1.5 font-semibold text-ps-blue hover:underline cursor-pointer"
                >
                  <ExternalLink size={12} />
                  <span>Buka Folder</span>
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            disabled={isExportingFolder || activeExportBatch.length === 0 || !exportFolder.trim()}
            onClick={handleExportToFolder}
            className="w-full py-3 rounded-xl bg-ps-blue hover:bg-ps-blue-hover disabled:opacity-50 text-white text-sm font-semibold flex items-center justify-center gap-2 shadow-sm transition-colors cursor-pointer"
          >
            {isExportingFolder && <Loader2 size={16} className="animate-spin" />}
            <span>Simpan Foto</span>
          </button>
        </section>

        {/* Bagian 2: Kirim ke Lightroom Classic */}
        <section className="lg:col-span-7 ps-card p-6 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-start gap-3 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-ps-bg-soft border border-ps-border text-ps-blue flex items-center justify-center shrink-0">
                <Send size={18} />
              </div>
              <div className="space-y-0.5 min-w-0">
                <h2 className="text-base font-bold text-ps-navy">Kirim ke Lightroom Classic</h2>
                <p className="text-xs text-ps-muted leading-relaxed">
                  Kirim foto pilihanmu langsung ke Adobe Lightroom Classic.
                </p>
              </div>
            </div>

            {isLrConfigured ? (
              <button
                type="button"
                disabled={selectedPhotos.length === 0 || isTransferringLightroom}
                onClick={onRequestSendToLightroom}
                className="px-5 py-2.5 rounded-xl bg-ps-blue hover:bg-ps-blue-hover disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center gap-2 shadow-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {isTransferringLightroom ? (
                  <Loader2 size={15} className="animate-spin" />
                ) : (
                  <Send size={15} />
                )}
                <span>
                  {isTransferringLightroom
                    ? `Mengirim (${lightroomProgress?.processed ?? 0}/${lightroomProgress?.total ?? selectedPhotos.length})...`
                    : 'Kirim Foto ke Lightroom'}
                </span>
              </button>
            ) : (
              <button
                type="button"
                onClick={handleOpenLightroomSetup}
                className="px-5 py-2.5 rounded-xl bg-ps-blue hover:bg-ps-blue-hover text-white text-sm font-semibold inline-flex items-center gap-2 shadow-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Settings size={15} />
                <span>Atur Lightroom</span>
              </button>
            )}
          </div>

          {/* Status Koneksi Sederhana */}
          <div className={`p-3.5 rounded-xl border text-xs flex items-start gap-2.5 ${statusToneClasses}`}>
            {simpleLrStatus.tone === 'ok' ? (
              <CheckCircle2 size={16} className="shrink-0 mt-0.5" />
            ) : simpleLrStatus.tone === 'err' ? (
              <XCircle size={16} className="shrink-0 mt-0.5" />
            ) : (
              <AlertTriangle size={16} className="shrink-0 mt-0.5" />
            )}
            <div className="space-y-0.5 min-w-0">
              <p className="font-semibold">{simpleLrStatus.label}</p>
              {simpleLrStatus.hint && <p className="opacity-90">{simpleLrStatus.hint}</p>}
            </div>
          </div>

          {/* Progres & Hasil Pengiriman ke Lightroom */}
          {isTransferringLightroom && lightroomProgress && (
            <div className="p-3.5 rounded-xl bg-ps-bg-soft border border-ps-blue/40 space-y-2 text-xs">
              <div className="flex justify-between font-medium text-ps-navy tabular-nums">
                <span>
                  Mengirim {lightroomProgress.processed} dari {lightroomProgress.total} foto
                </span>
                <span className="font-mono">{lrPct}%</span>
              </div>
              <div className="w-full h-2 rounded-full bg-ps-border overflow-hidden">
                <div className="h-full bg-ps-blue transition-all" style={{ width: `${lrPct}%` }} />
              </div>
              <p className="text-[11px] text-ps-muted tabular-nums">
                {lightroomProgress.copiedCount} berhasil dikirim ·{' '}
                {lightroomProgress.failedCount} gagal
              </p>
            </div>
          )}

          {lightroomError && (
            <div className="p-3 rounded-xl bg-ps-error-bg border border-ps-error-border text-xs text-ps-error-text flex items-start justify-between gap-2">
              <span>{lightroomError}</span>
              <button
                type="button"
                onClick={onDismissLightroomError}
                aria-label="Tutup pesan error"
                className="cursor-pointer"
              >
                <X size={14} />
              </button>
            </div>
          )}

          {lightroomReport && (
            <div
              className={`p-3.5 rounded-xl border text-xs flex items-start justify-between gap-3 ${
                lightroomReport.failedCount > 0
                  ? 'bg-ps-warn-bg border-ps-warn-border text-ps-warn-text'
                  : 'bg-ps-success-bg border-ps-success-border text-ps-success-text'
              }`}
            >
              <div className="space-y-0.5">
                <p className="font-semibold tabular-nums">
                  {lightroomReport.copiedCount} berhasil dikirim ·{' '}
                  {lightroomReport.skippedCount} dilewati · {lightroomReport.failedCount} gagal
                </p>
                <p className="opacity-90">
                  Foto siap diimpor otomatis oleh Adobe Lightroom Classic.
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => handleOpenExplorer(lightroomReport.watchedFolder)}
                  className="px-2.5 py-1 rounded-lg bg-ps-card border border-ps-border text-ps-navy font-semibold inline-flex items-center gap-1 cursor-pointer"
                >
                  <ExternalLink size={12} />
                  <span>Buka Folder</span>
                </button>
                <button
                  type="button"
                  onClick={onDismissLightroomReport}
                  aria-label="Tutup ringkasan"
                  className="cursor-pointer"
                >
                  <X size={14} />
                </button>
              </div>
            </div>
          )}

          {/* Folder Pengiriman */}
          <div className="space-y-2">
            <label
              htmlFor="lr-watched-folder-input"
              className="block text-xs font-semibold text-ps-navy"
            >
              Folder Pengiriman
            </label>
            <div className="flex flex-wrap sm:flex-nowrap gap-2">
              <input
                ref={watchedInputRef}
                id="lr-watched-folder-input"
                type="text"
                value={lrDraft.watchedFolder}
                onChange={(e) => {
                  setLrFeedback(null);
                  setLrDraft((prev) => ({ ...prev, watchedFolder: e.target.value }));
                }}
                placeholder="Lokasi Watched Folder Lightroom..."
                className="flex-1 min-w-[180px] bg-ps-bg-soft border border-ps-border rounded-xl px-3 py-2 text-ps-navy text-xs focus:outline-none focus:border-ps-blue"
              />
              <button
                type="button"
                onClick={() => handleBrowseLrFolder('watchedFolder')}
                className="px-3.5 py-2 rounded-xl bg-ps-bg-soft hover:bg-ps-bg border border-ps-border text-ps-navy text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 transition-colors cursor-pointer whitespace-nowrap"
              >
                <FolderOpen size={14} className="text-ps-blue" />
                <span>Pilih Folder</span>
              </button>
              <button
                type="button"
                disabled={!lrDraft.watchedFolder.trim()}
                onClick={() => handleOpenExplorer(lrDraft.watchedFolder)}
                className="px-3.5 py-2 rounded-xl bg-ps-bg-soft hover:bg-ps-bg border border-ps-border text-ps-text text-xs font-semibold disabled:opacity-40 inline-flex items-center gap-1.5 shrink-0 transition-colors cursor-pointer whitespace-nowrap"
              >
                <ExternalLink size={14} />
                <span>Buka Folder</span>
              </button>
            </div>
          </div>

          {/* Pengaturan Lightroom */}
          <div className="border-t border-ps-border pt-4 space-y-3">
            <button
              type="button"
              onClick={() => setShowLrSettings((prev) => !prev)}
              aria-expanded={showLrSettings}
              className="w-full flex items-center justify-between text-left text-xs font-semibold text-ps-navy hover:text-ps-blue transition-colors cursor-pointer"
            >
              <span>Pengaturan Lightroom</span>
              {showLrSettings ? (
                <ChevronDown size={15} className="text-ps-muted" />
              ) : (
                <ChevronRight size={15} className="text-ps-muted" />
              )}
            </button>

            {showLrSettings && (
              <div className="space-y-4 pt-1 text-xs">
                <label className="flex items-center justify-between gap-3 p-3 rounded-xl bg-ps-bg-soft border border-ps-border cursor-pointer">
                  <div className="space-y-0.5">
                    <span className="font-semibold text-ps-navy block">
                      Aktifkan pengiriman ke Lightroom Classic
                    </span>
                    <span className="text-ps-muted block">
                      Izinkan pengiriman foto terpilih langsung ke folder pengiriman Lightroom.
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={lrDraft.enabled}
                    onChange={(e) =>
                      setLrDraft((prev) => ({ ...prev, enabled: e.target.checked }))
                    }
                    className="w-4 h-4 accent-ps-blue shrink-0"
                  />
                </label>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="lr-dest-folder-input"
                      className="block font-semibold text-ps-navy"
                    >
                      Folder Tujuan di Lightroom (Opsional)
                    </label>
                    <div className="flex gap-2">
                      <input
                        id="lr-dest-folder-input"
                        type="text"
                        value={lrDraft.destinationFolder}
                        onChange={(e) =>
                          setLrDraft((prev) => ({
                            ...prev,
                            destinationFolder: e.target.value,
                          }))
                        }
                        placeholder="Harus berbeda dari Folder Pengiriman"
                        className="flex-1 min-w-0 bg-ps-bg-soft border border-ps-border rounded-xl px-3 py-2 text-ps-navy text-xs focus:outline-none focus:border-ps-blue"
                      />
                      <button
                        type="button"
                        onClick={() => handleBrowseLrFolder('destinationFolder')}
                        className="px-3 py-2 rounded-xl bg-ps-bg-soft hover:bg-ps-bg border border-ps-border text-ps-navy font-semibold shrink-0 cursor-pointer"
                        title="Pilih Folder"
                      >
                        <FolderOpen size={14} className="text-ps-blue" />
                      </button>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="lr-duplicate-select"
                      className="block font-semibold text-ps-navy"
                    >
                      Jika terdapat nama file yang sama
                    </label>
                    <select
                      id="lr-duplicate-select"
                      value={lrDraft.duplicateStrategy}
                      onChange={(e) =>
                        setLrDraft((prev) => ({
                          ...prev,
                          duplicateStrategy: e.target.value as DuplicateStrategy,
                        }))
                      }
                      className="w-full bg-ps-card border border-ps-border rounded-xl px-3 py-2 text-ps-navy text-xs focus:outline-none focus:border-ps-blue"
                    >
                      <option value="skip">Lewati foto yang sudah ada</option>
                      <option value="rename">Simpan dengan nama berbeda</option>
                    </select>
                  </div>
                </div>

                {lrFeedback && (
                  <p
                    className={`px-3 py-2 rounded-xl border ${
                      lrFeedback.type === 'ok'
                        ? 'bg-ps-success-bg border-ps-success-border text-ps-success-text'
                        : 'bg-ps-error-bg border-ps-error-border text-ps-error-text'
                    }`}
                  >
                    {lrFeedback.text}
                  </p>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <button
                    type="button"
                    disabled={testingLr}
                    onClick={handleTestLr}
                    className="px-4 py-2 rounded-xl bg-ps-bg-soft hover:bg-ps-bg border border-ps-border text-ps-navy font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 transition-colors cursor-pointer"
                  >
                    {testingLr && <Loader2 size={13} className="animate-spin" />}
                    <span>Periksa Folder</span>
                  </button>

                  <button
                    type="button"
                    disabled={savingLr}
                    onClick={handleSaveLr}
                    className="px-4 py-2 rounded-xl bg-ps-blue hover:bg-ps-blue-hover text-white font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 transition-colors cursor-pointer"
                  >
                    {savingLr && <Loader2 size={13} className="animate-spin" />}
                    <span>Simpan Pengaturan</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
