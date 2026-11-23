import { Maximize2, Minus, Moon, Settings, Square, Sun, X } from 'lucide-react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { useEffect, useState } from 'react';

interface TopBarProps {
  runningInTauri: boolean;
  resolvedDark: boolean;
  onToggleQuickTheme: () => void;
  onOpenSettings: () => void;
  onGoHome: () => void;
}

export default function TopBar({
  runningInTauri,
  resolvedDark,
  onToggleQuickTheme,
  onOpenSettings,
  onGoHome,
}: TopBarProps) {
  const [isMaximized, setIsMaximized] = useState(false);

  useEffect(() => {
    if (!runningInTauri) return;
    let mounted = true;
    getCurrentWindow()
      .isMaximized()
      .then((m) => {
        if (mounted) setIsMaximized(m);
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, [runningInTauri]);

  const handleMinimize = async () => {
    if (!runningInTauri) return;
    try {
      await getCurrentWindow().minimize();
    } catch (err) {
      console.warn('Window minimize unavailable:', err);
    }
  };

  const handleToggleMaximize = async () => {
    if (!runningInTauri) return;
    try {
      const win = getCurrentWindow();
      await win.toggleMaximize();
      const maximized = await win.isMaximized();
      setIsMaximized(maximized);
    } catch (err) {
      console.warn('Window maximize unavailable:', err);
    }
  };

  const handleClose = async () => {
    if (!runningInTauri) return;
    try {
      await getCurrentWindow().close();
    } catch (err) {
      console.warn('Window close unavailable:', err);
    }
  };

  return (
    <header className="h-14 shrink-0 bg-ps-card border-b border-ps-border px-4 flex items-center justify-between gap-4 select-none transition-colors">
      {/* Brand mark & version */}
      <button
        type="button"
        onClick={onGoHome}
        className="flex items-center gap-3 text-left rounded-lg px-1.5 py-1 hover:bg-ps-bg-soft transition-colors"
      >
        <div className="w-8 h-8 rounded-[10px] bg-ps-blue text-white flex items-center justify-center shadow-sm">
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            className="w-[18px] h-[18px]"
            aria-hidden="true"
          >
            <path d="M4 8V6a2 2 0 0 1 2-2h2" strokeLinecap="round" />
            <path d="M16 4h2a2 2 0 0 1 2 2v2" strokeLinecap="round" />
            <path d="M20 16v2a2 2 0 0 1-2 2h-2" strokeLinecap="round" />
            <path d="M8 20H6a2 2 0 0 1-2-2v-2" strokeLinecap="round" />
            <circle cx="12" cy="12" r="3.5" />
          </svg>
        </div>
        <div className="flex items-baseline gap-2">
          <span className="text-[15px] font-bold tracking-tight text-ps-navy">
            PhotoSelect AI
          </span>
          <span className="text-[11px] font-mono font-medium px-1.5 py-0.5 rounded bg-ps-bg text-ps-blue border border-ps-border">
            v0.1.0
          </span>
        </div>
      </button>

      {/* Theme, Settings & Window Controls */}
      <div className="flex items-center gap-2.5 min-w-0">
        <button
          type="button"
          onClick={onToggleQuickTheme}
          title={resolvedDark ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
          className="p-2 rounded-lg bg-ps-bg-soft hover:bg-ps-bg border border-ps-border text-ps-text hover:text-ps-blue transition-colors"
          aria-label={resolvedDark ? 'Switch to light mode' : 'Switch to dark mode'}
        >
          {resolvedDark ? <Sun size={16} /> : <Moon size={16} />}
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          title="Analysis & Hardware Settings"
          className="p-2 rounded-lg bg-ps-bg-soft hover:bg-ps-bg border border-ps-border text-ps-text hover:text-ps-blue transition-colors"
          aria-label="Open settings"
        >
          <Settings size={16} />
        </button>

        {runningInTauri && (
          <div className="flex items-center gap-1 pl-2 ml-1 border-l border-ps-border">
            <button
              type="button"
              onClick={handleMinimize}
              title="Minimize Window"
              aria-label="Minimize window"
              className="w-7 h-7 rounded-md flex items-center justify-center text-ps-muted hover:bg-ps-bg hover:text-ps-navy transition-colors"
            >
              <Minus size={14} />
            </button>
            <button
              type="button"
              onClick={handleToggleMaximize}
              title={isMaximized ? 'Restore Window' : 'Maximize Window'}
              aria-label={isMaximized ? 'Restore window' : 'Maximize window'}
              className="w-7 h-7 rounded-md flex items-center justify-center text-ps-muted hover:bg-ps-bg hover:text-ps-navy transition-colors"
            >
              {isMaximized ? <Square size={12} /> : <Maximize2 size={13} />}
            </button>
            <button
              type="button"
              onClick={handleClose}
              title="Close Application"
              aria-label="Close application"
              className="w-7 h-7 rounded-md flex items-center justify-center text-ps-muted hover:bg-ps-error hover:text-white transition-colors"
            >
              <X size={14} />
            </button>
          </div>
        )}
      </div>
    </header>
  );
}
