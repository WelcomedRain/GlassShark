import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  BookOpen,
  AppWindow,
  BarChart3,
  Bell,
  BellOff,
  ChevronRight,
  Clock,
  Cpu,
  Download,
  Expand,
  Gauge,
  Globe,
  Info,
  Layers,
  LayoutDashboard,
  Maximize2,
  Menu,
  Minus,
  Palette,
  Play,
  Radar,
  Router,
  Settings,
  Shield,
  Sparkles,
  X,
  Zap,
} from 'lucide-react';
import { AboutModal, RouterSyncProvider } from './components/AboutModal';
import { HelpModal } from './components/HelpModal';
import { PageLegend } from './components/PageLegend';
import { AiSettingsModal } from './components/AiSettingsModal';
import { AlertsView } from './components/AlertsView';
import { AppInspectorDrawer } from './components/AppInspectorDrawer';
import { CompactTrafficBar } from './components/CompactTrafficBar';
import { DashboardWidgetId, DashboardWorkspace } from './components/DashboardWorkspace';
import { DesignGalleryModal } from './components/DesignGalleryModal';
import { DesktopSetupModal } from './components/DesktopSetupModal';
import { EeroConnectModal } from './components/EeroConnectModal';
import { FirewallView } from './components/FirewallView';
import { GraphView } from './components/GraphView';
import { HardwareView } from './components/HardwareView';
import { LanActivityMapView } from './components/LanActivityMapView';
import { LanOffIcon, LanOnIcon } from './components/LanPauseIcons';
import { PacketInspectorView } from './components/PacketInspectorView';
import { ResizableDesktopWindow } from './components/ResizableDesktopWindow';
import { ScannerView } from './components/ScannerView';
import { PerformanceView } from './components/PerformanceView';
import { SpeedTestView } from './components/SpeedTestView';
import { ThreatInterventionPopup } from './components/ThreatInterventionPopup';
import { UpdateModal } from './components/UpdateModal';
import { UpdatePromptModal } from './components/UpdatePromptModal';
import type { UpdateStatusEvent } from './types/desktop';
import { UsageView } from './components/UsageView';
import { WorldMapView } from './components/WorldMapView';
import { useHardwareMonitor } from './engine/useHardwareMonitor';
import { useNetworkMonitor } from './engine/useNetworkMonitor';
import { useDecisionNotes } from './engine/useDecisionNotes';
import { usePersistentState } from './hooks/usePersistentState';
import { ActiveTab } from './types/network';
import type { AiAnalystConfig } from './types/desktop';
import {
  DESIGN_LAYOUTS,
  DESIGN_THEMES,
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
  { id: 'performance', label: 'Performance', breadcrumb: 'Performance Diagnostic', icon: Gauge },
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
      return 'arctic';
    } catch {
      return 'arctic';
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
  const [aboutModalOpen, setAboutModalOpen] = useState(false);
  const [helpModalOpen, setHelpModalOpen] = useState(false);
  const [helpFocusTab, setHelpFocusTab] = useState<ActiveTab | null>(null);
  const [aiSettingsModalOpen, setAiSettingsModalOpen] = useState(false);
  const [desktopSetupModalOpen, setDesktopSetupModalOpen] = useState(false);
  const [desktopSetupFirstLaunch, setDesktopSetupFirstLaunch] = useState(false);
  const [aiConfig, setAiConfig] = useState<AiAnalystConfig | null>(null);
  const [routerSyncModalOpen, setRouterSyncModalOpen] = useState(false);
  const [routerProvider, setRouterProvider] = usePersistentState<RouterSyncProvider>(
    'glassshark_router_provider_v1',
    'none'
  );
  const autoSelectedEeroRef = useRef(false);
  const [currentAppVersion, setCurrentAppVersion] = useState('1.0.25');

  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.glasssharkDesktop : undefined;
    if (!api?.isDesktop || typeof api.aiGetConfig !== 'function') return;
    api
      .aiGetConfig()
      .then((cfg) => setAiConfig(cfg))
      .catch(() => {});

    // On first launch on Windows desktop, offer to create a Desktop shortcut & show Pin-to-Taskbar tip
    try {
      const seenKey = 'glassshark_desktop_setup_seen_v1';
      if (!localStorage.getItem(seenKey) && typeof api.getDesktopIntegrationStatus === 'function') {
        api
          .getDesktopIntegrationStatus()
          .then((st) => {
            if (!st.hasDesktopShortcut) {
              setDesktopSetupFirstLaunch(true);
              setDesktopSetupModalOpen(true);
            } else {
              localStorage.setItem(seenKey, '1');
            }
          })
          .catch(() => {});
      }
    } catch {
      // ignore storage errors
    }
  }, []);
  const [updateBadgeVersion, setUpdateBadgeVersion] = useState<string | null>(null);
  const [autoInstallingVersion, setAutoInstallingVersion] = useState<string | null>(null);
  const [pendingUpdatePrompt, setPendingUpdatePrompt] = useState<UpdateStatusEvent | null>(null);
  const [lockdownConfirmOpen, setLockdownConfirmOpen] = useState(false);
  const [notifyNewApps, setNotifyNewApps] = usePersistentState<boolean>(
    'glassshark_notify_new_apps_v1',
    true
  );
  const [notifyNewSignedApps, setNotifyNewSignedApps] = usePersistentState<boolean>(
    'glassshark_notify_new_signed_apps_v1',
    false
  );
  const [updaterCheckInterval, setUpdaterCheckInterval] = useState<number>(120);
  const [updaterAutoInstall, setUpdaterAutoInstall] = useState<boolean>(false);
  const [updaterRepoConfigured, setUpdaterRepoConfigured] = useState<boolean>(false);
  const [settingsMenuOpen, setSettingsMenuOpen] = useState(false);
  const settingsMenuRef = useRef<HTMLDivElement | null>(null);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [focusedAppId, setFocusedAppId] = useState<string | null>(null);
  const [inspectedAppId, setInspectedAppId] = useState<string | null>(null);

  const isNativeElectron =
    typeof window !== 'undefined' && Boolean(window.glasssharkDesktop?.isDesktop);

  const monitor = useNetworkMonitor();
  const decisionNotes = useDecisionNotes();
  useTaskbarAlertBadge(monitor.unreadAlertsCount, monitor.isSnoozed);
  const hardware = useHardwareMonitor(
    monitor.apps,
    monitor.currentInBps,
    monitor.currentOutBps,
    monitor.isSnoozed,
    monitor.packetCounters
  );
  const tokens = getThemeTokens(designTheme);

  // Sync Windows 11 taskbar overlay alert badge & tray tooltip when running inside Electron
  useEffect(() => {
    window.glasssharkDesktop?.updateTrayBadge(
      monitor.unreadAlertsCount,
      monitor.isSnoozed
    );
  }, [monitor.unreadAlertsCount, monitor.isSnoozed]);

  // Fire native Windows Toast notifications for:
  // (a) newly detected critical/warning alerts while backgrounded, and
  // (b) two-tier coalesced "Notify on new app" alerts (20s grouping, publisher roll-up, 6/hr ceiling).
  const notifiedAlertIdsRef = useRef<Set<string> | null>(null);
  const newAppToastBufferRef = useRef<
    {
      alertId: string;
      appId?: string;
      appName: string;
      publisher: string;
      signed: boolean;
      endpoint: string;
      isNotable: boolean;
    }[]
  >([]);
  const newAppToastTimerRef = useRef<number | null>(null);
  const newAppToastTimestampsRef = useRef<number[]>([]);
  const isSnoozedLatestRef = useRef(monitor.isSnoozed);
  isSnoozedLatestRef.current = monitor.isSnoozed;

  useEffect(() => {
    return () => {
      if (newAppToastTimerRef.current !== null) {
        window.clearTimeout(newAppToastTimerRef.current);
        newAppToastTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    // Only the primary window emits toasts (floating Focus widgets never double-fire)
    const isFloatingWidget =
      typeof window !== 'undefined' &&
      Boolean(new URLSearchParams(window.location.search).get('focusWidget'));
    if (isFloatingWidget) return;

    if (notifiedAlertIdsRef.current === null) {
      // Seed initial alerts so launch never replays old toasts
      notifiedAlertIdsRef.current = new Set(monitor.alerts.map((a) => a.id));
      return;
    }
    const api = window.glasssharkDesktop;
    if (!api?.isDesktop || typeof api.notifyAlert !== 'function' || monitor.isSnoozed) {
      monitor.alerts.forEach((a) => notifiedAlertIdsRef.current?.add(a.id));
      return;
    }

    const flushNewAppToastBuffer = () => {
      newAppToastTimerRef.current = null;
      const items = newAppToastBufferRef.current.splice(0, newAppToastBufferRef.current.length);
      if (items.length === 0 || isSnoozedLatestRef.current) return;

      const now = Date.now();
      const oneHourAgo = now - 3600 * 1000;
      newAppToastTimestampsRef.current = newAppToastTimestampsRef.current.filter(
        (t) => t > oneHourAgo
      );
      if (newAppToastTimestampsRef.current.length >= 6) {
        // Hard hourly ceiling reached; alerts remain in the durable in-app Alerts list
        return;
      }
      newAppToastTimestampsRef.current.push(now);

      if (items.length === 1) {
        const it = items[0];
        const sigLabel = it.signed ? 'Signed' : 'Unsigned';
        api
          .notifyAlert!({
            title: `New app connecting: ${it.appName}`,
            body: `${it.publisher} (${sigLabel})${it.endpoint ? ` → ${it.endpoint}` : ''}. Click to inspect.`,
            dedupeKey: `new-app:${it.appId || it.appName}`,
            appId: it.appId,
            onlyWhenBackground: false,
          })
          .catch(() => {});
        return;
      }

      // Group by publisher when known so a toolchain reads as one concise notification
      const knownPubs = Array.from(
        new Set(
          items
            .map((i) => i.publisher)
            .filter((p) => p && p !== 'Unknown Publisher' && p !== 'Unknown')
        )
      );
      const uniqueNames = Array.from(new Set(items.map((i) => i.appName)));
      const leadNames = uniqueNames.slice(0, 2).join(', ');
      const restCount = uniqueNames.length - 2;
      const title =
        knownPubs.length === 1
          ? `${items.length} new ${knownPubs[0]} programs started connecting`
          : `${items.length} new programs started connecting`;
      const body =
        restCount > 0
          ? `${leadNames} and ${restCount} other${restCount === 1 ? '' : 's'}. Click to review.`
          : `${leadNames}. Click to review.`;

      api
        .notifyAlert!({
          title,
          body,
          dedupeKey: `new-app-batch:${Math.floor(now / 20000)}`,
          onlyWhenBackground: false,
        })
        .catch(() => {});
    };

    for (const alert of monitor.alerts) {
      if (notifiedAlertIdsRef.current.has(alert.id)) continue;
      notifiedAlertIdsRef.current.add(alert.id);
      if (alert.acknowledged) continue;

      const isNewAppEvent = alert.type === 'First Network Activity';
      if (isNewAppEvent) {
        if (!notifyNewApps) continue;
        const snap = alert.processSnapshot;
        if (snap?.binaryName?.toLowerCase() === 'glassshark.exe') continue;
        const hasVerifiedPub = Boolean(
          snap?.publisher && snap.publisher !== 'Unknown Publisher' && snap.publisher !== 'Unknown'
        );
        const isNotable =
          !snap?.signed ||
          !hasVerifiedPub ||
          alert.severity !== 'info' ||
          Boolean(snap?.riskLevel && snap.riskLevel !== 'safe');
        if (!isNotable && !notifyNewSignedApps) continue;

        newAppToastBufferRef.current.push({
          alertId: alert.id,
          appId: alert.appId,
          appName: alert.appName || snap?.binaryName || 'Unknown App',
          publisher: snap?.publisher || 'Unknown Publisher',
          signed: Boolean(snap?.signed),
          endpoint: alert.remoteHost || alert.remoteIp || '',
          isNotable,
        });
        if (newAppToastTimerRef.current === null) {
          newAppToastTimerRef.current = window.setTimeout(flushNewAppToastBuffer, 20000);
        }
        continue;
      }

      if (alert.severity !== 'critical' && alert.severity !== 'warning') continue;
      const prefix = alert.severity === 'critical' ? 'Critical Security Alert' : 'Network Warning';
      api
        .notifyAlert({
          title: `${prefix}: ${alert.title}`,
          body: `${alert.appName ? `${alert.appName} — ` : ''}${alert.description}`,
          dedupeKey: `${alert.type}:${alert.appName || ''}:${alert.remoteHost || alert.title}`,
          appId: alert.appId,
          onlyWhenBackground: true,
        })
        .catch(() => {});
    }
  }, [monitor.alerts, monitor.isSnoozed, notifyNewApps, notifyNewSignedApps]);

  // Sync updater config & listen for background update checks / auto-install status from Electron main process
  useEffect(() => {
    const api = window.glasssharkDesktop;
    if (!api?.isDesktop) {
      try {
        const storedInt = Number(localStorage.getItem('glassshark_update_interval_v1'));
        if ([0, 60, 120, 360, 1440].includes(storedInt)) setUpdaterCheckInterval(storedInt);
        setUpdaterAutoInstall(localStorage.getItem('glassshark_update_autoinstall_v1') === 'true');
        setUpdaterRepoConfigured(Boolean(localStorage.getItem('glassshark_github_repo_v1')));
      } catch {
        // ignore
      }
      return;
    }

    let cancelled = false;
    api
      .getUpdaterConfig()
      .then((cfg) => {
        if (cancelled) return;
        if (cfg.currentVersion) setCurrentAppVersion(cfg.currentVersion);
        setUpdaterRepoConfigured(Boolean(cfg.repo));
        setUpdaterCheckInterval(
          typeof cfg.checkIntervalMinutes === 'number' ? cfg.checkIntervalMinutes : 120
        );
        setUpdaterAutoInstall(Boolean(cfg.autoInstallUpdates));
      })
      .catch(() => {});

    const unsubscribeStatus = api.onUpdateStatus?.((status) => {
      if (cancelled) return;
      if (status.updateAvailable && status.latestVersion) {
        setUpdateBadgeVersion(status.latestVersion);
        setAutoInstallingVersion(status.autoInstalling ? status.latestVersion : null);
        if (status.shouldPrompt && status.asset) {
          setPendingUpdatePrompt(status);
        }
      } else {
        setUpdateBadgeVersion(null);
        setAutoInstallingVersion(null);
        setPendingUpdatePrompt(null);
      }
    });

    return () => {
      cancelled = true;
      unsubscribeStatus?.();
    };
  }, []);

  const handleQuickUpdaterPrefChange = async (patch: {
    checkIntervalMinutes?: number;
    autoInstallUpdates?: boolean;
  }) => {
    if (patch.checkIntervalMinutes !== undefined) {
      setUpdaterCheckInterval(patch.checkIntervalMinutes);
    }
    if (patch.autoInstallUpdates !== undefined) {
      setUpdaterAutoInstall(patch.autoInstallUpdates);
    }
    const api = window.glasssharkDesktop;
    if (api?.isDesktop) {
      try {
        const saved = await api.saveUpdaterConfig(patch);
        setUpdaterCheckInterval(saved.checkIntervalMinutes);
        setUpdaterAutoInstall(saved.autoInstallUpdates);
        setUpdaterRepoConfigured(Boolean(saved.repo));
      } catch {
        // ignore
      }
    } else {
      try {
        if (patch.checkIntervalMinutes !== undefined) {
          localStorage.setItem('glassshark_update_interval_v1', String(patch.checkIntervalMinutes));
        }
        if (patch.autoInstallUpdates !== undefined) {
          localStorage.setItem('glassshark_update_autoinstall_v1', String(patch.autoInstallUpdates));
        }
      } catch {
        // ignore
      }
    }
  };

  // Keep existing connected eero accounts seamlessly enabled under the optional Router Sync selector
  useEffect(() => {
    if (monitor.eeroStatus?.connected && !autoSelectedEeroRef.current) {
      autoSelectedEeroRef.current = true;
      setRouterProvider('eero');
    }
  }, [monitor.eeroStatus?.connected, setRouterProvider]);

  const FOCUS_TABS: { id: ActiveTab; key: string; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { id: 'graph', key: 'graph', label: 'Graph', icon: Activity },
    { id: 'map', key: 'map', label: 'Map', icon: Globe },
    { id: 'scanner', key: 'devices', label: 'Devices', icon: Radar },
    // The focus-window key stays 'speed': window bounds are persisted under it.
    { id: 'performance', key: 'speed', label: 'Performance', icon: Gauge },
    { id: 'usage', key: 'usage', label: 'Usage', icon: BarChart3 },
    { id: 'hardware', key: 'hardware', label: 'Hardware', icon: Cpu },
  ];
  const activeFocusTab =
    FOCUS_TABS.find((t) => t.id === activeTab) ?? FOCUS_TABS[0];

  const detachedFocusWidget = (() => {
    if (typeof window === 'undefined') return null;
    const raw = new URLSearchParams(window.location.search).get('focusWidget');
    if (
      raw === 'graph' ||
      raw === 'map' ||
      raw === 'devices' ||
      raw === 'speed' ||
      raw === 'usage' ||
      raw === 'hardware'
    ) {
      return raw as DashboardWidgetId;
    }
    return null;
  })();

  const [activeDashboardId, setActiveDashboardId] = useState<string>(() => {
    try {
      const raw = window.localStorage.getItem('glassshark_dashboards_v1');
      if (raw) {
        const parsed = JSON.parse(raw) as { activeId?: string };
        if (parsed && typeof parsed.activeId === 'string' && parsed.activeId) {
          return parsed.activeId;
        }
      }
    } catch {
      // ignore
    }
    return 'default';
  });

  // Sync Expanded / per-tab Focus / per-dashboard view mode with native Electron window size & placement memory
  useEffect(() => {
    if (detachedFocusWidget) return;
    const api = window.glasssharkDesktop;
    if (!api || typeof api.windowSetViewMode !== 'function') return;
    const subKey =
      viewDensity === 'focus'
        ? activeFocusTab.key
        : viewDensity === 'dashboard'
          ? activeDashboardId
          : undefined;
    api.windowSetViewMode(viewDensity, subKey).catch(() => {});
  }, [detachedFocusWidget, viewDensity, activeFocusTab.key, activeDashboardId]);

  // Handle Windows 11 system tray menu commands
  useEffect(() => {
    if (detachedFocusWidget) return;
    const api = window.glasssharkDesktop;
    if (!api) return;
    return api.onTrayAction((action) => {
      if (action === 'focus') {
        setIsMinimized(false);
        setActiveTab('graph');
        setViewDensity('focus');
      } else if (action.startsWith('expand:')) {
        const target = action.slice('expand:'.length);
        const mappedTab: ActiveTab =
          target === 'devices'
            ? 'scanner'
            : // The saved widget id predates the page's rename.
              target === 'speed'
              ? 'performance'
              : target === 'map' ||
                  target === 'usage' ||
                  target === 'hardware' ||
                  target === 'alerts'
                ? (target as ActiveTab)
                : 'graph';
        setIsMinimized(false);
        setActiveTab(mappedTab);
        setViewDensity('expanded');
      } else if (action === 'show') {
        setIsMinimized(false);
      } else if (action === 'toggle-pause') {
        monitor.setIsPaused((p) => !p);
      } else if (action === 'open-updates') {
        setIsMinimized(false);
        setUpdateModalOpen(true);
      } else if (action === 'open-alerts') {
        setIsMinimized(false);
        setActiveTab('alerts');
        setViewDensity('expanded');
      } else if (action.startsWith('open-app:')) {
        const targetAppId = action.slice('open-app:'.length);
        setIsMinimized(false);
        setViewDensity('expanded');
        if (targetAppId) {
          setInspectedAppId(targetAppId);
        } else {
          setActiveTab('alerts');
        }
      }
    });
  }, [detachedFocusWidget, monitor.setIsPaused, setViewDensity]);

  // Close settings menu on outside click
  useEffect(() => {
    if (!settingsMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (settingsMenuRef.current && !settingsMenuRef.current.contains(e.target as Node)) {
        setSettingsMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [settingsMenuOpen]);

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
        if (settingsMenuOpen) {
          setSettingsMenuOpen(false);
        } else if (aboutModalOpen) {
          setAboutModalOpen(false);
        } else if (routerSyncModalOpen) {
          setRouterSyncModalOpen(false);
        } else if (updateModalOpen) {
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
  }, [
    viewDensity,
    settingsMenuOpen,
    aboutModalOpen,
    routerSyncModalOpen,
    designModalOpen,
    updateModalOpen,
    inspectedAppId,
    monitor,
  ]);

  const inspectedApp = inspectedAppId
    ? monitor.apps.find((a) => a.id === inspectedAppId) ?? null
    : null;

  const currentNav = NAV_ITEMS.find((n) => n.id === activeTab) ?? NAV_ITEMS[0];

  const handleToggleLockdown = () => {
    if (monitor.firewallMode === 'block-all') {
      // Resuming internet is always immediate (1-click)
      monitor.setFirewallMode('click-to-block');
      return;
    }
    // Pausing internet creates a persistent Windows Firewall rule — require confirmation
    setLockdownConfirmOpen(true);
  };

  const confirmEnableLockdown = () => {
    setLockdownConfirmOpen(false);
    monitor.setFirewallMode('block-all');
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
    if (mode === 'focus' && !FOCUS_TABS.some((t) => t.id === activeTab)) {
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

  // Shared Focus widget renderer used by both Focus Mode (1 widget at a time) and Dashboard Mode (all 6 snapping tiles)
  const renderFocusWidgetById = (widgetId: DashboardWidgetId) => {
    if (widgetId === 'graph') {
      return (
        <GraphView
          apps={monitor.apps}
          byteAccounting={monitor.byteAccounting}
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
          onToggleAppBlock={monitor.toggleAppBlock}
          onTrustApp={monitor.trustApp}
          onToggleHostBlock={monitor.toggleHostBlock}
          onBlockAllSuspicious={monitor.blockAllSuspicious}
          onInspectApp={(id) => setInspectedAppId(id)}
          onAcknowledgeAlert={monitor.acknowledgeAlert}
          onAddIpRule={handleAddIpRuleFromAction}
        />
      );
    }
    if (widgetId === 'map') {
      return (
        <WorldMapView
          apps={monitor.apps}
          isPaused={monitor.isPaused}
          tokens={tokens}
          isFocusMode
          vpnStatus={monitor.vpnStatus}
          onTogglePause={() => monitor.setIsPaused((p) => !p)}
          onToggleAppBlock={monitor.toggleAppBlock}
          onToggleHostBlock={monitor.toggleHostBlock}
          onAddIpRule={handleAddIpRuleFromAction}
          onInspectApp={(id) => setInspectedAppId(id)}
        />
      );
    }
    if (widgetId === 'devices') {
      return (
        <LanActivityMapView
          devices={monitor.devices}
          isScanning={monitor.isScanningLan}
          tokens={tokens}
          isWindowsDesktop={monitor.isWindowsDesktop}
          isFocusMode
          onScanNetwork={monitor.scanNetwork}
          onToggleTrust={monitor.toggleDeviceTrust}
          onToggleBlock={monitor.toggleDeviceBlock}
          onToggleDestinationBlock={monitor.toggleLanDestinationBlock}
          onRenameDevice={monitor.renameDevice}
          onSetDeviceType={monitor.setDeviceType}
          onSetDeviceConnectionType={monitor.setDeviceConnectionType}
          onTrustAllDevices={monitor.trustAllDevices}
          onBlockIpInFirewall={handleAddIpRuleFromAction}
          eeroStatus={monitor.eeroStatus}
          eeroNodes={monitor.eeroNodes}
          eeroSyncing={monitor.eeroSyncing}
          eeroError={monitor.eeroError}
          routerProvider={routerProvider}
          onOpenRouterSync={() => setRouterSyncModalOpen(true)}
          onStartEeroLogin={monitor.startEeroLogin}
          onVerifyEeroLogin={monitor.verifyEeroLogin}
          onSyncEeroNow={monitor.syncEeroNow}
          onDisconnectEero={monitor.disconnectEero}
          onClearEeroError={monitor.clearEeroError}
        />
      );
    }
    if (widgetId === 'speed') {
      return (
        <SpeedTestView
          devices={monitor.devices}
          tokens={tokens}
          isWindowsDesktop={monitor.isWindowsDesktop}
          isFocusMode
        />
      );
    }
    if (widgetId === 'usage') {
      return (
        <UsageView
          apps={monitor.apps}
          byteAccounting={monitor.byteAccounting}
          isFocusMode
          onInspectApp={(id) => setInspectedAppId(id)}
        />
      );
    }
    return (
      <HardwareView
        hardware={hardware}
        currentInBps={monitor.currentInBps}
        currentOutBps={monitor.currentOutBps}
        tokens={tokens}
        isFocusMode
        onInspectApp={(id) => setInspectedAppId(id)}
      />
    );
  };

  // DETACHED FLOATING FOCUS WIDGET WINDOW (opened via Focus -> "All")
  if (detachedFocusWidget) {
    const meta = FOCUS_TABS.find((t) => t.key === detachedFocusWidget) ?? FOCUS_TABS[0];
    const MetaIcon = meta.icon;
    return (
      <ResizableDesktopWindow
        storageKey={`glassshark_win_focus_${detachedFocusWidget}_v1`}
        defaultSize={{ width: 640, height: 480 }}
        minWidth={420}
        minHeight={260}
        isFullscreen={false}
        isMinimized={false}
        modeLabel={`Focus · ${meta.label}`}
        currentInBps={monitor.currentInBps}
        currentOutBps={monitor.currentOutBps}
        unreadAlertsCount={monitor.unreadAlertsCount}
        activeThreatCount={monitor.activeThreatCount}
        tokens={tokens}
        onRestore={() => {}}
      >
        <div className="flex flex-1 min-h-0 flex-col overflow-hidden">
          <div
            className={`flex items-center justify-between gap-2 border-b ${tokens.border} ${tokens.headerBg} px-3 py-1.5 shrink-0`}
          >
            <div className="flex items-center gap-1.5 text-xs font-semibold">
              <MetaIcon className="h-3.5 w-3.5 text-sky-500" />
              <span>{meta.label}</span>
            </div>
            <button
              type="button"
              onClick={() => {
                window.glasssharkDesktop?.focusExpandTab?.(detachedFocusWidget).catch(() => {});
              }}
              className={`inline-flex items-center gap-1 rounded-md border ${tokens.border} px-2 py-0.5 text-[11px] font-medium text-sky-600 hover:bg-sky-500/10 dark:text-sky-400 transition-colors`}
              title={`Open Normal view on ${meta.label}`}
            >
              <Expand className="h-3 w-3" />
              Normal
            </button>
          </div>
          <div className="flex flex-1 min-h-0 flex-col overflow-hidden">
            {renderFocusWidgetById(detachedFocusWidget)}
          </div>
        </div>
      </ResizableDesktopWindow>
    );
  }

  // DASHBOARD MODE: All 6 Focus widgets (sans individual nav bars) + detached resizable Dashboard bar with magnetic snapping
  if (viewDensity === 'dashboard') {
    return (
      <>
        <ResizableDesktopWindow
          storageKey="glassshark_win_dashboard_v1"
          defaultSize={{ width: 1520, height: 920 }}
          minWidth={860}
          minHeight={560}
          isFullscreen={false}
          isMinimized={isMinimized}
          modeLabel="Dashboard"
          currentInBps={monitor.currentInBps}
          currentOutBps={monitor.currentOutBps}
          unreadAlertsCount={monitor.unreadAlertsCount}
          activeThreatCount={monitor.activeThreatCount}
          tokens={tokens}
          onRestore={() => setIsMinimized(false)}
          onOpenExpanded={() => {
            setIsMinimized(false);
            setActiveTab('graph');
            setViewDensity('expanded');
          }}
        >
          <DashboardWorkspace
            tokens={tokens}
            unreadAlertsCount={monitor.unreadAlertsCount}
            onActiveDashboardChange={setActiveDashboardId}
            onExpandToGraph={() => {
              setIsMinimized(false);
              setActiveTab('graph');
              setViewDensity('expanded');
            }}
            onExpandToTab={(tab) => {
              setIsMinimized(false);
              setActiveTab(tab);
              setViewDensity('expanded');
            }}
            onSwitchToFocus={() => {
              setIsMinimized(false);
              if (!FOCUS_TABS.some((t) => t.id === activeTab)) {
                setActiveTab('graph');
              }
              setViewDensity('focus');
            }}
            onOpenAlerts={() => {
              setIsMinimized(false);
              setActiveTab('alerts');
              setViewDensity('expanded');
            }}
            renderWidget={renderFocusWidgetById}
          />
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
          decisionNote={decisionNotes.getNote(inspectedApp)}
          onSaveDecisionNote={(text, decision) =>
            decisionNotes.saveNote(inspectedApp, text, decision)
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

  // FOCUS MODE: Per-page remembered desktop widgets with unified slim switcher header
  if (viewDensity === 'focus') {
    const focusKey = activeFocusTab.key;
    const focusDefaultSizes: Record<string, { width: number; height: number }> = {
      graph: { width: 980, height: 340 },
      map: { width: 860, height: 520 },
      devices: { width: 780, height: 560 },
      speed: { width: 580, height: 560 },
      usage: { width: 660, height: 480 },
      hardware: { width: 640, height: 520 },
    };

    return (
      <>
        <ResizableDesktopWindow
          key={`focus-win-${focusKey}`}
          storageKey={`glassshark_win_focus_${focusKey}_v1`}
          defaultSize={focusDefaultSizes[focusKey] ?? { width: 840, height: 520 }}
          minWidth={420}
          minHeight={260}
          isFullscreen={focusFullscreen}
          isMinimized={isMinimized}
          modeLabel={`Focus · ${activeFocusTab.label}`}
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
            className={`flex flex-col overflow-hidden ${
              focusFullscreen ? `h-screen w-full ${tokens.pageBg}` : 'h-full w-full'
            }`}
          >
            {/* Unified Slim Focus Navigation Header */}
            <div
              className={`flex flex-wrap items-center justify-between gap-2 border-b ${tokens.border} ${tokens.headerBg} px-3 py-1.5 shrink-0`}
            >
              <div className={`inline-flex items-center rounded-md p-0.5 ${tokens.segmentedBg} overflow-x-auto`}>
                {FOCUS_TABS.map((tab) => {
                  const Icon = tab.icon;
                  const isActive = activeFocusTab.id === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setActiveTab(tab.id)}
                      className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                        isActive
                          ? tokens.segmentedActive
                          : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      {tab.label}
                    </button>
                  );
                })}
                {window.glasssharkDesktop?.isDesktop && (
                  <button
                    type="button"
                    onClick={() => {
                      window.glasssharkDesktop
                        ?.focusOpenAllWidgets?.(activeFocusTab.key)
                        .catch(() => {});
                    }}
                    className="inline-flex items-center gap-1 rounded px-2.5 py-1 text-xs font-semibold text-sky-600 hover:bg-sky-500/10 dark:text-sky-400 whitespace-nowrap transition-colors border-l border-slate-200/80 dark:border-white/10 ml-0.5"
                    title="Open all 6 Focus boxes on your desktop so you can keep and position whichever ones you want"
                  >
                    <Layers className="h-3.5 w-3.5" />
                    All
                  </button>
                )}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setIsMinimized(false);
                    setActiveTab('alerts');
                    setViewDensity('expanded');
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                    monitor.unreadAlertsCount > 0
                      ? 'border-red-500/40 bg-red-500/10 text-red-600 hover:bg-red-500/20 dark:text-red-400'
                      : `${tokens.border} text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/5`
                  }`}
                  title="Open Security Alerts"
                >
                  <Bell className="h-3.5 w-3.5" />
                  <span>Alerts</span>
                  {monitor.unreadAlertsCount > 0 && (
                    <span className="font-mono font-semibold tabular-nums">
                      {monitor.unreadAlertsCount}
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setIsMinimized(false);
                    setViewDensity('dashboard');
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-md border ${tokens.border} px-2.5 py-1 text-xs font-medium text-slate-700 whitespace-nowrap transition-colors hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/5`}
                  title="Open combined snapping Dashboard with all 6 widgets"
                >
                  <LayoutDashboard className="h-3.5 w-3.5" />
                  Dashboard
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setIsMinimized(false);
                    setActiveTab(activeFocusTab.id);
                    setViewDensity('expanded');
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-md border ${tokens.border} px-2.5 py-1 text-xs font-medium text-sky-600 whitespace-nowrap transition-colors hover:bg-sky-500/10 dark:text-sky-400`}
                  title={`Switch to Normal view on ${activeFocusTab.label}`}
                >
                  <Expand className="h-3.5 w-3.5" />
                  Normal
                </button>

                <button
                  type="button"
                  onClick={() => {
                    if (window.glasssharkDesktop?.isDesktop) {
                      window.glasssharkDesktop.windowToggleFullscreen();
                    } else {
                      setFocusFullscreen((v) => !v);
                    }
                  }}
                  className={`rounded-md border ${tokens.border} p-1 text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white transition-colors`}
                  title={
                    focusFullscreen
                      ? 'Switch to resizable Focus window'
                      : 'Expand Focus window to full screen'
                  }
                  aria-label="Toggle Focus fullscreen"
                >
                  {focusFullscreen ? (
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
                  className={`rounded-md border ${tokens.border} p-1 text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white transition-colors`}
                  title="Minimize Focus window to taskbar"
                  aria-label="Minimize Focus window"
                >
                  <Minus className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {/* Active Focus Widget Body */}
            <div className="flex flex-1 min-h-0 flex-col overflow-hidden">
              {renderFocusWidgetById(activeFocusTab.key as DashboardWidgetId)}
            </div>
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
          decisionNote={decisionNotes.getNote(inspectedApp)}
          onSaveDecisionNote={(text, decision) =>
            decisionNotes.saveNote(inspectedApp, text, decision)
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

  // Reusable View Mode 4-state control: Expanded | Focus | Dashboard | Compact
  const densityControl = (
    <div
      className={`inline-flex items-center rounded-md p-0.5 ${tokens.segmentedBg}`}
      role="group"
      aria-label="View density mode"
    >
      {(
        [
          { id: 'expanded', label: 'Normal' },
          { id: 'focus', label: 'Focus' },
          { id: 'dashboard', label: 'Dashboard' },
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

  const currentLayoutName =
    DESIGN_LAYOUTS.find((l) => l.id === designLayout)?.name ?? 'Horizon Glass';
  const currentThemeName =
    DESIGN_THEMES.find((t) => t.id === designTheme)?.name ?? 'Obsidian Glass';

  // Reusable Action buttons (Density + Updates + Settings + Block All + Window Controls)
  const rightControls = (
    <div className="flex items-center gap-2 shrink-0">
      <div className="hidden sm:block">{densityControl}</div>

      <button
        type="button"
        onClick={() => setUpdateModalOpen(true)}
        className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
          updateBadgeVersion
            ? 'border-emerald-500/50 bg-emerald-500/12 text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300'
            : `${tokens.border} hover:bg-slate-100 dark:hover:bg-white/5`
        }`}
        title={
          autoInstallingVersion
            ? `Automatically installing GlassShark v${autoInstallingVersion}...`
            : updateBadgeVersion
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
          {autoInstallingVersion
            ? `Installing v${autoInstallingVersion}...`
            : updateBadgeVersion
              ? `Update v${updateBadgeVersion}`
              : 'Updates'}
        </span>
      </button>

      {/* Unified Settings Menu (Designs, Snooze Monitoring, Simulate Threat) */}
      <div className="relative" ref={settingsMenuRef}>
        <button
          type="button"
          onClick={() => setSettingsMenuOpen((open) => !open)}
          className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
            monitor.isSnoozed
              ? 'border-amber-500/50 bg-amber-500/12 text-amber-700 hover:bg-amber-500/20 dark:text-amber-300'
              : `${tokens.border} hover:bg-slate-100 dark:hover:bg-white/5`
          }`}
          title="Settings: Appearance, Router Sync, Updates, Snooze, Drills & About"
          aria-expanded={settingsMenuOpen}
        >
          <Settings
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
            <span className="hidden lg:inline">Settings</span>
          )}
        </button>

        {settingsMenuOpen && (
          <div
            className={`absolute right-0 mt-2 w-76 max-h-[82vh] overflow-y-auto rounded-xl border shadow-xl backdrop-blur-md z-50 divide-y ${tokens.surface} ${tokens.divider}`}
          >
            {/* Section 1: Designs & Themes */}
            <div className="p-2">
              <div className="px-2.5 pt-1 pb-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Appearance
              </div>
              <button
                type="button"
                onClick={() => {
                  setSettingsMenuOpen(false);
                  setDesignModalOpen(true);
                }}
                className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors hover:bg-slate-100 dark:hover:bg-white/[0.06]"
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Palette className="h-4 w-4 shrink-0 text-sky-500" />
                  <span className="min-w-0">
                    <span className="block font-medium text-slate-900 dark:text-slate-100">
                      Designs &amp; Themes
                    </span>
                    <span className="block truncate text-[11px] text-slate-500 dark:text-slate-400">
                      {currentLayoutName} · {currentThemeName}
                    </span>
                  </span>
                </span>
                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              </button>
            </div>

            {/* Section 1A: AI Threat Analyst (Optional) */}
            <div className="p-2">
              <div className="px-2.5 pt-1 pb-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                AI Threat Analyst (Optional)
              </div>
              <button
                type="button"
                onClick={() => {
                  setSettingsMenuOpen(false);
                  setAiSettingsModalOpen(true);
                }}
                className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors hover:bg-slate-100 dark:hover:bg-white/[0.06]"
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Sparkles className="h-4 w-4 shrink-0 text-sky-500" />
                  <span className="min-w-0">
                    <span className="block font-medium text-slate-900 dark:text-slate-100">
                      AI Threat Evaluation
                    </span>
                    <span className="block truncate text-[11px] text-slate-500 dark:text-slate-400">
                      {aiConfig?.enabled
                        ? `Active · ${aiConfig.provider} (${aiConfig.model})`
                        : 'Off · Add Gemini, OpenAI, Claude, or Ollama'}
                    </span>
                  </span>
                </span>
                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              </button>
              {monitor.isWindowsDesktop && (
                <button
                  type="button"
                  onClick={() => {
                    setSettingsMenuOpen(false);
                    setDesktopSetupFirstLaunch(false);
                    setDesktopSetupModalOpen(true);
                  }}
                  className="mt-1 flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors hover:bg-slate-100 dark:hover:bg-white/[0.06]"
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <AppWindow className="h-4 w-4 shrink-0 text-sky-500" />
                    <span className="min-w-0">
                      <span className="block font-medium text-slate-900 dark:text-slate-100">
                        Desktop Shortcut &amp; Startup
                      </span>
                      <span className="block truncate text-[11px] text-slate-500 dark:text-slate-400">
                        Add shortcut, taskbar pin tip &amp; auto-start
                      </span>
                    </span>
                  </span>
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                </button>
              )}
            </div>

            {/* Section 1B: Optional Router Sync */}
            <div className="p-2.5 space-y-2">
              <div className="flex items-center justify-between px-1">
                <span className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  <Router className="h-3.5 w-3.5" />
                  Router Sync (Optional)
                </span>
                {monitor.eeroStatus?.connected && (
                  <span className="text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                    Connected
                  </span>
                )}
              </div>

              <div className="px-1">
                <label htmlFor="settings-router-provider" className="sr-only">
                  Router Sync Provider
                </label>
                <select
                  id="settings-router-provider"
                  value={routerProvider}
                  onChange={(e) => {
                    const next = e.target.value as RouterSyncProvider;
                    setRouterProvider(next);
                    if (next === 'eero' && !monitor.eeroStatus?.connected) {
                      setSettingsMenuOpen(false);
                      setRouterSyncModalOpen(true);
                    }
                  }}
                  className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 focus:border-sky-500 focus:outline-none dark:border-white/15 dark:bg-slate-900 dark:text-slate-100"
                >
                  <option value="none">Standard LAN Only (Any Router)</option>
                  <option value="eero">eero Mesh Router</option>
                </select>
              </div>

              {routerProvider === 'eero' ? (
                <button
                  type="button"
                  onClick={() => {
                    setSettingsMenuOpen(false);
                    setRouterSyncModalOpen(true);
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors hover:bg-slate-100 dark:hover:bg-white/[0.06]"
                >
                  <span className="min-w-0">
                    <span className="block font-medium text-slate-900 dark:text-slate-100">
                      {monitor.eeroStatus?.connected
                        ? `Manage eero${monitor.eeroStatus.networkName ? ` · ${monitor.eeroStatus.networkName}` : ''}`
                        : 'Sign in to eero Mesh'}
                    </span>
                    <span className="block truncate text-[11px] text-slate-500 dark:text-slate-400">
                      {monitor.eeroStatus?.connected
                        ? `${monitor.eeroNodes.length} mesh nodes · ${monitor.eeroStatus.deviceCount} devices`
                        : 'Import names, Wi-Fi bands & mesh nodes'}
                    </span>
                  </span>
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                </button>
              ) : (
                <div className="px-1 text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                  Works on any network via local LAN discovery. Choose a router integration if supported.
                </div>
              )}
            </div>

            {/* Section 1C: Updates (Automatic vs Manual) */}
            <div className="p-2.5 space-y-2">
              <div className="flex items-center justify-between px-1">
                <span className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  <Download className="h-3.5 w-3.5" />
                  Updates
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setSettingsMenuOpen(false);
                    setUpdateModalOpen(true);
                  }}
                  className="text-[11px] font-medium text-sky-600 hover:underline dark:text-sky-400"
                >
                  {updaterRepoConfigured ? 'Check / Details' : 'Set GitHub Repo'}
                </button>
              </div>

              <div
                className={`grid grid-cols-2 gap-1 rounded-md p-0.5 ${tokens.segmentedBg}`}
                role="group"
                aria-label="Update mode"
              >
                <button
                  type="button"
                  onClick={() =>
                    handleQuickUpdaterPrefChange({
                      autoInstallUpdates: true,
                      checkIntervalMinutes: updaterCheckInterval > 0 ? updaterCheckInterval : 120,
                    })
                  }
                  className={`rounded px-2 py-1 text-xs font-medium transition-colors ${
                    updaterAutoInstall
                      ? tokens.segmentedActive
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  Automatic
                </button>
                <button
                  type="button"
                  onClick={() =>
                    handleQuickUpdaterPrefChange({
                      autoInstallUpdates: false,
                    })
                  }
                  className={`rounded px-2 py-1 text-xs font-medium transition-colors ${
                    !updaterAutoInstall
                      ? tokens.segmentedActive
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  Manual
                </button>
              </div>

              <div className="flex items-center justify-between gap-2 px-1">
                <label
                  htmlFor="settings-update-interval"
                  className="text-xs text-slate-700 dark:text-slate-200"
                >
                  Check schedule
                </label>
                <select
                  id="settings-update-interval"
                  value={updaterCheckInterval}
                  onChange={(e) =>
                    handleQuickUpdaterPrefChange({ checkIntervalMinutes: Number(e.target.value) })
                  }
                  className="rounded-md border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium text-slate-800 focus:border-sky-500 focus:outline-none dark:border-white/15 dark:bg-slate-900 dark:text-slate-100"
                >
                  <option value={60}>Every 1 hr</option>
                  <option value={120}>Every 2 hrs</option>
                  <option value={360}>Every 6 hrs</option>
                  <option value={1440}>Every 24 hrs</option>
                  <option value={0}>Manual only</option>
                </select>
              </div>
            </div>

            {/* Section 1.5: New App Notifications */}
            <div className="p-2.5 space-y-2 border-b border-slate-200/80 dark:border-white/10">
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                <Bell className="h-3.5 w-3.5" />
                New App Notifications
              </div>
              <label className="flex items-start gap-2 text-xs text-slate-700 dark:text-slate-200 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={notifyNewApps}
                  onChange={(e) => setNotifyNewApps(e.target.checked)}
                  className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                />
                <span>
                  <span className="font-medium">Notify me when something new connects</span>
                  <span className="block text-[10px] text-slate-500 dark:text-slate-400">
                    Toasts for new unsigned or unverified apps (grouped in 20s bursts)
                  </span>
                </span>
              </label>
              <label
                className={`flex items-start gap-2 text-xs cursor-pointer select-none pl-4 ${
                  notifyNewApps
                    ? 'text-slate-700 dark:text-slate-200'
                    : 'text-slate-400 dark:text-slate-500 opacity-60 pointer-events-none'
                }`}
              >
                <input
                  type="checkbox"
                  checked={notifyNewSignedApps}
                  disabled={!notifyNewApps}
                  onChange={(e) => setNotifyNewSignedApps(e.target.checked)}
                  className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                />
                <span>
                  <span className="font-medium">Include signed apps from known publishers</span>
                  <span className="block text-[10px] text-slate-500 dark:text-slate-400">
                    Note: dev tools like Visual Studio spawn many signed helpers
                  </span>
                </span>
              </label>
            </div>

            {/* Section 2: Snooze Monitoring */}
            <div className="p-2">
              <div className="flex items-center justify-between px-2.5 pt-1 pb-1.5">
                <span className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  <BellOff className="h-3.5 w-3.5" />
                  Snooze Monitoring
                </span>
                {monitor.isSnoozed && (
                  <span className="font-mono text-[11px] font-medium text-amber-600 dark:text-amber-400 tabular-nums">
                    {monitor.snoozeRemainingSec !== null
                      ? formatSnoozeTime(monitor.snoozeRemainingSec)
                      : 'Active'}
                  </span>
                )}
              </div>

              {monitor.isSnoozed && (
                <button
                  type="button"
                  onClick={() => {
                    monitor.resumeFromSnooze();
                    setSettingsMenuOpen(false);
                  }}
                  className="mb-1.5 flex w-full items-center justify-center gap-1.5 rounded-lg bg-emerald-600/12 px-2.5 py-2 text-xs font-semibold text-emerald-700 hover:bg-emerald-600/20 dark:text-emerald-300"
                >
                  <Play className="h-3.5 w-3.5" />
                  Resume Monitoring Now
                </button>
              )}

              <div className="grid grid-cols-2 gap-1 px-1">
                {(
                  [
                    { minutes: 15, label: '15 min' },
                    { minutes: 30, label: '30 min' },
                    { minutes: 60, label: '1 hour' },
                    { minutes: null, label: 'Until resumed' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.label}
                    type="button"
                    onClick={() => {
                      monitor.snoozeMonitoring(opt.minutes);
                      setSettingsMenuOpen(false);
                    }}
                    className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs text-slate-700 transition-colors hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/[0.06] ${tokens.border}`}
                  >
                    <Clock className="h-3 w-3 shrink-0 text-slate-400" />
                    <span className="truncate">{opt.label}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Section 3: Threat Testing / Fire Drill */}
            <div className="p-2">
              <div className="px-2.5 pt-1 pb-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Diagnostics &amp; Alert Drills
              </div>
              <button
                type="button"
                onClick={() => {
                  monitor.simulateThreat();
                  setSettingsMenuOpen(false);
                }}
                className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors hover:bg-red-500/10"
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Zap className="h-4 w-4 shrink-0 text-red-500" />
                  <span className="min-w-0">
                    <span className="block font-medium text-red-700 dark:text-red-300">
                      Simulate Threat
                    </span>
                    <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                      Trigger a safe test alert &amp; firewall popup
                    </span>
                  </span>
                </span>
              </button>
              <div className="mt-1 grid grid-cols-2 gap-1 px-1">
                <button
                  type="button"
                  onClick={() => {
                    monitor.simulateThreat('high-confidence');
                    setSettingsMenuOpen(false);
                  }}
                  className={`rounded-md border px-2 py-1 text-[11px] font-medium text-slate-600 transition-colors hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-white/[0.06] ${tokens.border}`}
                >
                  Tier 1 Auto-Block
                </button>
                <button
                  type="button"
                  onClick={() => {
                    monitor.simulateThreat('behavioral');
                    setSettingsMenuOpen(false);
                  }}
                  className={`rounded-md border px-2 py-1 text-[11px] font-medium text-slate-600 transition-colors hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-white/[0.06] ${tokens.border}`}
                >
                  Tier 2 Anomaly
                </button>
              </div>
            </div>

            {/* Section 4: How GlassShark measures, then About */}
            <div className="p-2">
              <button
                type="button"
                onClick={() => {
                  setSettingsMenuOpen(false);
                  setHelpFocusTab(null);
                  setHelpModalOpen(true);
                }}
                className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors hover:bg-slate-100 dark:hover:bg-white/[0.06]"
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <BookOpen className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" />
                  <span className="min-w-0">
                    <span className="block font-medium text-slate-900 dark:text-slate-100">
                      How GlassShark measures
                    </span>
                    <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                      What each page shows and where the number comes from
                    </span>
                  </span>
                </span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setSettingsMenuOpen(false);
                  setAboutModalOpen(true);
                }}
                className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors hover:bg-slate-100 dark:hover:bg-white/[0.06]"
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Info className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" />
                  <span className="min-w-0">
                    <span className="block font-medium text-slate-900 dark:text-slate-100">
                      About GlassShark
                    </span>
                    <span className="block font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                      v{currentAppVersion}
                      {updateBadgeVersion ? ` · v${updateBadgeVersion} available` : ' · GitHub & Build Info'}
                    </span>
                  </span>
                </span>
                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              </button>
            </div>
          </div>
        )}
      </div>

      <button
        type="button"
        onClick={handleToggleLockdown}
        className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
          isLockdown
            ? 'bg-emerald-600 text-white hover:bg-emerald-500'
            : 'border border-slate-300 bg-slate-100/80 text-slate-800 hover:border-amber-500/60 hover:bg-amber-500/12 hover:text-amber-800 dark:border-white/15 dark:bg-white/[0.06] dark:text-slate-100 dark:hover:border-amber-400/50 dark:hover:bg-amber-500/15 dark:hover:text-amber-300'
        }`}
        title={
          isLockdown
            ? 'Resume normal outbound Internet traffic on this PC'
            : 'Temporarily pause all outbound PC network traffic without changing your saved app rules'
        }
      >
        {isLockdown ? (
          <>
            <LanOnIcon className="h-3.5 w-3.5" />
            Resume Internet
          </>
        ) : (
          <>
            <LanOffIcon className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
            Pause Internet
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
      {isLockdown && (
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/35 bg-amber-500/[0.08] px-4 py-2.5 text-xs">
          <div className="flex items-center gap-2.5">
            <LanOffIcon className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <div>
              <span className="font-semibold text-amber-900 dark:text-amber-200">
                Internet paused on this PC
              </span>
              <span className="ml-2 text-amber-800/80 dark:text-amber-300/80">
                Outbound traffic is temporarily on hold while your individual app firewall rules remain untouched.
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={handleToggleLockdown}
            className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white whitespace-nowrap hover:bg-emerald-500"
          >
            <LanOnIcon className="h-3.5 w-3.5" />
            Resume Internet
          </button>
        </div>
      )}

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

      <PageLegend
        tab={activeTab}
        onOpenHelp={(tab) => {
          setHelpFocusTab(tab);
          setHelpModalOpen(true);
        }}
      />

      {activeTab === 'graph' && (
        <GraphView
          apps={monitor.apps}
          byteAccounting={monitor.byteAccounting}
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
          vpnStatus={monitor.vpnStatus}
          onTogglePause={() => monitor.setIsPaused((p) => !p)}
          onToggleAppBlock={monitor.toggleAppBlock}
          onToggleHostBlock={monitor.toggleHostBlock}
          onAddIpRule={handleAddIpRuleFromAction}
          onInspectApp={(id) => setInspectedAppId(id)}
        />
      )}

      {activeTab === 'firewall' && (
        <FirewallView
          apps={monitor.apps}
          decisionNotes={decisionNotes.notes}
          customRules={monitor.customRules}
          firewallMode={monitor.firewallMode}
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
          byteAccounting={monitor.byteAccounting}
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
          onSetDeviceConnectionType={monitor.setDeviceConnectionType}
          onTrustAllDevices={monitor.trustAllDevices}
          isWindowsDesktop={monitor.isWindowsDesktop}
          onBlockIpInFirewall={handleAddIpRuleFromAction}
          eeroStatus={monitor.eeroStatus}
          eeroNodes={monitor.eeroNodes}
          eeroSyncing={monitor.eeroSyncing}
          eeroError={monitor.eeroError}
          routerProvider={routerProvider}
          onOpenRouterSync={() => setRouterSyncModalOpen(true)}
          onStartEeroLogin={monitor.startEeroLogin}
          onVerifyEeroLogin={monitor.verifyEeroLogin}
          onSyncEeroNow={monitor.syncEeroNow}
          onDisconnectEero={monitor.disconnectEero}
          onClearEeroError={monitor.clearEeroError}
        />
      )}

      {activeTab === 'performance' && (
        <PerformanceView
          devices={monitor.devices}
          tokens={tokens}
          isWindowsDesktop={monitor.isWindowsDesktop}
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
          aiConfig={aiConfig}
          onOpenAiSettings={() => setAiSettingsModalOpen(true)}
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
        modeLabel="Normal"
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
                {monitor.firewallMode === 'block-all' ? 'Internet Paused' : 'Click to Block'}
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
        }}
        onAddIpRule={(ip, appName) =>
          handleAddIpRuleFromAction(ip, `Blocked remote IP for ${appName}`)
        }
        decisionNote={decisionNotes.getNote(inspectedApp)}
        onSaveDecisionNote={(text, decision) =>
          decisionNotes.saveNote(inspectedApp, text, decision)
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
        onConfigChanged={(cfg) => {
          if (typeof cfg.currentVersion === 'string' && cfg.currentVersion) {
            setCurrentAppVersion(cfg.currentVersion);
          }
          if (typeof cfg.checkIntervalMinutes === 'number') {
            setUpdaterCheckInterval(cfg.checkIntervalMinutes);
          }
          if (typeof cfg.autoInstallUpdates === 'boolean') {
            setUpdaterAutoInstall(cfg.autoInstallUpdates);
          }
          if (typeof cfg.repo === 'string') {
            setUpdaterRepoConfigured(Boolean(cfg.repo));
          }
        }}
      />

      {lockdownConfirmOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-sm"
          onClick={() => setLockdownConfirmOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label="Confirm Pause Internet"
        >
          <div
            className="w-full max-w-md overflow-hidden rounded-xl border border-amber-500/35 bg-white text-slate-900 shadow-2xl dark:border-amber-400/30 dark:bg-[#0E131D] dark:text-slate-100"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3 border-b border-slate-200 px-5 py-4 dark:border-white/10">
              <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-amber-500/15 text-amber-600 dark:text-amber-400">
                <LanOffIcon className="h-4 w-4" />
              </div>
              <div>
                <h2 className="text-sm font-semibold tracking-tight">
                  Pause All Outbound Internet?
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                  This activates a dual-stack <strong>IPv4 + IPv6 Windows Defender Firewall</strong>{' '}
                  lockdown rule blocking all outbound connections on this PC.
                </p>
              </div>
            </div>
            <div className="px-5 py-3.5 text-xs text-slate-600 dark:text-slate-300">
              Because it is enforced in Windows Firewall, the lockdown{' '}
              <span className="font-semibold text-slate-900 dark:text-white">
                persists even if you close GlassShark
              </span>{' '}
              until you click <strong>Resume Internet</strong>. Your per-app firewall rules remain
              unchanged.
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50/70 px-5 py-3 dark:border-white/10 dark:bg-white/[0.02]">
              <button
                type="button"
                onClick={() => setLockdownConfirmOpen(false)}
                className="rounded-md border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-white/15 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-white/10"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmEnableLockdown}
                className="inline-flex items-center gap-1.5 rounded-md bg-amber-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-amber-500"
              >
                <LanOffIcon className="h-3.5 w-3.5" />
                Pause Internet
              </button>
            </div>
          </div>
        </div>
      )}

      <UpdatePromptModal
        prompt={pendingUpdatePrompt}
        onDelay={() => setPendingUpdatePrompt(null)}
        onInstallStarted={(version) => setAutoInstallingVersion(version)}
        onInstallFailed={() => setAutoInstallingVersion(null)}
      />

      <EeroConnectModal
        open={routerSyncModalOpen}
        tokens={tokens}
        isWindowsDesktop={monitor.isWindowsDesktop}
        eeroStatus={monitor.eeroStatus}
        eeroNodes={monitor.eeroNodes}
        eeroSyncing={monitor.eeroSyncing}
        eeroError={monitor.eeroError}
        onClose={() => setRouterSyncModalOpen(false)}
        onStartLogin={monitor.startEeroLogin}
        onVerifyLogin={monitor.verifyEeroLogin}
        onSyncNow={monitor.syncEeroNow}
        onDisconnect={monitor.disconnectEero}
        onClearError={monitor.clearEeroError}
      />

      <HelpModal
        open={helpModalOpen}
        focusTab={helpFocusTab}
        onClose={() => setHelpModalOpen(false)}
      />

      <AboutModal
        open={aboutModalOpen}
        onClose={() => setAboutModalOpen(false)}
        tokens={tokens}
        isWindowsDesktop={monitor.isWindowsDesktop}
        isAdmin={monitor.isAdmin}
        updateBadgeVersion={updateBadgeVersion}
        routerProvider={routerProvider}
        eeroStatus={monitor.eeroStatus}
        eeroNodes={monitor.eeroNodes}
        onOpenUpdates={() => setUpdateModalOpen(true)}
        onOpenRouterSync={() => setRouterSyncModalOpen(true)}
      />

      <AiSettingsModal
        open={aiSettingsModalOpen}
        onClose={() => setAiSettingsModalOpen(false)}
        onConfigSaved={(cfg) => setAiConfig(cfg)}
      />

      <DesktopSetupModal
        open={desktopSetupModalOpen}
        isFirstLaunch={desktopSetupFirstLaunch}
        onClose={() => {
          setDesktopSetupModalOpen(false);
          setDesktopSetupFirstLaunch(false);
          try {
            localStorage.setItem('glassshark_desktop_setup_seen_v1', '1');
          } catch {
            // ignore
          }
        }}
      />

      <ThreatInterventionPopup
        popups={monitor.threatPopups}
        apps={monitor.apps}
        tokens={tokens}
        aiConfig={aiConfig}
        onKeepBlocked={monitor.confirmThreatBlock}
        onAllowOverride={monitor.overrideAutoBlock}
        onBlockAnomaly={(popupId, appId, alertId) => {
          monitor.setAppFirewallState(appId, 'blocked');
          monitor.confirmThreatBlock(popupId, alertId);
        }}
        onDismiss={monitor.dismissThreatPopup}
        onInspectApp={(id) => setInspectedAppId(id)}
        onOpenAiSettings={() => setAiSettingsModalOpen(true)}
        onOpenAlerts={() => setActiveTab('alerts')}
      />
    </>
  );
}
