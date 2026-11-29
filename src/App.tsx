import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  AppWindow,
  BarChart3,
  Bell,
  BellOff,
  Clock,
  Cpu,
  Download,
  Globe,
  Layers,
  Maximize2,
  Menu,
  Minus,
  Palette,
  Play,
  Radar,
  Shield,
  ShieldBan,
  ShieldCheck,
  X,
} from 'lucide-react';
import { AlertsView } from './components/AlertsView';
import { AppInspectorDrawer } from './components/AppInspectorDrawer';
import { CompactTrafficBar } from './components/CompactTrafficBar';
import { DesignGalleryModal } from './components/DesignGalleryModal';
import { FirewallView } from './components/FirewallView';
import { GraphView } from './components/GraphView';
import { HardwareView } from './components/HardwareView';
import { PacketInspectorView } from './components/PacketInspectorView';
import { ResizableDesktopWindow } from './components/ResizableDesktopWindow';
import { ScannerView } from './components/ScannerView';
import { ThreatInterventionPopup } from './components/ThreatInterventionPopup';
import { UpdateModal } from './components/UpdateModal';
import { UsageView } from './components/UsageView';
import { WorldMapView } from './components/WorldMapView';
import { useHardwareMonitor } from './engine/useHardwareMonitor';
import { useNetworkMonitor } from './engine/useNetworkMonitor';
import { usePersistentState } from './hooks/usePersistentState';
import { ActiveTab } from './types/network';
import {
  DesignLayoutId,
  DesignThemeId,
  getThemeTokens,
  ViewDensityMode,
} from './types/theme';
import { useTaskbarAlertBadge } from './utils/taskbarBadge';

const NAV_ITEMS: {
  id: ActiveTab;
  label: string;
  breadcrumb: string;
  icon: React.ComponentType<{ className?: string }>;
}[] = [
  { id: 'graph', label: 'Graph', breadcrumb: 'Real-Time Graph', icon: Activity },
  { id: 'map', label: 'Map', breadcrumb: 'World Connection Map', icon: Globe },
  { id: 'scanner', label: 'Devices', breadcrumb: 'Connected Devices & LAN Scanner', icon: Radar },
  { id: 'inspect', label: 'Inspect', breadcrumb: 'Live Stream & DNS Inspector', icon: Layers },
  { id: 'firewall', label: 'Firewall', breadcrumb: 'Host Firewall', icon: Shield },
  { id: 'usage', label: 'Usage', breadcrumb: 'Bandwidth Usage', icon: BarChart3 },
  { id: 'hardware', label: 'Hardware', breadcrumb: 'Hardware Resources', icon: Cpu },
  { id: 'alerts', label: 'Alerts', breadcrumb: 'Security Alerts', icon: Bell },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('graph');
  const [designLayout, setDesignLayout] = useState<DesignLayoutId>(() => {
    try {
      const saved = localStorage.getItem('prismwire_design_layout');
      if (saved === 'horizon' || saved === 'rail' || saved === 'instrument') {
        return saved;
      }
      return 'horizon';
    } catch {
      return 'horizon';
    }
  });
  const [designTheme, setDesignTheme] = useState<DesignThemeId>(() => {
    try {
      const saved = localStorage.getItem('prismwire_design_theme');
      if (saved === 'obsidian' || saved === 'arctic' || saved === 'midnight') {
        return saved;
      }
      return 'obsidian';
    } catch {
      return 'obsidian';
    }
  });
  const [viewDensity, setViewDensity] = usePersistentState<ViewDensityMode>(
    'prismwire_view_density',
    'expanded'
  );
  const [focusFullscreen, setFocusFullscreen] = usePersistentState<boolean>(
    'glassshark_focus_fullscreen_v1',
    false
  );
  const [expandedFullscreen, setExpandedFullscreen] = usePersistentState<boolean>(
    'glassshark_expanded_fullscreen_v1',
    true
  );
  const [isMinimized, setIsMinimized] = useState(false);
  const [designModalOpen, setDesignModalOpen] = useState(false);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [updateBadgeVersion, setUpdateBadgeVersion] = useState<string | null>(null);
  const [snoozeMenuOpen, setSnoozeMenuOpen] = useState(false);
  const snoozeMenuRef = useRef<HTMLDivElement | null>(null);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [focusedAppId, setFocusedAppId] = useState<string | null>(null);
  const [inspectedAppId, setInspectedAppId] = useState<string | null>(null);

  const isNativeElectron =
    typeof window !== 'undefined' && Boolean(window.glasssharkDesktop?.isDesktop);

  const monitor = useNetworkMonitor();
  useTaskbarAlertBadge(monitor.unreadAlertsCount, monitor.isSnoozed);
  const hardware = useHardwareMonitor(
    monitor.apps,
    monitor.currentInBps,
    monitor.currentOutBps,
    monitor.isSnoozed
  );
  const tokens = getThemeTokens(designTheme);

  // Sync Windows 11 taskbar overlay alert badge & tray tooltip when running inside Electron
  useEffect(() => {
    window.glasssharkDesktop?.updateTrayBadge(
      monitor.unreadAlertsCount,
      monitor.isSnoozed
    );
  }, [monitor.unreadAlertsCount, monitor.isSnoozed]);

  // Background GitHub update check on startup in Electron (when repo configured & auto-check enabled)
  useEffect(() => {
    const api = window.glasssharkDesktop;
    if (!api?.isDesktop) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const cfg = await api.getUpdaterConfig();
        if (cancelled || !cfg.repo || !cfg.autoCheckOnStartup) return;
        const res = await api.checkForUpdates();
        if (!cancelled && res.ok && res.updateAvailable && res.latestVersion) {
          setUpdateBadgeVersion(res.latestVersion);
        }
      } catch {
        // Silent background check failure
      }
    }, 8000);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, []);

  // Sync Expanded / Focus view mode with native Electron window size & placement memory
  useEffect(() => {
    const api = window.glasssharkDesktop;
    if (!api || typeof api.windowSetViewMode !== 'function') return;
    api.windowSetViewMode(viewDensity).catch(() => {});
  }, [viewDensity]);

  // Handle Windows 11 system tray menu commands
  useEffect(() => {
    const api = window.glasssharkDesktop;
    if (!api) return;
    return api.onTrayAction((action) => {
      if (action === 'focus') {
        setIsMinimized(false);
        setActiveTab('graph');
        setViewDensity('focus');
      } else if (action === 'show') {
        setIsMinimized(false);
      } else if (action === 'toggle-pause') {
        monitor.setIsPaused((p) => !p);
      } else if (action === 'open-updates') {
        setIsMinimized(false);
        setUpdateModalOpen(true);
      }
    });
  }, [monitor.setIsPaused, setViewDensity]);

  // Close snooze menu on outside click
  useEffect(() => {
    if (!snoozeMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (snoozeMenuRef.current && !snoozeMenuRef.current.contains(e.target as Node)) {
        setSnoozeMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [snoozeMenuOpen]);

  useEffect(() => {
    const root = document.documentElement;
    if (tokens.isDark) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      localStorage.setItem('prismwire_design_theme', designTheme);
      localStorage.setItem('prismwire_design_layout', designLayout);
    } catch {
      // ignore storage errors
    }
  }, [designTheme, designLayout, tokens.isDark]);

  // Escape returns from Compact mode or closes modal/drawer/popup
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (updateModalOpen) {
          setUpdateModalOpen(false);
        } else if (designModalOpen) {
          setDesignModalOpen(false);
        } else if (inspectedAppId) {
          setInspectedAppId(null);
        } else if (monitor.threatPopups.length > 0) {
          monitor.dismissThreatPopup(monitor.threatPopups[0].id);
        } else if (viewDensity === 'compact') {
          setViewDensity('expanded');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [viewDensity, designModalOpen, updateModalOpen, inspectedAppId, monitor]);

  const inspectedApp = inspectedAppId
    ? monitor.apps.find((a) => a.id === inspectedAppId) ?? null
    : null;

  const currentNav = NAV_ITEMS.find((n) => n.id === activeTab) ?? NAV_ITEMS[0];

  const handleToggleLockdown = () => {
    monitor.setFirewallMode(
      monitor.firewallMode === 'block-all' ? 'click-to-block' : 'block-all'
    );
  };

  const handleAddIpRuleFromAction = (ip: string, note: string) => {
    monitor.addCustomRule({
      target: ip,
      targetType: 'ip',
      direction: 'both',
      action: 'block',
      note,
    });
  };

  const handleAddDomainRuleFromAction = (domain: string, note: string) => {
    monitor.addCustomRule({
      target: domain,
      targetType: 'domain',
      direction: 'outbound',
      action: 'block',
      note,
    });
  };

  const handleSelectDensity = (mode: ViewDensityMode) => {
    setViewDensity(mode);
    setIsMinimized(false);
    if (mode === 'focus' && activeTab !== 'graph') {
      setActiveTab('graph');
    }
  };

  const isLockdown = monitor.firewallMode === 'block-all';

  if (viewDensity === 'compact') {
    return (
      <>
        <CompactTrafficBar
          history={monitor.displayHistory}
          currentInBps={monitor.currentInBps}
          currentOutBps={monitor.currentOutBps}
          activeThreatCount={monitor.activeThreatCount}
          firewallMode={monitor.firewallMode}
          isPaused={monitor.isPaused}
          isSnoozed={monitor.isSnoozed}
          snoozeRemainingSec={monitor.snoozeRemainingSec}
          tokens={tokens}
          onSetDensity={handleSelectDensity}
          onTogglePause={() => monitor.setIsPaused((p) => !p)}
          onResumeFromSnooze={monitor.resumeFromSnooze}
          onBlockAllSuspicious={monitor.blockAllSuspicious}
          onToggleLockdown={handleToggleLockdown}
          onOpenDesigns={() => setDesignModalOpen(true)}
        />
        <DesignGalleryModal
          open={designModalOpen}
          activeLayout={designLayout}
          activeTheme={designTheme}
          onSelectLayout={setDesignLayout}
          onSelectTheme={setDesignTheme}
          onClose={() => setDesignModalOpen(false)}
        />
        <ThreatInterventionPopup
          popups={monitor.threatPopups}
          apps={monitor.apps}
          tokens={tokens}
          onKeepBlocked={monitor.confirmThreatBlock}
          onAllowOverride={monitor.overrideAutoBlock}
          onBlockAnomaly={(popupId, appId, alertId) => {
            monitor.setAppFirewallState(appId, 'blocked');
            monitor.confirmThreatBlock(popupId, alertId);
          }}
          onDismiss={monitor.dismissThreatPopup}
          onInspectApp={(id) => {
            setViewDensity('expanded');
            setInspectedAppId(id);
          }}
        />
      </>
    );
  }

  // FOCUS MODE: Standalone resizable & minimizable chart window with top menu bar hidden
  if (viewDensity === 'focus') {
    return (
      <>
        <ResizableDesktopWindow
          storageKey="glassshark_win_focus_v1"
          defaultSize={{ width: 980, height: 560 }}
          minWidth={660}
          minHeight={400}
          isFullscreen={focusFullscreen}
          isMinimized={isMinimized}
          modeLabel="Focus"
          currentInBps={monitor.currentInBps}
          currentOutBps={monitor.currentOutBps}
          unreadAlertsCount={monitor.unreadAlertsCount}
          activeThreatCount={monitor.activeThreatCount}
          tokens={tokens}
          onRestore={() => setIsMinimized(false)}
          onOpenExpanded={() => {
            setIsMinimized(false);
            setViewDensity('expanded');
          }}
        >
          <div
            className={`flex flex-col ${
              focusFullscreen ? `h-screen w-full ${tokens.pageBg}` : 'h-full w-full'
            }`}
          >
            <GraphView
              apps={monitor.apps}
              alerts={monitor.alerts}
              history={monitor.displayHistory}
              firewallMode={monitor.firewallMode}
              isPaused={monitor.isPaused}
              isSnoozed={monitor.isSnoozed}
              pausedBufferedSec={monitor.pausedBufferedSec}
              pausedMissedAlerts={monitor.pausedMissedAlerts}
              tokens={tokens}
              designLayout={designLayout}
              viewDensity="focus"
              currentInBps={monitor.currentInBps}
              currentOutBps={monitor.currentOutBps}
              activeConnections={monitor.activeConnections}
              activeThreatCount={monitor.activeThreatCount}
              unreadAlertsCount={monitor.unreadAlertsCount}
              focusedAppId={focusedAppId}
              onSetFocusedAppId={setFocusedAppId}
              onTogglePause={() => {
                if (monitor.isSnoozed) {
                  monitor.resumeFromSnooze();
                } else {
                  monitor.setIsPaused((p) => !p);
                }
              }}
              onSimulateThreat={() => monitor.simulateThreat()}
              onToggleAppBlock={monitor.toggleAppBlock}
              onTrustApp={monitor.trustApp}
              onToggleHostBlock={monitor.toggleHostBlock}
              onBlockAllSuspicious={monitor.blockAllSuspicious}
              onInspectApp={(id) => setInspectedAppId(id)}
              onAcknowledgeAlert={monitor.acknowledgeAlert}
              onAddIpRule={handleAddIpRuleFromAction}
              onExpandFromFocus={() => {
                setIsMinimized(false);
                setViewDensity('expanded');
              }}
              onOpenAlerts={() => {
                setIsMinimized(false);
                setActiveTab('alerts');
                setViewDensity('expanded');
              }}
              isFocusFullscreen={focusFullscreen}
              onToggleFocusFullscreen={() => {
                if (window.glasssharkDesktop?.isDesktop) {
                  window.glasssharkDesktop.windowToggleFullscreen();
                } else {
                  setFocusFullscreen((v) => !v);
                }
              }}
              onMinimizeFocus={() => {
                if (window.glasssharkDesktop?.isDesktop) {
                  window.glasssharkDesktop.windowMinimize();
                } else {
                  setIsMinimized(true);
                }
              }}
            />
          </div>
        </ResizableDesktopWindow>

        <AppInspectorDrawer
          app={inspectedApp}
          alerts={monitor.alerts}
          isFocusedOnGraph={focusedAppId !== null && focusedAppId === inspectedApp?.id}
          onClose={() => setInspectedAppId(null)}
          onToggleBlock={monitor.toggleAppBlock}
          onTrustApp={monitor.trustApp}
          onUntrustApp={monitor.untrustApp}
          onToggleHostBlock={monitor.toggleHostBlock}
          onFocusOnGraph={(id) => {
            setFocusedAppId(id);
          }}
          onAddIpRule={(ip, appName) =>
            handleAddIpRuleFromAction(ip, `Blocked remote IP for ${appName}`)
          }
        />

        <ThreatInterventionPopup
          popups={monitor.threatPopups}
          apps={monitor.apps}
          tokens={tokens}
          onKeepBlocked={monitor.confirmThreatBlock}
          onAllowOverride={monitor.overrideAutoBlock}
          onBlockAnomaly={(popupId, appId, alertId) => {
            monitor.setAppFirewallState(appId, 'blocked');
            monitor.confirmThreatBlock(popupId, alertId);
          }}
          onDismiss={monitor.dismissThreatPopup}
          onInspectApp={(id) => setInspectedAppId(id)}
        />
      </>
    );
  }

  // Reusable View Mode 3-state control: Expanded | Focus | Compact
  const densityControl = (
    <div
      className={`inline-flex items-center rounded-md p-0.5 ${tokens.segmentedBg}`}
      role="group"
      aria-label="View density mode"
    >
      {(
        [
          { id: 'expanded', label: 'Expanded' },
          { id: 'focus', label: 'Focus' },
          { id: 'compact', label: 'Compact' },
        ] as { id: ViewDensityMode; label: string }[]
      ).map((m) => (
        <button
          key={m.id}
          type="button"
          onClick={() => handleSelectDensity(m.id)}
          className={`rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
            viewDensity === m.id
              ? tokens.segmentedActive
              : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
          }`}
        >
          {m.label}
        </button>
      ))}
    </div>
  );

  const formatSnoozeTime = (sec: number | null) => {
    if (sec === null) return '';
    const hrs = Math.floor(sec / 3600);
    const mins = Math.floor((sec % 3600) / 60);
    const remSec = sec % 60;
    if (hrs > 0) return `${hrs}:${String(mins).padStart(2, '0')}:${String(remSec).padStart(2, '0')}`;
    return `${mins}:${String(remSec).padStart(2, '0')}`;
  };

  // Reusable Action buttons (Density + Snooze + Designs + Lockdown)
  const rightControls = (
    <div className="flex items-center gap-2 shrink-0">
      <div className="hidden sm:block">{densityControl}</div>

      {/* Snooze Monitoring Dropdown / Active Resume Control */}
      <div className="relative" ref={snoozeMenuRef}>
        <button
          type="button"
          onClick={() => setSnoozeMenuOpen((open) => !open)}
          className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
            monitor.isSnoozed
              ? 'border-amber-500/50 bg-amber-500/12 text-amber-700 hover:bg-amber-500/20 dark:text-amber-300'
              : `${tokens.border} hover:bg-slate-100 dark:hover:bg-white/5`
          }`}
          title="Temporarily snooze monitoring and alerts while testing"
          aria-expanded={snoozeMenuOpen}
        >
          <BellOff
            className={`h-3.5 w-3.5 ${
              monitor.isSnoozed ? 'text-amber-500' : 'text-slate-500 dark:text-slate-400'
            }`}
          />
          {monitor.isSnoozed ? (
            <span className="font-mono tabular-nums">
              {monitor.snoozeRemainingSec !== null
                ? `Snoozed ${formatSnoozeTime(monitor.snoozeRemainingSec)}`
                : 'Snoozed'}
            </span>
          ) : (
            <span className="hidden lg:inline">Snooze</span>
          )}
        </button>

        {snoozeMenuOpen && (
          <div
            className={`absolute right-0 mt-2 w-56 rounded-lg border p-1.5 shadow-xl backdrop-blur-md z-50 ${tokens.surface}`}
          >
            <div className={`px-2.5 py-1.5 border-b ${tokens.border}`}>
              <div className="text-xs font-semibold">Snooze Monitoring</div>
              <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                Pause live capture &amp; alert badges while testing
              </div>
            </div>

            {monitor.isSnoozed && (
              <button
                type="button"
                onClick={() => {
                  monitor.resumeFromSnooze();
                  setSnoozeMenuOpen(false);
                }}
                className="mt-1 flex w-full items-center justify-between rounded-md bg-emerald-600/12 px-2.5 py-2 text-xs font-semibold text-emerald-700 hover:bg-emerald-600/20 dark:text-emerald-300"
              >
                <span className="inline-flex items-center gap-1.5">
                  <Play className="h-3.5 w-3.5" />
                  Resume Monitoring Now
                </span>
              </button>
            )}

            <div className="mt-1 space-y-0.5">
              {(
                [
                  { minutes: 15, label: '15 minutes' },
                  { minutes: 30, label: '30 minutes' },
                  { minutes: 60, label: '1 hour' },
                  { minutes: null, label: 'Until I resume' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.label}
                  type="button"
                  onClick={() => {
                    monitor.snoozeMonitoring(opt.minutes);
                    setSnoozeMenuOpen(false);
                  }}
                  className="flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-xs text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/10"
                >
                  <span className="inline-flex items-center gap-2">
                    <Clock className="h-3.5 w-3.5 text-slate-400" />
                    {opt.label}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      <button
        type="button"
        onClick={() => setUpdateModalOpen(true)}
        className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
          updateBadgeVersion
            ? 'border-emerald-500/50 bg-emerald-500/12 text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300'
            : `${tokens.border} hover:bg-slate-100 dark:hover:bg-white/5`
        }`}
        title={
          updateBadgeVersion
            ? `Update v${updateBadgeVersion} available on GitHub`
            : 'Check GitHub for GlassShark updates'
        }
      >
        <Download
          className={`h-3.5 w-3.5 ${
            updateBadgeVersion ? 'text-emerald-500' : 'text-slate-500 dark:text-slate-400'
          }`}
        />
        <span className="hidden xl:inline">
          {updateBadgeVersion ? `Update v${updateBadgeVersion}` : 'Updates'}
        </span>
      </button>

      <button
        type="button"
        onClick={() => setDesignModalOpen(true)}
        className={`inline-flex items-center gap-1.5 rounded-md border ${tokens.border} px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors hover:bg-slate-100 dark:hover:bg-white/5`}
        title="Switch layout design and color theme"
      >
        <Palette className="h-3.5 w-3.5 text-sky-500" />
        <span className="hidden lg:inline">Designs</span>
      </button>

      <button
        type="button"
        onClick={handleToggleLockdown}
        className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
          isLockdown
            ? 'bg-emerald-600 text-white hover:bg-emerald-500'
            : 'bg-red-600 text-white hover:bg-red-500'
        }`}
      >
        {isLockdown ? (
          <>
            <ShieldCheck className="h-3.5 w-3.5" />
            Restore
          </>
        ) : (
          <>
            <ShieldBan className="h-3.5 w-3.5" />
            Block All
          </>
        )}
      </button>

      {/* Desktop Window Controls (Fullscreen / Resizable Window + Minimize to Taskbar) */}
      <div className="hidden md:flex items-center gap-1 pl-0.5">
        <button
          type="button"
          onClick={() => {
            if (window.glasssharkDesktop?.isDesktop) {
              window.glasssharkDesktop.windowToggleFullscreen();
            } else {
              setExpandedFullscreen((v) => !v);
            }
          }}
          className={`rounded-md border ${tokens.border} p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-white transition-colors`}
          title={
            expandedFullscreen
              ? 'Switch to resizable desktop window'
              : 'Expand window to full screen'
          }
          aria-label={
            expandedFullscreen
              ? 'Switch to resizable desktop window'
              : 'Expand window to full screen'
          }
        >
          {expandedFullscreen ? (
            <AppWindow className="h-3.5 w-3.5" />
          ) : (
            <Maximize2 className="h-3.5 w-3.5" />
          )}
        </button>
        <button
          type="button"
          onClick={() => {
            if (window.glasssharkDesktop?.isDesktop) {
              window.glasssharkDesktop.windowMinimize();
            } else {
              setIsMinimized(true);
            }
          }}
          className={`rounded-md border ${tokens.border} p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-white transition-colors`}
          title="Minimize GlassShark to taskbar"
          aria-label="Minimize GlassShark to taskbar"
        >
          <Minus className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );

  const mainViewContent = (
    <>
      {monitor.isSnoozed && (
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/35 bg-amber-500/[0.08] px-4 py-2.5 text-xs">
          <div className="flex items-center gap-2.5">
            <BellOff className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <div>
              <span className="font-semibold text-amber-900 dark:text-amber-200">
                Monitoring snoozed
                {monitor.snoozeRemainingSec !== null
                  ? ` (${formatSnoozeTime(monitor.snoozeRemainingSec)} remaining)`
                  : ' until resumed'}
              </span>
              <span className="ml-2 text-amber-800/80 dark:text-amber-300/80">
                Live telemetry capture and taskbar alert notifications are paused for testing.
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={monitor.resumeFromSnooze}
            className="inline-flex items-center gap-1.5 rounded-md bg-amber-600 px-3 py-1.5 text-xs font-medium text-white whitespace-nowrap hover:bg-amber-500"
          >
            <Play className="h-3.5 w-3.5" />
            Resume Monitoring
          </button>
        </div>
      )}

      {activeTab === 'graph' && (
        <GraphView
          apps={monitor.apps}
          alerts={monitor.alerts}
          history={monitor.displayHistory}
          firewallMode={monitor.firewallMode}
          isPaused={monitor.isPaused}
          isSnoozed={monitor.isSnoozed}
          pausedBufferedSec={monitor.pausedBufferedSec}
          pausedMissedAlerts={monitor.pausedMissedAlerts}
          tokens={tokens}
          designLayout={designLayout}
          viewDensity="expanded"
          currentInBps={monitor.currentInBps}
          currentOutBps={monitor.currentOutBps}
          activeConnections={monitor.activeConnections}
          activeThreatCount={monitor.activeThreatCount}
          focusedAppId={focusedAppId}
          onSetFocusedAppId={setFocusedAppId}
          onTogglePause={() => {
            if (monitor.isSnoozed) {
              monitor.resumeFromSnooze();
            } else {
              monitor.setIsPaused((p) => !p);
            }
          }}
          onSimulateThreat={() => monitor.simulateThreat()}
          onToggleAppBlock={monitor.toggleAppBlock}
          onTrustApp={monitor.trustApp}
          onToggleHostBlock={monitor.toggleHostBlock}
          onBlockAllSuspicious={monitor.blockAllSuspicious}
          onInspectApp={(id) => setInspectedAppId(id)}
          onAcknowledgeAlert={monitor.acknowledgeAlert}
          onAddIpRule={handleAddIpRuleFromAction}
        />
      )}

      {activeTab === 'map' && (
        <WorldMapView
          apps={monitor.apps}
          isPaused={monitor.isPaused}
          tokens={tokens}
          onTogglePause={() => monitor.setIsPaused((p) => !p)}
          onToggleAppBlock={monitor.toggleAppBlock}
          onToggleHostBlock={monitor.toggleHostBlock}
          onAddIpRule={handleAddIpRuleFromAction}
          onInspectApp={(id) => setInspectedAppId(id)}
          onSimulateThreat={() => monitor.simulateThreat()}
        />
      )}

      {activeTab === 'firewall' && (
        <FirewallView
          apps={monitor.apps}
          customRules={monitor.customRules}
          firewallMode={monitor.firewallMode}
          pendingApps={monitor.pendingApps}
          activeThreatCount={monitor.activeThreatCount}
          threatPolicy={monitor.threatPolicy}
          onUpdateThreatPolicy={monitor.updateThreatPolicy}
          onSimulateTierThreat={(tier) => monitor.simulateThreat(tier)}
          onSetFirewallMode={monitor.setFirewallMode}
          onSetAppState={monitor.setAppFirewallState}
          onToggleAppBlock={monitor.toggleAppBlock}
          onTrustApp={monitor.trustApp}
          onUntrustApp={monitor.untrustApp}
          onBlockAllSuspicious={monitor.blockAllSuspicious}
          onAddCustomRule={monitor.addCustomRule}
          onRemoveCustomRule={monitor.removeCustomRule}
          onInspectApp={(id) => setInspectedAppId(id)}
          isWindowsDesktop={monitor.isWindowsDesktop}
          isAdmin={monitor.isAdmin}
          desktopError={monitor.desktopError}
          onRelaunchAsAdmin={monitor.relaunchAsAdmin}
          onClearDesktopError={monitor.clearDesktopError}
        />
      )}

      {activeTab === 'usage' && (
        <UsageView
          apps={monitor.apps}
          onInspectApp={(id) => setInspectedAppId(id)}
        />
      )}

      {activeTab === 'scanner' && (
        <ScannerView
          devices={monitor.devices}
          customRules={monitor.customRules}
          isScanningLan={monitor.isScanningLan}
          tokens={tokens}
          onScanLan={monitor.scanNetwork}
          onToggleDeviceTrust={monitor.toggleDeviceTrust}
          onToggleDeviceBlock={monitor.toggleDeviceBlock}
          onToggleDestinationBlock={monitor.toggleLanDestinationBlock}
          onRenameDevice={monitor.renameDevice}
          onSetDeviceType={monitor.setDeviceType}
          onBlockIpInFirewall={handleAddIpRuleFromAction}
        />
      )}

      {activeTab === 'inspect' && (
        <PacketInspectorView
          frames={monitor.displayCapturedFrames}
          dnsQueries={monitor.dnsQueries}
          apps={monitor.apps}
          isPaused={monitor.isPaused}
          tokens={tokens}
          onTogglePause={() => monitor.setIsPaused((p) => !p)}
          onClearFrames={monitor.clearCapturedFrames}
          onToggleAppBlock={monitor.toggleAppBlock}
          onAddIpRule={handleAddIpRuleFromAction}
          onAddDomainRule={handleAddDomainRuleFromAction}
          onInspectApp={(id) => setInspectedAppId(id)}
          onSimulateThreat={() => monitor.simulateThreat()}
        />
      )}

      {activeTab === 'hardware' && (
        <HardwareView
          hardware={hardware}
          currentInBps={monitor.currentInBps}
          currentOutBps={monitor.currentOutBps}
          tokens={tokens}
          onInspectApp={(id) => setInspectedAppId(id)}
        />
      )}

      {activeTab === 'alerts' && (
        <AlertsView
          alerts={monitor.alerts}
          apps={monitor.apps}
          retentionDays={monitor.alertRetentionDays}
          onSetRetentionDays={monitor.setAlertRetentionDays}
          onAcknowledge={monitor.acknowledgeAlert}
          onAcknowledgeAll={monitor.acknowledgeAllAlerts}
          onDismiss={monitor.dismissAlert}
          onBlockApp={(appId) => monitor.setAppFirewallState(appId, 'blocked')}
          onAddIpRule={handleAddIpRuleFromAction}
          onInspectApp={(id) => setInspectedAppId(id)}
          onSimulateThreat={() => monitor.simulateThreat()}
        />
      )}
    </>
  );

  // Mobile navigation drawer (shared across all 3 layouts)
  const mobileDrawer = mobileNavOpen ? (
    <div
      className="fixed inset-0 z-50 flex md:hidden bg-slate-950/55 backdrop-blur-xs"
      onClick={() => setMobileNavOpen(false)}
    >
      <div
        className={`flex w-64 flex-col border-r ${tokens.surface}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className={`flex h-14 items-center justify-between px-4 border-b ${tokens.border}`}>
          <span className="text-base font-bold tracking-tight">GlassShark</span>
          <button
            type="button"
            onClick={() => setMobileNavOpen(false)}
            className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-white/10"
            aria-label="Close navigation menu"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <nav className="flex-1 p-3 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActiveTab(item.id);
                  setMobileNavOpen(false);
                }}
                className={`flex w-full items-center justify-between rounded-md px-3 py-2.5 text-sm font-medium ${
                  active ? tokens.segmentedActive : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="h-4 w-4" />
                  {item.label}
                </span>
                {item.id === 'alerts' && monitor.unreadAlertsCount > 0 && (
                  <span className="font-mono text-xs font-semibold text-red-500">
                    {monitor.unreadAlertsCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
        <div className={`border-t ${tokens.border} p-3`}>
          {densityControl}
        </div>
      </div>
    </div>
  ) : null;

  return (
    <>
      <ResizableDesktopWindow
        storageKey="glassshark_win_expanded_v1"
        defaultSize={{ width: 1240, height: 800 }}
        minWidth={780}
        minHeight={520}
        isFullscreen={expandedFullscreen}
        isMinimized={isMinimized}
        modeLabel="Expanded"
        currentInBps={monitor.currentInBps}
        currentOutBps={monitor.currentOutBps}
        unreadAlertsCount={monitor.unreadAlertsCount}
        activeThreatCount={monitor.activeThreatCount}
        tokens={tokens}
        onRestore={() => setIsMinimized(false)}
      >
        <div
          className={`transition-colors duration-200 ${tokens.pageBg} ${
            expandedFullscreen && !isNativeElectron
              ? 'min-h-screen'
              : 'flex-1 min-h-0 overflow-y-auto'
          }`}
        >
          {/* LAYOUT 2: COMMAND RAIL (Left Vertical Glass Rail + Cockpit Main) */}
          {designLayout === 'rail' ? (
            <div
              className={`flex ${
                expandedFullscreen && !isNativeElectron ? 'min-h-screen' : 'min-h-full'
              }`}
            >
              <aside
                className={`hidden md:flex md:w-56 md:flex-col shrink-0 border-r ${
                  expandedFullscreen && !isNativeElectron
                    ? 'md:fixed md:inset-y-0'
                    : 'sticky top-0 self-start h-full'
                } ${tokens.railBg}`}
              >
            <div className={`flex h-14 items-center px-5 border-b ${tokens.border}`}>
              <button
                type="button"
                onClick={() => setActiveTab('graph')}
                className="text-base font-bold tracking-tight whitespace-nowrap"
              >
                GlassShark
              </button>
            </div>

            <nav className="flex-1 px-3 py-4 space-y-1" aria-label="Primary navigation">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                const count =
                  item.id === 'alerts' && monitor.unreadAlertsCount > 0
                    ? monitor.unreadAlertsCount
                    : item.id === 'firewall' && monitor.blockedCount > 0
                      ? monitor.blockedCount
                      : null;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setActiveTab(item.id)}
                    className={`flex w-full items-center justify-between rounded-md px-3 py-2 text-sm font-medium whitespace-nowrap transition-colors ${
                      active
                        ? tokens.segmentedActive
                        : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                    }`}
                  >
                    <span className="flex items-center gap-2.5">
                      <Icon
                        className={`h-4 w-4 ${
                          active ? 'text-sky-500' : 'text-slate-400 dark:text-slate-500'
                        }`}
                      />
                      {item.label}
                    </span>
                    {count !== null && (
                      <span
                        className={`font-mono text-xs tabular-nums ${
                          item.id === 'alerts'
                            ? 'font-semibold text-red-500'
                            : 'text-slate-400 dark:text-slate-500'
                        }`}
                      >
                        {count}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>

            <div className={`border-t ${tokens.border} p-4 text-xs text-slate-500 dark:text-slate-400`}>
              <div className="font-medium text-slate-700 dark:text-slate-300">
                Firewall Posture
              </div>
              <div className="mt-0.5">
                {monitor.firewallMode === 'block-all'
                  ? 'Block All Lockdown'
                  : monitor.firewallMode === 'ask-to-connect'
                    ? 'Ask to Connect'
                    : 'Click to Block'}
              </div>
            </div>
          </aside>

          <div
            className={`flex flex-1 flex-col min-w-0 ${
              expandedFullscreen && !isNativeElectron ? 'md:pl-56' : ''
            }`}
          >
            <header className={`sticky top-0 z-30 border-b ${tokens.headerBg}`}>
              <div className="flex h-14 w-full items-center justify-between gap-4 px-4 sm:px-6">
                <div className="flex items-center gap-3 min-w-0">
                  <button
                    type="button"
                    onClick={() => setMobileNavOpen(true)}
                    className="md:hidden rounded-md p-1.5 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-white/10"
                    aria-label="Open navigation menu"
                  >
                    <Menu className="h-5 w-5" />
                  </button>
                  <h1 className="text-sm font-semibold truncate">{currentNav.breadcrumb}</h1>
                </div>
                {rightControls}
              </div>
            </header>

            <main className="w-full flex-1 px-4 py-5 sm:px-6">
              {mainViewContent}
            </main>
          </div>
        </div>
      ) : designLayout === 'instrument' ? (
        /* LAYOUT 3: INSTRUMENT DECK (Top-Center Pill Deck between Title & View Selectors + Open Hairline Canvas) */
        <div
          className={`flex flex-col ${
            expandedFullscreen && !isNativeElectron ? 'min-h-screen' : 'min-h-full'
          }`}
        >
          <header className={`sticky top-0 z-30 border-b ${tokens.headerBg}`}>
            <div className="flex h-16 w-full items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
              <div className="flex items-center gap-3 shrink-0">
                <button
                  type="button"
                  onClick={() => setMobileNavOpen(true)}
                  className="md:hidden rounded-md p-1.5 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-white/10"
                  aria-label="Open navigation menu"
                >
                  <Menu className="h-5 w-5" />
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('graph')}
                  className="text-base font-bold tracking-tight whitespace-nowrap shrink-0"
                >
                  GlassShark
                </button>
              </div>

              {/* Instrument Deck centered in the top bar between Title and View Selectors */}
              <nav
                className={`hidden md:flex items-center gap-0.5 rounded-full border px-1.5 py-1 ${tokens.dockBg}`}
                aria-label="Primary deck navigation"
              >
                {NAV_ITEMS.map((item) => {
                  const Icon = item.icon;
                  const active = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setActiveTab(item.id)}
                      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                        active
                          ? 'bg-sky-500 text-white shadow-xs'
                          : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                      }`}
                    >
                      <Icon className="hidden xl:block h-3.5 w-3.5" />
                      <span>{item.label}</span>
                      {item.id === 'alerts' && monitor.unreadAlertsCount > 0 && (
                        <span
                          className={`font-mono text-[11px] font-semibold tabular-nums ${
                            active ? 'text-white' : 'text-red-500'
                          }`}
                        >
                          {monitor.unreadAlertsCount}
                        </span>
                      )}
                    </button>
                  );
                })}
              </nav>

              {rightControls}
            </div>
          </header>

          <main className="w-full flex-1 px-4 py-5 sm:px-6 lg:px-8">
            {mainViewContent}
          </main>
        </div>
      ) : (
        /* LAYOUT 1: HORIZON GLASS (Classic GlassWire Horizontal Top Tab Bar) */
        <div
          className={`flex flex-col ${
            expandedFullscreen && !isNativeElectron ? 'min-h-screen' : 'min-h-full'
          }`}
        >
          <header className={`sticky top-0 z-30 border-b ${tokens.headerBg}`}>
            <div className="flex h-14 w-full items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
              <div className="flex items-center gap-3 shrink-0">
                <button
                  type="button"
                  onClick={() => setMobileNavOpen(true)}
                  className="md:hidden rounded-md p-1.5 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-white/10"
                  aria-label="Open navigation menu"
                >
                  <Menu className="h-5 w-5" />
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('graph')}
                  className="text-base font-bold tracking-tight whitespace-nowrap shrink-0"
                >
                  GlassShark
                </button>
              </div>

              <nav
                className="hidden md:flex h-full items-center gap-4 xl:gap-6"
                aria-label="Primary navigation"
              >
                {NAV_ITEMS.map((item) => {
                  const active = activeTab === item.id;
                  const badgeCount =
                    item.id === 'alerts' && monitor.unreadAlertsCount > 0
                      ? monitor.unreadAlertsCount
                      : null;

                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setActiveTab(item.id)}
                      className={`relative flex h-full items-center gap-1.5 text-sm font-medium whitespace-nowrap shrink-0 transition-colors ${
                        active
                          ? 'text-slate-900 dark:text-white'
                          : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                      }`}
                    >
                      <span>{item.label}</span>
                      {badgeCount !== null && (
                        <span className="font-mono text-xs font-semibold text-red-600 tabular-nums dark:text-red-400">
                          {badgeCount}
                        </span>
                      )}
                      {active && (
                        <span className="absolute inset-x-0 bottom-0 h-0.5 bg-sky-500" />
                      )}
                    </button>
                  );
                })}
              </nav>

              {rightControls}
            </div>
          </header>

          <main className="w-full flex-1 px-4 py-5 sm:px-6 lg:px-8">
            {mainViewContent}
          </main>
        </div>
      )}
        </div>
      </ResizableDesktopWindow>

      {mobileDrawer}

      <AppInspectorDrawer
        app={inspectedApp}
        alerts={monitor.alerts}
        isFocusedOnGraph={focusedAppId !== null && focusedAppId === inspectedApp?.id}
        onClose={() => setInspectedAppId(null)}
        onToggleBlock={monitor.toggleAppBlock}
        onTrustApp={monitor.trustApp}
        onUntrustApp={monitor.untrustApp}
        onToggleHostBlock={monitor.toggleHostBlock}
        onFocusOnGraph={(id) => {
          setFocusedAppId(id);
          if (id) setActiveTab('graph');
        }}
        onAddIpRule={(ip, appName) =>
          handleAddIpRuleFromAction(ip, `Blocked remote IP for ${appName}`)
        }
      />

      <DesignGalleryModal
        open={designModalOpen}
        activeLayout={designLayout}
        activeTheme={designTheme}
        onSelectLayout={setDesignLayout}
        onSelectTheme={setDesignTheme}
        onClose={() => setDesignModalOpen(false)}
      />

      <UpdateModal
        open={updateModalOpen}
        onClose={() => setUpdateModalOpen(false)}
        onUpdateAvailabilityChange={(available, latestVersion) => {
          setUpdateBadgeVersion(available && latestVersion ? latestVersion : null);
        }}
      />

      <ThreatInterventionPopup
        popups={monitor.threatPopups}
        apps={monitor.apps}
        tokens={tokens}
        onKeepBlocked={monitor.confirmThreatBlock}
        onAllowOverride={monitor.overrideAutoBlock}
        onBlockAnomaly={(popupId, appId, alertId) => {
          monitor.setAppFirewallState(appId, 'blocked');
          monitor.confirmThreatBlock(popupId, alertId);
        }}
        onDismiss={monitor.dismissThreatPopup}
        onInspectApp={(id) => setInspectedAppId(id)}
      />
    </>
  );
}
