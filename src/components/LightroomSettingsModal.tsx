import { useEffect, useState } from 'react';
import {
  X,
  FolderOpen,
  ExternalLink,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Loader2,
  Save,
  PlugZap,
} from 'lucide-react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import type {
  DuplicateStrategy,
  LightroomConfig,
  LightroomConnectionReport,
} from '../types/lightroom';

interface LightroomSettingsModalProps {
  config: LightroomConfig;
  onClose: () => void;
  onSaved: (config: LightroomConfig, report: LightroomConnectionReport | null) => void;
}

export default function LightroomSettingsModal({
  config,
  onClose,
  onSaved,
}: LightroomSettingsModalProps) {
  const [draft, setDraft] = useState<LightroomConfig>(config);
  const [report, setReport] = useState<LightroomConnectionReport | null>(null);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const runningInTauri =
    isTauri() ||
    (typeof window !== 'undefined' &&
      ('__TAURI_INTERNALS__' in window || '__TAURI__' in window));

  useEffect(() => {
    setDraft(config);
  }, [config]);

  const handleBrowse = async (field: 'watchedFolder' | 'destinationFolder') => {
    setFeedback(null);
    if (!runningInTauri) {
      setFeedback({ type: 'err', text: 'Folder browser requires the Windows desktop app.' });
      return;
    }

    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title:
          field === 'watchedFolder'
            ? 'Select Lightroom Auto Import Watched Folder'
            : 'Select Lightroom Destination Folder (Informational)',
      });
      if (typeof selected === 'string') {
        setDraft((prev) => ({ ...prev, [field]: selected }));
      }
    } catch (e) {
      setFeedback({ type: 'err', text: e instanceof Error ? e.message : String(e) });
    }
  };

  const handleTestFolder = async () => {
    setFeedback(null);
    if (!runningInTauri) {
      setFeedback({ type: 'err', text: 'Folder check requires the Windows desktop app.' });
      return;
    }

    setTesting(true);
    try {
      const res = await invoke<LightroomConnectionReport>('test_lightroom_connection', {
        config: draft,
      });
      setReport(res);
    } catch (e) {
      setFeedback({ type: 'err', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setTesting(false);
    }
  };

  const handleOpenExplorer = async () => {
    if (!runningInTauri || !draft.watchedFolder.trim()) return;
    setFeedback(null);
    try {
      await invoke('open_folder_in_explorer', { folderPath: draft.watchedFolder });
    } catch (e) {
      setFeedback({ type: 'err', text: e instanceof Error ? e.message : String(e) });
    }
  };

  const handleSave = async () => {
    setFeedback(null);
    if (!runningInTauri) {
      setFeedback({ type: 'err', text: 'Saving settings requires the Windows desktop app.' });
      return;
    }

    setSaving(true);
    try {
      const saved = await invoke<LightroomConfig>('save_lightroom_config', { config: draft });
      const latestReport = await invoke<LightroomConnectionReport>('test_lightroom_connection', {
        config: saved,
      });
      setReport(latestReport);
      setFeedback({ type: 'ok', text: 'Lightroom Auto Import settings saved.' });
      onSaved(saved, latestReport);
    } catch (e) {
      setFeedback({ type: 'err', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setSaving(false);
    }
  };

  const statusTone =
    !report
      ? 'border-neutral-800 bg-neutral-900 text-neutral-300'
      : report.status === 'Lightroom Auto Import configured' ||
          report.status === 'Watched folder available'
        ? 'border-emerald-500/40 bg-emerald-950/30 text-emerald-300'
        : report.status === 'Lightroom not detected'
          ? 'border-amber-500/40 bg-amber-950/30 text-amber-300'
          : 'border-red-500/40 bg-red-950/30 text-red-300';

  return (
    <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
      <div className="w-full max-w-2xl bg-neutral-950 border border-neutral-800 rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        <div className="flex items-center justify-between px-5 py-4 border-b border-neutral-800 bg-neutral-900">
          <div>
            <h2 className="text-base font-semibold text-neutral-100">
              Adobe Lightroom Classic Integration
            </h2>
            <p className="text-xs text-neutral-400">
              Configure Auto Import Watched Folder for original JPEG &amp; CR2 transfer
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded hover:bg-neutral-800 text-neutral-400 hover:text-neutral-100"
            aria-label="Close Lightroom settings"
          >
            <X size={18} />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-5 text-xs">
          <label className="flex items-center justify-between p-3 rounded-lg bg-neutral-900 border border-neutral-800 cursor-pointer">
            <div>
              <span className="font-medium text-neutral-100 block">
                Enable Lightroom Integration
              </span>
              <span className="text-neutral-400">
                Allow sending selected original photos directly to Lightroom Watched Folder
              </span>
            </div>
            <input
              type="checkbox"
              checked={draft.enabled}
              onChange={(e) => setDraft((prev) => ({ ...prev, enabled: e.target.checked }))}
              className="w-4 h-4 accent-blue-600"
            />
          </label>

          <div className="space-y-1.5">
            <label className="block font-medium text-neutral-200">
              Watched Folder Path (Required)
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={draft.watchedFolder}
                onChange={(e) =>
                  setDraft((prev) => ({ ...prev, watchedFolder: e.target.value }))
                }
                placeholder="e.g. D:\Lightroom-AutoImport-Watched"
                className="flex-1 bg-neutral-900 border border-neutral-800 rounded px-3 py-2 text-neutral-100 font-mono text-xs focus:outline-none focus:border-blue-500"
              />
              <button
                type="button"
                onClick={() => handleBrowse('watchedFolder')}
                className="px-3 py-2 rounded bg-neutral-800 hover:bg-neutral-700 text-neutral-100 flex items-center gap-1.5 shrink-0"
              >
                <FolderOpen size={14} />
                Browse Folder
              </button>
              <button
                type="button"
                onClick={handleOpenExplorer}
                disabled={!draft.watchedFolder.trim()}
                title="Open watched folder in Windows Explorer"
                className="px-3 py-2 rounded bg-neutral-800 hover:bg-neutral-700 text-neutral-200 disabled:opacity-40 flex items-center gap-1.5 shrink-0"
              >
                <ExternalLink size={14} />
                Open
              </button>
            </div>
            <p className="text-[11px] text-neutral-400">
              PhotoSelect AI copies selected original files here. Lightroom Classic automatically
              moves &amp; imports them from this folder.
            </p>
          </div>

          <div className="space-y-1.5">
            <label className="block font-medium text-neutral-200">
              Lightroom Destination Folder (Informational)
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={draft.destinationFolder}
                onChange={(e) =>
                  setDraft((prev) => ({ ...prev, destinationFolder: e.target.value }))
                }
                placeholder="e.g. D:\Lightroom-Catalog-Photos (must differ from Watched Folder)"
                className="flex-1 bg-neutral-900 border border-neutral-800 rounded px-3 py-2 text-neutral-100 font-mono text-xs focus:outline-none focus:border-blue-500"
              />
              <button
                type="button"
                onClick={() => handleBrowse('destinationFolder')}
                className="px-3 py-2 rounded bg-neutral-800 hover:bg-neutral-700 text-neutral-100 flex items-center gap-1.5 shrink-0"
              >
                <FolderOpen size={14} />
                Browse
              </button>
            </div>
            <p className="text-[11px] text-neutral-400">
              Must be a different folder from the Watched Folder above. Used to verify there is no
              folder conflict.
            </p>
          </div>

          <div className="space-y-1.5">
            <label className="block font-medium text-neutral-200">Duplicate Filename Policy</label>
            <select
              value={draft.duplicateStrategy}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  duplicateStrategy: e.target.value as DuplicateStrategy,
                }))
              }
              className="w-full bg-neutral-900 border border-neutral-800 rounded px-3 py-2 text-neutral-100 text-xs"
            >
              <option value="skip">
                Skip if filename already exists in Watched Folder (Recommended)
              </option>
              <option value="rename">
                Auto-rename colliding filename (e.g. IMG_0001_1.CR2)
              </option>
            </select>
          </div>

          {report && (
            <div className={`p-3 rounded-lg border space-y-1.5 ${statusTone}`}>
              <div className="flex items-center justify-between font-medium">
                <span className="flex items-center gap-1.5">
                  {report.status === 'Lightroom Auto Import configured' ||
                  report.status === 'Watched folder available' ? (
                    <CheckCircle2 size={15} />
                  ) : report.status === 'Lightroom not detected' ? (
                    <AlertTriangle size={15} />
                  ) : (
                    <XCircle size={15} />
                  )}
                  Connection Status: {report.status}
                </span>
                {report.lightroomRunning !== null && (
                  <span className="text-[11px] font-mono">
                    {report.lightroomRunning ? 'Lightroom.exe running' : 'Lightroom.exe closed'}
                  </span>
                )}
              </div>
              <p className="text-[11px] opacity-90">{report.message}</p>
            </div>
          )}

          {feedback && (
            <p
              className={`text-xs px-3 py-2 rounded border ${
                feedback.type === 'ok'
                  ? 'bg-emerald-950/40 border-emerald-700 text-emerald-300'
                  : 'bg-red-950/40 border-red-700 text-red-300'
              }`}
            >
              {feedback.text}
            </p>
          )}

          <div className="p-3.5 rounded-lg bg-neutral-900/70 border border-neutral-800 space-y-1.5 text-neutral-300">
            <h3 className="font-semibold text-neutral-100">
              How to Configure Adobe Lightroom Classic Auto Import (One-Time Setup)
            </h3>
            <ol className="list-decimal list-inside space-y-1 text-[11px] text-neutral-400">
              <li>Create an empty folder on disk (the Watched Folder configured above).</li>
              <li>
                In Adobe Lightroom Classic, open{' '}
                <span className="text-neutral-200 font-medium">
                  File &gt; Auto Import &gt; Auto Import Settings...
                </span>
              </li>
              <li>
                Check <span className="text-neutral-200 font-medium">Enable Auto Import</span>.
              </li>
              <li>
                Set <span className="text-neutral-200 font-medium">Watched Folder</span> to that
                empty folder, and set{' '}
                <span className="text-neutral-200 font-medium">Destination</span> to a different
                storage folder.
              </li>
              <li>
                Ensure <span className="text-neutral-200 font-medium">File &gt; Auto Import &gt; Enable Auto Import</span>{' '}
                is checked in Lightroom Classic before or after sending photos.
              </li>
            </ol>
          </div>
        </div>

        <div className="px-5 py-3.5 border-t border-neutral-800 bg-neutral-900 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={handleTestFolder}
            disabled={testing}
            className="px-3.5 py-2 rounded bg-neutral-800 hover:bg-neutral-700 text-neutral-100 text-xs flex items-center gap-1.5 disabled:opacity-50"
          >
            {testing ? <Loader2 size={14} className="animate-spin" /> : <PlugZap size={14} />}
            Test Folder
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded bg-neutral-800 hover:bg-neutral-700 text-neutral-300 text-xs"
            >
              Close
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className="px-4 py-2 rounded bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium flex items-center gap-1.5 disabled:opacity-50"
            >
              {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
              Save Settings
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
