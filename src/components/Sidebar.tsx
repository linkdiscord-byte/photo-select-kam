import {
  CheckCircle2,
  Copy,
  Cpu,
  Eye,
  FolderUp,
  Images,
  LayoutDashboard,
  Send,
  Settings,
  XCircle,
} from 'lucide-react';
import type { ReactNode } from 'react';
import type { PhotoItem, SidebarNavId } from '../types/photo';

interface SidebarProps {
  activeNav: SidebarNavId;
  photos: PhotoItem[];
  isScanning: boolean;
  lightroomConfigured: boolean;
  onNavigate: (nav: SidebarNavId) => void;
}

interface NavItemConfig {
  id: SidebarNavId;
  label: string;
  icon?: ReactNode;
  count?: number;
  accent?: 'blue' | 'green' | 'amber' | 'red';
  live?: boolean;
}

export default function Sidebar({
  activeNav,
  photos,
  isScanning,
  lightroomConfigured,
  onNavigate,
}: SidebarProps) {
  const recommendedCount = photos.filter((p) => p.selectionStatus === 'Recommended').length;
  const reviewCount = photos.filter((p) => p.selectionStatus === 'Review').length;
  const rejectedCount = photos.filter((p) => p.selectionStatus === 'Rejected').length;
  const similarCount = photos.filter((p) => p.duplicateGroup !== null).length;

  const workflowItems: NavItemConfig[] = [
    { id: 'dashboard', label: 'Dashboard', icon: <LayoutDashboard size={16} /> },
    { id: 'import', label: 'Import', icon: <FolderUp size={16} /> },
    {
      id: 'processing',
      label: 'Processing',
      live: isScanning,
    },
  ];

  const catalogItems: NavItemConfig[] = [
    { id: 'library', label: 'Photo Library', icon: <Images size={16} />, count: photos.length },
    {
      id: 'recommended',
      label: 'Recommended',
      icon: <CheckCircle2 size={16} className="text-ps-success" />,
      count: recommendedCount,
    },
    {
      id: 'review',
      label: 'Review',
      icon: <Eye size={16} className="text-ps-warning" />,
      count: reviewCount,
    },
    {
      id: 'rejected',
      label: 'Rejected',
      icon: <XCircle size={16} className="text-ps-error" />,
      count: rejectedCount,
    },
    {
      id: 'similar',
      label: 'Similar Photos',
      icon: <Copy size={16} className="text-ps-blue" />,
      count: similarCount,
    },
  ];

  const systemItems: NavItemConfig[] = [
    {
      id: 'gpu-monitor',
      label: 'Monitor Performa',
      icon: <Cpu size={16} />,
    },
    {
      id: 'lightroom',
      label: 'Lightroom Integration',
      icon: <Send size={16} />,
      accent: lightroomConfigured ? 'green' : undefined,
    },
    { id: 'settings', label: 'Settings', icon: <Settings size={16} /> },
  ];

  const renderGroup = (title: string, items: NavItemConfig[]) => (
    <div className="space-y-1">
      <p className="px-3 text-[11px] font-semibold uppercase tracking-wider text-ps-muted">
        {title}
      </p>
      <div className="space-y-0.5">
        {items.map((item) => {
          const isActive = activeNav === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onNavigate(item.id)}
              className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-[13px] font-medium transition-all ${
                isActive
                  ? 'bg-ps-blue text-white shadow-sm'
                  : 'text-ps-text hover:bg-ps-bg hover:text-ps-navy'
              }`}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                {item.icon && (
                  <span className={isActive ? 'text-white' : 'text-ps-muted'}>{item.icon}</span>
                )}
                <span className="truncate">{item.label}</span>
              </span>

              {item.live && (
                <span
                  className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                    isActive
                      ? 'bg-white/20 text-white'
                      : 'bg-ps-bg text-ps-blue border border-ps-border'
                  }`}
                >
                  ACTIVE
                </span>
              )}

              {typeof item.count === 'number' && (
                <span
                  className={`text-[11px] font-mono tabular-nums px-1.5 py-0.5 rounded-md ${
                    isActive
                      ? 'bg-white/20 text-white'
                      : 'bg-ps-bg-soft text-ps-muted border border-ps-border'
                  }`}
                >
                  {item.count}
                </span>
              )}

              {item.accent === 'green' && (
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    isActive ? 'bg-white' : 'bg-ps-success'
                  }`}
                  title="Configured"
                />
              )}
            </button>
          );
        })}
      </div>
    </div>
  );

  return (
    <aside className="w-[236px] shrink-0 bg-ps-card border-r border-ps-border flex flex-col py-4 px-3 overflow-y-auto">
      <div className="space-y-5">
        {renderGroup('Workflow', workflowItems)}
        {renderGroup('Catalog', catalogItems)}
        {renderGroup('System & Export', systemItems)}
      </div>
    </aside>
  );
}
