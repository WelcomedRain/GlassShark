import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Cable,
  Check,
  CheckCheck,
  Cpu,
  Edit3,
  Globe,
  HardDrive,
  Laptop,
  LayoutGrid,
  Monitor,
  Network,
  Printer,
  Radar,
  Router,
  Search,
  ShieldAlert,
  ShieldBan,
  ShieldCheck,
  Smartphone,
  Tv,
  Wifi,
  X,
} from 'lucide-react';
import { usePersistentState } from '../hooks/usePersistentState';
import type { EeroNodeInfo, EeroStatus, EeroSyncResult } from '../types/desktop';
import { NetworkDevice } from '../types/network';
import { ThemeTokens } from '../types/theme';
import { formatBytes, formatRelativeTime, formatSpeed } from '../utils/format';
import { EeroConnectModal } from './EeroConnectModal';

interface LanActivityMapViewProps {
  devices: NetworkDevice[];
  isScanning: boolean;
  tokens: ThemeTokens;
  isWindowsDesktop?: boolean;
  isFocusMode?: boolean;
  subTabSwitcher?: React.ReactNode;
  onScanNetwork: () => void;
  onToggleTrust: (deviceId: string) => void;
  onToggleBlock: (deviceId: string) => void;
  onToggleDestinationBlock: (deviceId: string, destinationId: string) => void;
  onRenameDevice: (deviceId: string, name: string) => void;
  onSetDeviceType?: (deviceId: string, type: NetworkDevice['type']) => void;
  onSetDeviceConnectionType?: (
    deviceId: string,
    conn: NetworkDevice['connectionType']
  ) => void;
  onTrustAllDevices?: () => void;
  onBlockIpInFirewall: (ip: string, note: string) => void;
  eeroStatus?: EeroStatus | null;
  eeroNodes?: EeroNodeInfo[];
  eeroSyncing?: boolean;
  eeroError?: string | null;
  routerProvider?: 'none' | 'eero';
  onOpenRouterSync?: () => void;
  onStartEeroLogin?: (identifier: string) => Promise<EeroSyncResult>;
  onVerifyEeroLogin?: (code: string) => Promise<EeroSyncResult>;
  onSyncEeroNow?: () => Promise<EeroSyncResult>;
  onDisconnectEero?: () => Promise<void>;
  onClearEeroError?: () => void;
}

const DEVICE_TYPES: NetworkDevice['type'][] = [
  'Router',
  'Workstation',
  'Laptop',
  'Phone',
  'Media',
  'NAS',
  'IoT',
  'Printer',
  'Unknown',
];

const CONNECTION_TYPES: NetworkDevice['connectionType'][] = [
  'Ethernet',
  'Wi-Fi',
  'Wi-Fi 6E',
  'Wi-Fi 6',
  'Wi-Fi 5',
];

type DeviceSortKey = 'bandwidth' | 'ip' | 'latency' | 'name' | 'trust';
type DeviceFilterKey = 'all' | 'wired' | 'wifi' | 'unlabeled' | 'flagged';
type TopologyDisplayMode = 'radial' | 'matrix';

const DeviceTypeGlyph: React.FC<{
  type: NetworkDevice['type'];
  className?: string;
}> = ({ type, className = 'h-4 w-4' }) => {
  switch (type) {
    case 'Router':
      return <Router className={className} />;
    case 'Workstation':
      return <Monitor className={className} />;
    case 'Laptop':
      return <Laptop className={className} />;
    case 'Phone':
      return <Smartphone className={className} />;
    case 'NAS':
      return <HardDrive className={className} />;
    case 'Media':
      return <Tv className={className} />;
    case 'Printer':
      return <Printer className={className} />;
    case 'IoT':
      return <Cpu className={className} />;
    default:
      return <Wifi className={className} />;
  }
};

// Lightweight crisp inline SVG paths rendered inside radial topology nodes (no DOM foreignObject quirks)
const NodeGlyphSvg: React.FC<{
  type: NetworkDevice['type'];
  color: string;
}> = ({ type, color }) => {
  const strokeProps = {
    fill: 'none',
    stroke: color,
    strokeWidth: 1.65,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
  };

  switch (type) {
    case 'Workstation':
      return (
        <g {...strokeProps}>
          <rect x="-7" y="-6" width="14" height="9.5" rx="1.5" />
          <line x1="-3.5" y1="6.5" x2="3.5" y2="6.5" />
          <line x1="0" y1="3.5" x2="0" y2="6.5" />
        </g>
      );
    case 'Laptop':
      return (
        <g {...strokeProps}>
          <rect x="-6.5" y="-5.5" width="13" height="8.5" rx="1.2" />
          <line x1="-8.5" y1="5.5" x2="8.5" y2="5.5" />
        </g>
      );
    case 'Phone':
      return (
        <g {...strokeProps}>
          <rect x="-4.5" y="-7" width="9" height="14" rx="1.8" />
          <line x1="-1.2" y1="4.5" x2="1.2" y2="4.5" />
        </g>
      );
    case 'Media':
      return (
        <g {...strokeProps}>
          <rect x="-7.5" y="-5.5" width="15" height="10" rx="1.5" />
          <polygon points="-1.5,-2.5 3,0 -1.5,2.5" fill={color} stroke="none" />
        </g>
      );
    case 'NAS':
      return (
        <g {...strokeProps}>
          <rect x="-6.5" y="-6.5" width="13" height="5.5" rx="1.2" />
          <rect x="-6.5" y="1" width="13" height="5.5" rx="1.2" />
          <circle cx="-3.5" cy="-3.8" r="0.8" fill={color} stroke="none" />
          <circle cx="-3.5" cy="3.8" r="0.8" fill={color} stroke="none" />
        </g>
      );
    case 'Printer':
      return (
        <g {...strokeProps}>
          <rect x="-7" y="-2.5" width="14" height="6.5" rx="1.2" />
          <path d="M-4,-2.5 V-6 H4 V-2.5" />
          <rect x="-4" y="1.5" width="8" height="4.5" rx="0.5" />
        </g>
      );
    case 'IoT':
      return (
        <g {...strokeProps}>
          <rect x="-4.5" y="-4.5" width="9" height="9" rx="1.5" />
          <line x1="-2" y1="-7.2" x2="-2" y2="-4.5" />
          <line x1="2" y1="-7.2" x2="2" y2="-4.5" />
          <line x1="-2" y1="4.5" x2="-2" y2="7.2" />
          <line x1="2" y1="4.5" x2="2" y2="7.2" />
          <line x1="-7.2" y1="-2" x2="-4.5" y2="-2" />
          <line x1="4.5" y1="2" x2="7.2" y2="2" />
        </g>
      );
    default:
      return (
        <g {...strokeProps}>
          <path d="M-6.5,-1.5 A9,9 0 0 1 6.5,-1.5" />
          <path d="M-4,1.5 A5.5,5.5 0 0 1 4,1.5" />
          <circle cx="0" cy="4.5" r="1.1" fill={color} stroke="none" />
        </g>
      );
  }
};

function ipToNumber(ip: string): number {
  const parts = ip.split('.').map((n) => parseInt(n, 10) || 0);
  if (parts.length !== 4) return 0;
  return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
}

function isWirelessLink(conn: NetworkDevice['connectionType']): boolean {
  return conn !== 'Ethernet';
}

function isGenericDeviceName(dev: NetworkDevice): boolean {
  if (dev.isCustomNamed) return false;
  return /^(Host \.|Network Device|LAN Device|Mobile Device ·|Unidentified)/i.test(dev.name);
}

function formatLinkLabel(dev: NetworkDevice): string {
  const base =
    dev.connectionType === 'Ethernet'
      ? 'Ethernet'
      : dev.wifiBand
        ? `${dev.connectionType} (${dev.wifiBand})`
        : dev.connectionType;
  if (dev.connectionConfidence === 'estimated') return `${base} (Est.)`;
  return base;
}

export const LanActivityMapView: React.FC<LanActivityMapViewProps> = ({
  devices,
  isScanning,
  tokens,
  isWindowsDesktop = false,
  isFocusMode = false,
  subTabSwitcher,
  onScanNetwork,
  onToggleTrust,
  onToggleBlock,
  onToggleDestinationBlock,
  onRenameDevice,
  onSetDeviceType,
  onSetDeviceConnectionType,
  onTrustAllDevices,
  onBlockIpInFirewall,
  eeroStatus = null,
  eeroNodes = [],
  eeroSyncing = false,
  eeroError = null,
  routerProvider = 'none',
  onOpenRouterSync,
  onStartEeroLogin,
  onVerifyEeroLogin,
  onSyncEeroNow,
  onDisconnectEero,
  onClearEeroError,
}) => {
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [hoveredDeviceId, setHoveredDeviceId] = useState<string | null>(null);
  const [eeroModalOpen, setEeroModalOpen] = useState(false);
  const [displayMode, setDisplayMode] = usePersistentState<TopologyDisplayMode>(
    'glassshark_lan_displayMode_v1',
    'radial'
  );
  const [sortBy, setSortBy] = usePersistentState<DeviceSortKey>(
    'glassshark_lan_sortBy_v2',
    'bandwidth'
  );
  const [deviceFilter, setDeviceFilter] = usePersistentState<DeviceFilterKey>(
    'glassshark_lan_filter_v2',
    'all'
  );
  const [deviceSearch, setDeviceSearch] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  const autoScanTriggeredRef = useRef(false);

  // Automatically trigger one deep multi-protocol discovery sweep on Windows when opening Devices if only basic ARP exists
  useEffect(() => {
    if (!isWindowsDesktop || autoScanTriggeredRef.current || isScanning) return;
    const hasDeepData = devices.some(
      (d) => (d.discoverySources && d.discoverySources.length > 1) || Boolean(d.openServices?.length)
    );
    if (!hasDeepData) {
      autoScanTriggeredRef.current = true;
      onScanNetwork();
    }
  }, [isWindowsDesktop, devices, isScanning, onScanNetwork]);

  const routerDevice = useMemo(
    () =>
      devices.find((d) => d.type === 'Router') ??
      devices.find((d) => d.ip.endsWith('.1') || d.ip.endsWith('.254')) ??
      devices[0],
    [devices]
  );

  const clientDevices = useMemo(() => {
    const list = devices.filter((d) => d.id !== routerDevice?.id);
    // Keep This PC first, then Ethernet/trusted/named devices, then sorted by IP for a calm deterministic map
    return [...list].sort((a, b) => {
      const aLocal = a.id === 'win-local-host' || a.latencyMs === 0 ? 1 : 0;
      const bLocal = b.id === 'win-local-host' || b.latencyMs === 0 ? 1 : 0;
      if (aLocal !== bLocal) return bLocal - aLocal;
      const aWired = a.connectionType === 'Ethernet' ? 1 : 0;
      const bWired = b.connectionType === 'Ethernet' ? 1 : 0;
      if (aWired !== bWired) return bWired - aWired;
      return ipToNumber(a.ip) - ipToNumber(b.ip);
    });
  }, [devices, routerDevice]);

  const totalLanIn = devices.reduce((s, d) => s + d.inBps, 0);
  const totalLanOut = devices.reduce((s, d) => s + d.outBps, 0);
  const totalLanBps = totalLanIn + totalLanOut;

  const wiredCount = devices.filter((d) => d.connectionType === 'Ethernet').length;
  const wifiCount = devices.length - wiredCount;
  const identifiedCount = devices.filter((d) => !isGenericDeviceName(d)).length;
  const untrustedCount = devices.filter((d) => !d.trusted && !d.blocked).length;
  const suspiciousOrBlockedCount = devices.filter(
    (d) =>
      d.blocked || d.activeDestinations.some((dst) => dst.suspicious && !dst.blocked)
  ).length;

  const selectedDevice = useMemo(() => {
    const found = devices.find((d) => d.id === selectedDeviceId);
    if (found) return found;
    return (
      devices.find((d) => d.id === 'win-local-host') ??
      clientDevices[0] ??
      routerDevice ??
      null
    );
  }, [devices, selectedDeviceId, clientDevices, routerDevice]);

  const hoveredDevice = useMemo(
    () => (hoveredDeviceId ? devices.find((d) => d.id === hoveredDeviceId) ?? null : null),
    [devices, hoveredDeviceId]
  );

  const sortedDevices = useMemo(() => {
    const q = deviceSearch.trim().toLowerCase();
    const filtered = devices.filter((d) => {
      if (deviceFilter === 'wired' && d.connectionType !== 'Ethernet') return false;
      if (deviceFilter === 'wifi' && d.connectionType === 'Ethernet') return false;
      if (deviceFilter === 'unlabeled' && !isGenericDeviceName(d)) return false;
      if (
        deviceFilter === 'flagged' &&
        !(d.blocked || !d.trusted || d.activeDestinations.some((dst) => dst.suspicious))
      ) {
        return false;
      }
      if (!q) return true;
      return (
        d.name.toLowerCase().includes(q) ||
        d.ip.toLowerCase().includes(q) ||
        d.mac.toLowerCase().includes(q) ||
        d.vendor.toLowerCase().includes(q) ||
        d.type.toLowerCase().includes(q) ||
        (d.discoveredName || '').toLowerCase().includes(q) ||
        (d.openServices || []).some((s) => s.toLowerCase().includes(q))
      );
    });

    return [...filtered].sort((a, b) => {
      if (sortBy === 'ip') return ipToNumber(a.ip) - ipToNumber(b.ip);
      if (sortBy === 'latency') return a.latencyMs - b.latencyMs;
      if (sortBy === 'name') return a.name.localeCompare(b.name);
      if (sortBy === 'trust') return Number(a.trusted) - Number(b.trusted);
      const bpsDiff = b.inBps + b.outBps - (a.inBps + a.outBps);
      if (bpsDiff !== 0) return bpsDiff;
      return ipToNumber(a.ip) - ipToNumber(b.ip);
    });
  }, [devices, sortBy, deviceFilter, deviceSearch]);

  const maxClientBps = Math.max(
    100_000,
    ...clientDevices.map((d) => d.inBps + d.outBps)
  );

  // Hybrid Center Backbone Spine + Wired (Left) / Wi-Fi (Right) Wings Geometry:
  // Stacks WAN -> Primary Gateway -> synced eero Mesh Nodes vertically down the center spine
  // so troubleshooting node outages is instant, while keeping Wired Ethernet on the left wing
  // and Wireless Wi-Fi on the right wing with full-contrast device cards and zero text clipping.
  const topologyGeometry = useMemo(() => {
    const width = isFocusMode ? 1020 : 1140;
    const cx = width / 2;
    const hubW = isFocusMode ? 204 : 228;
    const hubH = isFocusMode ? 78 : 84;
    const devW = isFocusMode ? 228 : 268;
    const devH = isFocusMode ? 44 : 48;
    const leftCardX = isFocusMode ? 18 : 28;
    const rightCardX = width - leftCardX - devW;

    // Build center backbone hubs (Primary Gateway + any synced secondary eero mesh nodes)
    type BackboneHub = {
      id: string;
      key: string;
      name: string;
      ip: string;
      meta: string;
      isPrimary: boolean;
      y: number;
      deviceId?: string;
    };

    const rawHubs: Omit<BackboneHub, 'y'>[] = [];
    if (eeroNodes.length > 0) {
      const sortedEero = [...eeroNodes].sort((a, b) => Number(b.isGateway) - Number(a.isGateway));
      sortedEero.forEach((node, idx) => {
        const isPrimary = idx === 0 || Boolean(node.isGateway);
        rawHubs.push({
          id: `hub-eero-${node.id || idx}`,
          key: (node.location || '').toLowerCase(),
          name: node.location || (isPrimary ? 'eero Primary Gateway' : `eero Mesh Node ${idx + 1}`),
          ip: node.ip || (isPrimary ? routerDevice?.ip || '192.168.4.1' : 'Mesh Node'),
          meta: isPrimary
            ? 'Gateway · Switch + Wi-Fi'
            : `${node.wired ? 'Ethernet Backhaul' : 'Wireless Mesh'} · ${node.connectedClientsCount ?? 0} clients`,
          isPrimary,
          deviceId: isPrimary ? routerDevice?.id : undefined,
        });
      });
    } else if (routerDevice) {
      rawHubs.push({
        id: `hub-router-${routerDevice.id}`,
        key: '',
        name: routerDevice.name.length > 22 ? 'eero Router' : routerDevice.name,
        ip: routerDevice.ip,
        meta: `Gateway · ${clientDevices.length} connected clients`,
        isPrimary: true,
        deviceId: routerDevice.id,
      });
    }

    const matchHubIndex = (dev: NetworkDevice): number => {
      if (rawHubs.length <= 1) return 0;
      const nodeName = (dev.eeroNodeName || '').trim().toLowerCase();
      if (!nodeName) return 0;
      const idx = rawHubs.findIndex(
        (h) => h.key && (h.key === nodeName || h.key.includes(nodeName) || nodeName.includes(h.key))
      );
      return idx >= 0 ? idx : 0;
    };

    // Balance devices evenly across left & right wings so skewed ratios (e.g., 18 Wi-Fi + 4 Wired)
    // never leave one side empty or push devices off-screen. Wired Ethernet devices are grouped
    // first at the top of the left wing, and both sides stay ordered by their attached backbone hub
    // so every link connects accurately to its Primary Gateway or Mesh Node.
    const wiredDevs = clientDevices
      .filter((d) => !isWirelessLink(d.connectionType))
      .sort((a, b) => matchHubIndex(a) - matchHubIndex(b));
    const wifiDevs = clientDevices
      .filter((d) => isWirelessLink(d.connectionType))
      .sort((a, b) => matchHubIndex(a) - matchHubIndex(b));

    const targetPerSide = Math.ceil(clientDevices.length / 2);
    const leftDevs: NetworkDevice[] = [...wiredDevs];
    const rightDevs: NetworkDevice[] = [];

    wifiDevs.forEach((dev) => {
      if (leftDevs.length < targetPerSide && rightDevs.length >= leftDevs.length) {
        leftDevs.push(dev);
      } else if (rightDevs.length < targetPerSide) {
        rightDevs.push(dev);
      } else {
        leftDevs.push(dev);
      }
    });

    // Keep each wing ordered vertically by its attached backbone hub (and wired first on left)
    leftDevs.sort((a, b) => {
      const hubDiff = matchHubIndex(a) - matchHubIndex(b);
      if (hubDiff !== 0) return hubDiff;
      return Number(isWirelessLink(a.connectionType)) - Number(isWirelessLink(b.connectionType));
    });
    rightDevs.sort((a, b) => matchHubIndex(a) - matchHubIndex(b));

    const maxWingCount = Math.max(1, leftDevs.length, rightDevs.length);
    const rowStep = maxWingCount > 12 ? 54 : 58;
    const topStartY = 104;
    const wingSpanH = (maxWingCount - 1) * rowStep;
    const minSpineSpanH = Math.max(1, rawHubs.length - 1) * 156;
    const contentSpanH = Math.max(wingSpanH, minSpineSpanH, 200);
    const height = Math.max(380, Math.round(topStartY + contentSpanH + 54));
    const cy = Math.round(topStartY + contentSpanH / 2);

    const hubs: BackboneHub[] = rawHubs.map((h, i) => {
      const y =
        rawHubs.length === 1
          ? cy
          : Math.round(
              topStartY + 34 + (i / (rawHubs.length - 1)) * Math.max(132, contentSpanH - 68)
            );
      return { ...h, y };
    });

    const placeWing = (list: NetworkDevice[], side: 'left' | 'right') => {
      const n = list.length;
      const totalH = (n - 1) * rowStep;
      const startY = Math.max(topStartY, Math.round(cy - totalH / 2));
      return list.map((dev, i) => {
        const y = n === 1 ? cy : startY + i * rowStep;
        const hubIndex = matchHubIndex(dev);
        const hub = hubs[hubIndex] ?? hubs[0];
        const hubY = hub ? hub.y : cy;
        const startX = side === 'left' ? cx - hubW / 2 : cx + hubW / 2;
        const endX = side === 'left' ? leftCardX + devW : rightCardX;
        const midX = (startX + endX) / 2;
        const pathD = `M ${startX} ${hubY} C ${midX} ${hubY}, ${midX} ${y}, ${endX} ${y}`;
        return {
          dev,
          x: side === 'left' ? leftCardX : rightCardX,
          y,
          side,
          hubId: hub?.id ?? 'hub-primary',
          pathD,
        };
      });
    };

    const nodes = [...placeWing(leftDevs, 'left'), ...placeWing(rightDevs, 'right')];

    return {
      width,
      height,
      cx,
      cy,
      hubW,
      hubH,
      devW,
      devH,
      leftCardX,
      rightCardX,
      leftCount: leftDevs.length,
      rightCount: rightDevs.length,
      wiredCount: wiredDevs.length,
      wifiCount: wifiDevs.length,
      hubs,
      nodes,
    };
  }, [clientDevices, eeroNodes, routerDevice]);

  // Grouped lanes for Matrix View
  const groupedLanes = useMemo(() => {
    const groups: {
      id: string;
      title: string;
      subtitle: string;
      items: NetworkDevice[];
    }[] = [
      {
        id: 'core',
        title: 'Gateway & Computers',
        subtitle: 'Router, workstations, laptops, and local storage',
        items: devices.filter((d) =>
          ['Router', 'Workstation', 'Laptop', 'NAS', 'Printer'].includes(d.type)
        ),
      },
      {
        id: 'mobile-media',
        title: 'Phones, TVs & Media',
        subtitle: 'Mobile devices, streaming boxes, and speakers',
        items: devices.filter((d) => ['Phone', 'Media'].includes(d.type)),
      },
      {
        id: 'iot',
        title: 'Smart Home & IoT',
        subtitle: 'Cameras, thermostats, hubs, and sensors',
        items: devices.filter((d) => d.type === 'IoT'),
      },
      {
        id: 'other',
        title: 'Unclassified Devices',
        subtitle: 'Rename and assign a category to organize these hosts',
        items: devices.filter((d) => d.type === 'Unknown'),
      },
    ];
    return groups.filter((g) => g.items.length > 0);
  }, [devices]);

  const startEdit = (dev: NetworkDevice) => {
    setEditingId(dev.id);
    setDraftName(dev.name);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setDraftName('');
  };

  const commitEdit = (devId: string) => {
    if (draftName.trim()) {
      onRenameDevice(devId, draftName);
    }
    setEditingId(null);
  };

  const sparklinePath = useMemo(() => {
    if (!selectedDevice || selectedDevice.historyBps.length < 2) return '';
    const pts = selectedDevice.historyBps;
    const maxV = Math.max(50_000, ...pts);
    return pts
      .map((v, i) => {
        const x = (i / (pts.length - 1)) * 280;
        const y = 44 - (v / maxV) * 38;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  }, [selectedDevice]);

  return (
    <div className={isFocusMode ? 'flex flex-1 min-h-0 h-full flex-col overflow-hidden' : 'space-y-4'}>
      {/* Unified Top KPI Summary + Connected Devices / Subnet Scanner Switcher on one compact row */}
      {!isFocusMode && (
      <div
        className={`flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between border-b ${tokens.border} pb-3.5`}
      >
        <div className="grid flex-1 grid-cols-2 gap-x-6 gap-y-2.5 sm:grid-cols-4">
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Connected Devices</div>
            <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums">
              {devices.length}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              {wiredCount} Ethernet · {wifiCount} Wi-Fi
            </div>
          </div>

          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Identified &amp; Labeled</div>
            <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-sky-600 dark:text-sky-400">
              {identifiedCount} / {devices.length}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              {devices.length - identifiedCount === 0
                ? 'All devices named or fingerprinted'
                : `${devices.length - identifiedCount} awaiting friendly name`}
            </div>
          </div>

          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Host Throughput</div>
            <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums">
              {formatSpeed(totalLanBps)}
            </div>
            <div className="font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
              <span className="text-sky-600 dark:text-sky-400">↓ {formatSpeed(totalLanIn)}</span>
              {' · '}
              <span className="text-amber-600 dark:text-amber-400">↑ {formatSpeed(totalLanOut)}</span>
            </div>
          </div>

          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">Network Trust Posture</div>
            <div
              className={`mt-0.5 font-mono text-lg font-semibold tabular-nums ${
                suspiciousOrBlockedCount > 0
                  ? 'text-red-600 dark:text-red-400'
                  : untrustedCount > 0
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-emerald-600 dark:text-emerald-400'
              }`}
            >
              {suspiciousOrBlockedCount > 0
                ? `${suspiciousOrBlockedCount} Flagged`
                : untrustedCount > 0
                  ? `${untrustedCount} Unverified`
                  : 'All Verified'}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              {untrustedCount > 0 && onTrustAllDevices ? (
                <button
                  type="button"
                  onClick={onTrustAllDevices}
                  className="text-sky-600 hover:underline dark:text-sky-400 font-medium"
                >
                  Mark all {devices.length} devices trusted
                </button>
              ) : (
                'MAC-verified home inventory'
              )}
            </div>
          </div>
        </div>

        {subTabSwitcher && (
          <div className="shrink-0 xl:pl-5 xl:border-l xl:border-slate-200/80 dark:xl:border-white/[0.08]">
            {subTabSwitcher}
          </div>
        )}
      </div>
      )}

      {/* Full-Width Interactive Topology Map / Matrix */}
      <section
        className={
          isFocusMode
            ? `flex flex-1 min-h-0 flex-col overflow-y-auto ${tokens.surface}`
            : `flex flex-col rounded-xl border ${tokens.surface} overflow-hidden`
        }
      >
          <div
            className={`flex flex-wrap items-center justify-between gap-2.5 border-b ${tokens.border} px-4 py-3`}
          >
            <div>
              <h2 className="text-sm font-semibold">
                {displayMode === 'radial'
                  ? 'Local Network Topology'
                  : 'Grouped Device Matrix'}
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {isScanning
                  ? 'Sweeping subnet via ARP, Router DNS, mDNS, UPnP/SSDP & NetBIOS...'
                  : 'Solid line = Ethernet · Dashed line = Wi-Fi · Click any node to inspect or rename'}
              </p>
            </div>

            <div className="flex items-center gap-2">
              <div className={`inline-flex items-center rounded-md p-0.5 ${tokens.segmentedBg}`}>
                <button
                  type="button"
                  onClick={() => setDisplayMode('radial')}
                  className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                    displayMode === 'radial'
                      ? tokens.segmentedActive
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  <Network className="h-3.5 w-3.5" />
                  Topology
                </button>
                <button
                  type="button"
                  onClick={() => setDisplayMode('matrix')}
                  className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                    displayMode === 'matrix'
                      ? tokens.segmentedActive
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  <LayoutGrid className="h-3.5 w-3.5" />
                  Matrix
                </button>
              </div>

              {(routerProvider === 'eero' || eeroStatus?.connected) && (
                <button
                  type="button"
                  onClick={() => {
                    if (onOpenRouterSync) {
                      onOpenRouterSync();
                    } else {
                      setEeroModalOpen(true);
                    }
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                    eeroStatus?.connected
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/15 dark:text-emerald-300'
                      : `${tokens.border} text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/5`
                  }`}
                  title={
                    eeroStatus?.connected
                      ? `Connected to eero${eeroStatus.networkName ? ` (${eeroStatus.networkName})` : ''}`
                      : 'Connect your eero router account to import device names, Wired/Wi-Fi bands, and mesh nodes'
                  }
                >
                  <Router className="h-3.5 w-3.5" />
                  {eeroStatus?.connected
                    ? eeroSyncing
                      ? 'Syncing eero...'
                      : `eero${eeroNodes.length > 0 ? ` (${eeroNodes.length} nodes)` : ' Synced'}`
                    : 'Connect eero'}
                </button>
              )}

              <button
                type="button"
                onClick={onScanNetwork}
                disabled={isScanning}
                className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white whitespace-nowrap hover:bg-slate-800 disabled:opacity-60 dark:bg-sky-600 dark:hover:bg-sky-500"
              >
                <Radar className={`h-3.5 w-3.5 ${isScanning ? 'animate-spin' : ''}`} />
                {isScanning ? 'Deep Scanning...' : 'Deep Scan'}
              </button>
            </div>
          </div>

          {displayMode === 'radial' ? (
            <div className="relative flex-1 flex flex-col justify-between p-3 min-h-[380px]">
              {/* Hover Telemetry & eero Mesh Summary Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 px-2 pb-1 text-[11px] text-slate-500 dark:text-slate-400 min-h-[20px]">
                {hoveredDevice ? (
                  <div className="flex flex-wrap items-center gap-x-2 text-slate-700 dark:text-slate-200">
                    <span className="font-semibold">{hoveredDevice.name}</span>
                    <span>·</span>
                    <span className="font-mono tabular-nums">{hoveredDevice.ip}</span>
                    <span>·</span>
                    <span>{hoveredDevice.vendor}</span>
                    <span>·</span>
                    <span>{formatLinkLabel(hoveredDevice)}</span>
                    {hoveredDevice.eeroNodeName && (
                      <>
                        <span>·</span>
                        <span className="text-sky-600 dark:text-sky-400">
                          via {hoveredDevice.eeroNodeName}
                        </span>
                      </>
                    )}
                    {hoveredDevice.rxBitrate && (
                      <>
                        <span>·</span>
                        <span className="font-mono tabular-nums">
                          Link {hoveredDevice.rxBitrate}
                        </span>
                      </>
                    )}
                    <span>·</span>
                    <span className="font-mono tabular-nums">
                      {hoveredDevice.latencyMs === 0 ? '<1' : hoveredDevice.latencyMs} ms
                    </span>
                  </div>
                ) : (
                  <span>
                    Gateway {routerDevice?.ip || 'Local Subnet'} · Hover or click any device to inspect its details below
                  </span>
                )}

                {eeroNodes.length > 0 && (
                  <div className="flex flex-wrap items-center gap-x-2 text-[11px] text-slate-500 dark:text-slate-400">
                    <span className="font-medium text-emerald-700 dark:text-emerald-400">
                      eero Mesh:
                    </span>
                    {eeroNodes.map((node, idx) => (
                      <React.Fragment key={node.id}>
                        {idx > 0 && <span aria-hidden="true">·</span>}
                        <span>
                          {node.location}
                          {node.isGateway ? ' (Gateway' : ' ('}
                          {node.connectedClientsCount > 0
                            ? `${node.isGateway ? ' · ' : ''}${node.connectedClientsCount}`
                            : ''}
                          )
                        </span>
                      </React.Fragment>
                    ))}
                  </div>
                )}
              </div>

              {/* No nested scroll trap: full topology expands cleanly so page scrolls smoothly to device details below */}
              <div className="flex-1">
                <div className="flex items-center justify-center px-2">
                  <svg
                    viewBox={`0 0 ${topologyGeometry.width} ${topologyGeometry.height}`}
                    className="w-full max-w-[1260px] h-auto select-none"
                    role="img"
                    aria-label="Local network topology showing router gateway and connected wired and wireless devices"
                  >
                  <defs>
                    <radialGradient id="routerHalo" cx="50%" cy="50%" r="50%">
                      <stop offset="0%" stopColor="#0EA5E9" stopOpacity="0.22" />
                      <stop offset="100%" stopColor="#0EA5E9" stopOpacity="0" />
                    </radialGradient>
                    <linearGradient id="wanTrunkGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#0EA5E9" stopOpacity="0.9" />
                      <stop offset="100%" stopColor="#38BDF8" stopOpacity="0.35" />
                    </linearGradient>
                  </defs>

                  {/* Subtle Wing Summary Headers */}
                  <text
                    x={topologyGeometry.leftCardX + topologyGeometry.devW / 2}
                    y="72"
                    textAnchor="middle"
                    fontSize="11"
                    fontWeight="600"
                    fill={tokens.isDark ? '#94A3B8' : '#64748B'}
                  >
                    {topologyGeometry.wiredCount} ETHERNET · {topologyGeometry.leftCount} DEVICES
                  </text>
                  <text
                    x={topologyGeometry.rightCardX + topologyGeometry.devW / 2}
                    y="72"
                    textAnchor="middle"
                    fontSize="11"
                    fontWeight="600"
                    fill={tokens.isDark ? '#94A3B8' : '#64748B'}
                  >
                    {topologyGeometry.wifiCount} WI-FI · {topologyGeometry.rightCount} DEVICES
                  </text>

                  {/* WAN / Internet Uplink Trunk to Primary Hub */}
                  {topologyGeometry.hubs.length > 0 && (
                    <>
                      <line
                        x1={topologyGeometry.cx}
                        y1={56}
                        x2={topologyGeometry.cx}
                        y2={topologyGeometry.hubs[0].y - topologyGeometry.hubH / 2}
                        stroke="url(#wanTrunkGrad)"
                        strokeWidth="2.8"
                      />
                      {totalLanBps > 1000 && (
                        <circle r="3.2" fill="#38BDF8">
                          <animate
                            attributeName="cy"
                            values={`${topologyGeometry.hubs[0].y - topologyGeometry.hubH / 2 - 2};60;${topologyGeometry.hubs[0].y - topologyGeometry.hubH / 2 - 2}`}
                            dur="2.6s"
                            repeatCount="indefinite"
                          />
                          <animate
                            attributeName="cx"
                            values={`${topologyGeometry.cx};${topologyGeometry.cx}`}
                            dur="2.6s"
                            repeatCount="indefinite"
                          />
                        </circle>
                      )}
                    </>
                  )}

                  {/* Vertical Spine Links between Primary Gateway & Secondary Mesh Nodes */}
                  {topologyGeometry.hubs.slice(1).map((hub, idx) => {
                    const prev = topologyGeometry.hubs[idx];
                    const y1 = prev.y + topologyGeometry.hubH / 2;
                    const y2 = hub.y - topologyGeometry.hubH / 2;
                    const midY = (y1 + y2) / 2;
                    return (
                      <g key={`spine-${hub.id}`}>
                        <line
                          x1={topologyGeometry.cx}
                          y1={y1}
                          x2={topologyGeometry.cx}
                          y2={y2}
                          stroke="#0EA5E9"
                          strokeWidth="2.4"
                          strokeOpacity="0.8"
                        />
                        {y2 - y1 >= 44 && (
                          <g>
                            <rect
                              x={topologyGeometry.cx - 56}
                              y={midY - 10}
                              width="112"
                              height="20"
                              rx="10"
                              fill={tokens.isDark ? '#0F172A' : '#F8FAFC'}
                              stroke={tokens.isDark ? 'rgba(56,189,248,0.45)' : 'rgba(2,132,199,0.4)'}
                              strokeWidth="1.1"
                            />
                            <text
                              x={topologyGeometry.cx}
                              y={midY + 3.5}
                              textAnchor="middle"
                              fontSize="10.5"
                              fontWeight="600"
                              fill={tokens.isDark ? '#38BDF8' : '#0284C7'}
                            >
                              Mesh Backhaul
                            </text>
                          </g>
                        )}
                      </g>
                    );
                  })}

                  {/* Internet / WAN Pill Header */}
                  <g transform={`translate(${topologyGeometry.cx}, 32)`}>
                    <rect
                      x="-110"
                      y="-22"
                      width="220"
                      height="44"
                      rx="22"
                      fill={tokens.isDark ? '#0F172A' : '#FFFFFF'}
                      stroke={tokens.isDark ? 'rgba(56,189,248,0.5)' : 'rgba(2,132,199,0.45)'}
                      strokeWidth="1.5"
                    />
                    <text
                      x="0"
                      y="-3"
                      textAnchor="middle"
                      fontSize="12.5"
                      fontWeight="700"
                      fill={tokens.isDark ? '#F1F5F9' : '#0F172A'}
                    >
                      Internet / WAN Uplink
                    </text>
                    <text
                      x="0"
                      y="13"
                      textAnchor="middle"
                      fontSize="11.5"
                      fontWeight="600"
                      className="font-mono"
                      fill={tokens.isDark ? '#38BDF8' : '#0284C7'}
                    >
                      {formatSpeed(totalLanBps)}
                    </text>
                  </g>

                  {/* Smooth S-Curve Hub-to-Device Links (Zero fading; selected gets bolder stroke) */}
                  {topologyGeometry.nodes.map(({ dev, pathD }) => {
                    const isSelected = selectedDevice?.id === dev.id;
                    const isHovered = hoveredDeviceId === dev.id;
                    const isLocalPc = dev.id === 'win-local-host' || dev.latencyMs === 0;
                    const hasSuspicious = dev.activeDestinations.some(
                      (dst) => dst.suspicious && !dst.blocked
                    );
                    const wireless = isWirelessLink(dev.connectionType);
                    const totalBps = dev.inBps + dev.outBps;

                    const strokeColor = dev.blocked
                      ? '#94A3B8'
                      : hasSuspicious
                        ? '#EF4444'
                        : isLocalPc
                          ? '#0EA5E9'
                          : wireless
                            ? '#6366F1'
                            : '#10B981';

                    const strokeWidth = isSelected || isHovered
                      ? 2.8
                      : totalBps > 50_000
                        ? 2.1
                        : 1.55;

                    return (
                      <g key={`edge-${dev.id}`}>
                        <path
                          d={pathD}
                          fill="none"
                          stroke={strokeColor}
                          strokeWidth={strokeWidth}
                          strokeOpacity={isSelected || isHovered ? 1 : 0.72}
                          strokeDasharray={
                            dev.blocked ? '3 4' : wireless ? '5 4' : undefined
                          }
                        />
                        {totalBps > 10_000 && !dev.blocked && (
                          <circle r={isSelected ? 3.4 : 2.7} fill={strokeColor}>
                            <animateMotion
                              dur={`${Math.max(1.4, 3.2 - Math.min(1.6, totalBps / 2_000_000))}s`}
                              repeatCount="indefinite"
                              path={pathD}
                            />
                          </circle>
                        )}
                      </g>
                    );
                  })}

                  {/* Center Backbone Hub Cards (Roomy Rounded Glass Cards — Zero Text Clipping!) */}
                  {topologyGeometry.hubs.map((hub) => {
                    const isHubSelected =
                      Boolean(hub.deviceId && selectedDevice?.id === hub.deviceId);
                    const attachedCount = topologyGeometry.nodes.filter(
                      (n) => n.hubId === hub.id
                    ).length;
                    const hw = topologyGeometry.hubW;
                    const hh = topologyGeometry.hubH;
                    const cleanHubName =
                      hub.name.length > 20 ? `${hub.name.slice(0, 18)}…` : hub.name;

                    return (
                      <g
                        key={hub.id}
                        transform={`translate(${topologyGeometry.cx}, ${hub.y})`}
                        onClick={() => {
                          if (hub.deviceId) setSelectedDeviceId(hub.deviceId);
                        }}
                        className={hub.deviceId ? 'cursor-pointer' : undefined}
                      >
                        <ellipse rx={hw * 0.62} ry={hh * 0.78} fill="url(#routerHalo)" />
                        <rect
                          x={-hw / 2}
                          y={-hh / 2}
                          width={hw}
                          height={hh}
                          rx="16"
                          fill={tokens.isDark ? '#0F172A' : '#FFFFFF'}
                          stroke="#0EA5E9"
                          strokeWidth={isHubSelected ? 2.8 : 1.8}
                        />
                        <circle
                          cx={-hw / 2 + 28}
                          cy="0"
                          r="17"
                          fill="#0EA5E9"
                          fillOpacity={isHubSelected ? 0.24 : 0.14}
                        />
                        <g transform={`translate(${-hw / 2 + 28}, 0) scale(1.08)`}>
                          <NodeGlyphSvg type="Router" color="#0EA5E9" />
                        </g>
                        <text
                          x={-hw / 2 + 54}
                          y="-14"
                          fontSize="13"
                          fontWeight="700"
                          fill={tokens.isDark ? '#F8FAFC' : '#0F172A'}
                        >
                          {cleanHubName}
                        </text>
                        <text
                          x={-hw / 2 + 54}
                          y="4"
                          fontSize="11.5"
                          className="font-mono"
                          fill={tokens.isDark ? '#94A3B8' : '#475569'}
                        >
                          {hub.ip} · {attachedCount} {attachedCount === 1 ? 'device' : 'devices'}
                        </text>
                        <text
                          x={-hw / 2 + 54}
                          y="22"
                          fontSize="11"
                          fontWeight="600"
                          fill={tokens.isDark ? '#38BDF8' : '#0284C7'}
                        >
                          {hub.meta.length > 26 ? `${hub.meta.slice(0, 24)}…` : hub.meta}
                        </text>
                      </g>
                    );
                  })}

                  {/* Full-Contrast Client Device Cards (Zero dimming; selected gets bold border & icon) */}
                  {topologyGeometry.nodes.map(({ dev, x, y }) => {
                    const isSelected = selectedDevice?.id === dev.id;
                    const isHovered = hoveredDeviceId === dev.id;
                    const isLocalPc = dev.id === 'win-local-host' || dev.latencyMs === 0;
                    const hasSuspicious = dev.activeDestinations.some(
                      (dst) => dst.suspicious && !dst.blocked
                    );
                    const wireless = isWirelessLink(dev.connectionType);

                    const accentColor = dev.blocked
                      ? '#EF4444'
                      : hasSuspicious
                        ? '#EF4444'
                        : isLocalPc
                          ? '#0EA5E9'
                          : !dev.trusted
                            ? '#F59E0B'
                            : wireless
                              ? '#6366F1'
                              : '#10B981';

                    const lastOctet = dev.ip.split('.').pop() || '';
                    const cleanTitle =
                      dev.name.length > 24 ? `${dev.name.slice(0, 22)}…` : dev.name;

                    const liveTotalBps = dev.inBps + dev.outBps;
                    const linkBrief = wireless
                      ? dev.wifiBand
                        ? `Wi-Fi ${dev.wifiBand}`
                        : 'Wi-Fi'
                      : 'Ethernet';
                    const rateOrPing =
                      liveTotalBps > 512
                        ? ` · ${formatSpeed(liveTotalBps)}`
                        : dev.latencyMs > 0
                          ? ` · ${dev.latencyMs}ms`
                          : '';

                    const secondaryMeta = dev.blocked
                      ? `Isolated · .${lastOctet}`
                      : hasSuspicious
                        ? `Flagged · .${lastOctet}`
                        : `${linkBrief} · .${lastOctet}${rateOrPing}`;

                    const dw = topologyGeometry.devW;
                    const dh = topologyGeometry.devH;

                    return (
                      <g
                        key={dev.id}
                        transform={`translate(${x}, ${y - dh / 2})`}
                        onClick={() => setSelectedDeviceId(dev.id)}
                        onMouseEnter={() => setHoveredDeviceId(dev.id)}
                        onMouseLeave={() => setHoveredDeviceId(null)}
                        className="cursor-pointer"
                      >
                        <rect
                          x="0"
                          y="0"
                          width={dw}
                          height={dh}
                          rx="12"
                          fill={
                            isSelected
                              ? tokens.isDark
                                ? '#0C1E35'
                                : '#F0F9FF'
                              : tokens.isDark
                                ? '#111827'
                                : '#FFFFFF'
                          }
                          stroke={
                            isSelected || isHovered
                              ? accentColor
                              : tokens.isDark
                                ? 'rgba(148,163,184,0.26)'
                                : 'rgba(15,23,42,0.16)'
                          }
                          strokeWidth={isSelected ? 2.6 : isHovered ? 2.1 : 1.25}
                        />

                        {/* Device Type Vector Icon Badge */}
                        <circle
                          cx="26"
                          cy={dh / 2}
                          r="16"
                          fill={accentColor}
                          fillOpacity={isSelected ? 0.24 : 0.13}
                          stroke={isSelected ? accentColor : 'none'}
                          strokeWidth={isSelected ? 1.6 : 0}
                        />
                        <g transform={`translate(26, ${dh / 2}) scale(${isSelected ? 1.12 : 1.02})`}>
                          <NodeGlyphSvg type={dev.type} color={accentColor} />
                        </g>

                        {/* Crisp 2-Line Device Label inside Compact Card */}
                        <text
                          x="48"
                          y="19.5"
                          fontSize="12"
                          fontWeight={isSelected ? '700' : '600'}
                          fill={tokens.isDark ? '#F8FAFC' : '#0F172A'}
                        >
                          {cleanTitle}
                        </text>
                        <text
                          x="48"
                          y="35.5"
                          fontSize="10.5"
                          className="font-mono"
                          fill={
                            dev.blocked || hasSuspicious
                              ? '#EF4444'
                              : tokens.isDark
                                ? '#94A3B8'
                                : '#475569'
                          }
                        >
                          {secondaryMeta}
                        </text>
                      </g>
                    );
                  })}
                  </svg>
                </div>
              </div>

              {/* Clean Minimal Legend Bar */}
              <div
                className={`mt-2 flex flex-wrap items-center justify-between gap-2 border-t ${tokens.border} pt-2.5 px-2 text-[11px] text-slate-500 dark:text-slate-400`}
              >
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="inline-block h-0.5 w-4 bg-emerald-500" />
                    Ethernet
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="inline-block h-0.5 w-4 border-t-2 border-dashed border-indigo-500" />
                    Wi-Fi
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="inline-block h-2.5 w-2.5 rounded-full border-2 border-sky-500" />
                    This PC / Selected
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="inline-block h-2.5 w-2.5 rounded-full border-2 border-emerald-500" />
                    Trusted
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="inline-block h-2.5 w-2.5 rounded-full border-2 border-red-500" />
                    Flagged / Isolated
                  </span>
                </div>
                <span className="font-mono tabular-nums">
                  {devices.length} hosts on subnet
                </span>
              </div>
            </div>
          ) : (
            /* Grouped Matrix View: Clean Categorized Device Cards */
            <div className="flex-1 overflow-y-auto p-4 space-y-5 max-h-[600px]">
              {groupedLanes.map((lane) => (
                <div key={lane.id} className="space-y-2.5">
                  <div className="flex items-baseline justify-between gap-2">
                    <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                      {lane.title}
                      <span className="ml-2 font-mono font-normal text-slate-500 dark:text-slate-400">
                        {lane.items.length}
                      </span>
                    </h3>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      {lane.subtitle}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {lane.items.map((dev) => {
                      const isSelected = selectedDevice?.id === dev.id;
                      const wireless = isWirelessLink(dev.connectionType);
                      return (
                        <div
                          key={dev.id}
                          onClick={() => setSelectedDeviceId(dev.id)}
                          className={`cursor-pointer rounded-lg border p-3 transition-colors ${
                            isSelected
                              ? 'border-sky-500/70 bg-sky-500/[0.06]'
                              : `${tokens.border} ${tokens.rowHover}`
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex items-start gap-2.5 min-w-0">
                              <div
                                className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md border ${
                                  dev.blocked
                                    ? 'border-red-500/35 bg-red-500/10 text-red-500'
                                    : dev.id === 'win-local-host'
                                      ? 'border-sky-500/35 bg-sky-500/10 text-sky-500'
                                      : dev.trusted
                                        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-500'
                                        : `${tokens.border} ${tokens.surfaceSubtle} text-slate-500 dark:text-slate-300`
                                }`}
                              >
                                <DeviceTypeGlyph type={dev.type} className="h-4 w-4" />
                              </div>
                              <div className="min-w-0">
                                <div className="text-xs font-semibold truncate">
                                  {dev.name}
                                </div>
                                <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400 truncate">
                                  <span className="font-mono tabular-nums">{dev.ip}</span>
                                  {' · '}
                                  <span>{dev.vendor}</span>
                                </div>
                              </div>
                            </div>

                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedDeviceId(dev.id);
                                startEdit(dev);
                              }}
                              className={`rounded border ${tokens.border} p-1 text-slate-400 hover:border-sky-500/50 hover:text-sky-600 dark:hover:text-sky-400 shrink-0`}
                              title="Rename device"
                              aria-label={`Rename ${dev.name}`}
                            >
                              <Edit3 className="h-3 w-3" />
                            </button>
                          </div>

                          <div className="mt-2.5 flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                            <span className="inline-flex items-center gap-1 truncate">
                              {wireless ? (
                                <Wifi className="h-3 w-3 shrink-0 text-indigo-500" />
                              ) : (
                                <Cable className="h-3 w-3 shrink-0 text-emerald-500" />
                              )}
                              <span className="truncate">
                                {formatLinkLabel(dev)}
                                {dev.eeroNodeName ? ` · ${dev.eeroNodeName}` : ''}
                              </span>
                            </span>
                            <span className="font-mono tabular-nums shrink-0">
                              {dev.latencyMs === 0 ? '<1 ms' : `${dev.latencyMs} ms`}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

      {/* Horizontal Selected Device Deep Inspector (Directly Below Full-Width Topology) */}
      {!isFocusMode && (
      <>
      {selectedDevice && (
        <section className={`rounded-xl border ${tokens.surface} overflow-hidden`}>
          {selectedDevice.activeDestinations.some((d) => d.suspicious && !d.blocked) && (
            <div className="flex items-center justify-between gap-3 border-b border-red-500/30 bg-red-500/[0.06] px-4 py-2 text-xs">
              <div className="flex items-center gap-2 font-semibold text-red-700 dark:text-red-400">
                <ShieldAlert className="h-4 w-4 shrink-0" />
                Flagged outbound destination detected for {selectedDevice.name}
              </div>
              <span className="text-[11px] text-slate-600 dark:text-slate-300">
                Review active destinations on the right or isolate this host.
              </span>
            </div>
          )}

          <div
            className={`grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x ${tokens.divider}`}
          >
            {/* Column 1: Device Identity, Editable Category/Link & Actions */}
            <div className="lg:col-span-4 p-4 flex flex-col justify-between gap-3.5">
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <div
                      className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border ${
                        selectedDevice.blocked
                          ? 'border-red-500/30 bg-red-500/10 text-red-500'
                          : selectedDevice.trusted
                            ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-500'
                            : `${tokens.border} ${tokens.surfaceSubtle} text-sky-500`
                      }`}
                    >
                      <DeviceTypeGlyph type={selectedDevice.type} className="h-4.5 w-4.5" />
                    </div>
                    <div className="min-w-0">
                      {editingId === selectedDevice.id ? (
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            value={draftName}
                            onChange={(e) => setDraftName(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') commitEdit(selectedDevice.id);
                              if (e.key === 'Escape') cancelEdit();
                            }}
                            placeholder="e.g. Living Room Apple TV"
                            className={`w-48 rounded border border-sky-500 px-2 py-0.5 text-xs focus:outline-none ${tokens.inputBg}`}
                            autoFocus
                          />
                          <button
                            type="button"
                            onClick={() => commitEdit(selectedDevice.id)}
                            className="rounded p-1 text-emerald-600 hover:bg-emerald-500/10"
                            aria-label="Save label"
                            title="Save label (Enter)"
                          >
                            <Check className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={cancelEdit}
                            className="rounded p-1 text-slate-400 hover:bg-slate-500/10 hover:text-slate-600 dark:hover:text-slate-200"
                            aria-label="Cancel rename"
                            title="Cancel (Esc)"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center gap-1.5">
                          <h3 className="text-sm font-semibold truncate">
                            {selectedDevice.name}
                          </h3>
                          <button
                            type="button"
                            onClick={() => startEdit(selectedDevice)}
                            className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-sky-600 dark:hover:bg-white/5 dark:hover:text-sky-400 shrink-0 transition-colors"
                            title="Rename device"
                            aria-label={`Rename ${selectedDevice.name}`}
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      )}

                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                        <span className="font-mono tabular-nums">{selectedDevice.ip}</span>
                        <span>·</span>
                        <span>{selectedDevice.vendor}</span>
                        {selectedDevice.modelName && (
                          <>
                            <span>·</span>
                            <span>{selectedDevice.modelName}</span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Editable Category & Link Type Controls (Saved by MAC Address) */}
                <div className="mt-3.5 grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400">
                      Device Category
                    </label>
                    <select
                      value={selectedDevice.type}
                      onChange={(e) =>
                        onSetDeviceType?.(
                          selectedDevice.id,
                          e.target.value as NetworkDevice['type']
                        )
                      }
                      disabled={!onSetDeviceType}
                      className={`mt-1 w-full rounded-md border px-2 py-1.5 text-xs focus:border-sky-500 focus:outline-none ${tokens.inputBg}`}
                    >
                      {DEVICE_TYPES.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400">
                      Connection Link{' '}
                      {selectedDevice.connectionConfidence === 'confirmed'
                        ? '(Confirmed)'
                        : selectedDevice.connectionConfidence === 'manual'
                          ? '(Saved)'
                          : '(Est.)'}
                    </label>
                    <select
                      value={selectedDevice.connectionType}
                      onChange={(e) =>
                        onSetDeviceConnectionType?.(
                          selectedDevice.id,
                          e.target.value as NetworkDevice['connectionType']
                        )
                      }
                      disabled={!onSetDeviceConnectionType}
                      className={`mt-1 w-full rounded-md border px-2 py-1.5 text-xs focus:border-sky-500 focus:outline-none ${tokens.inputBg}`}
                    >
                      {CONNECTION_TYPES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>

              {/* Status & Quick Actions Footer */}
              <div
                className={`flex flex-wrap items-center justify-between gap-2 border-t ${tokens.border} pt-2.5 text-xs`}
              >
                <div className="flex items-center gap-2 text-[11px]">
                  <span
                    className={`font-semibold ${
                      selectedDevice.blocked
                        ? 'text-red-600 dark:text-red-400'
                        : selectedDevice.eeroPaused
                          ? 'text-amber-600 dark:text-amber-400'
                          : selectedDevice.trusted
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {selectedDevice.blocked
                      ? 'Isolated'
                      : selectedDevice.eeroPaused
                        ? 'Paused in eero'
                        : selectedDevice.trusted
                          ? 'Trusted'
                          : 'Unverified'}
                  </span>
                  <span className="text-slate-400">·</span>
                  <span className="text-slate-500 dark:text-slate-400">
                    Seen {formatRelativeTime(selectedDevice.lastSeen)}
                  </span>
                </div>

                {selectedDevice.id !== 'win-local-host' &&
                  selectedDevice.type !== 'Router' && (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onToggleTrust(selectedDevice.id)}
                        className={`rounded-md border ${tokens.border} px-2.5 py-1 text-[11px] font-medium hover:bg-slate-100 dark:hover:bg-white/5 whitespace-nowrap`}
                      >
                        {selectedDevice.trusted ? 'Mark Unverified' : 'Trust'}
                      </button>
                      <button
                        type="button"
                        onClick={() => onToggleBlock(selectedDevice.id)}
                        className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium whitespace-nowrap transition-colors ${
                          selectedDevice.blocked
                            ? 'bg-emerald-600 text-white hover:bg-emerald-500'
                            : 'bg-red-600 text-white hover:bg-red-500'
                        }`}
                      >
                        <ShieldBan className="h-3 w-3" />
                        {selectedDevice.blocked ? 'Unblock' : 'Isolate'}
                      </button>
                    </div>
                  )}
              </div>
            </div>

            {/* Column 2: Hardware & eero Router Telemetry */}
            <div className="lg:col-span-4 p-4">
              <div className="flex items-center justify-between mb-2.5">
                <h4 className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  Hardware &amp; Router Telemetry
                </h4>
                {selectedDevice.eeroSource && (
                  <span className="text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                    eero Verified
                  </span>
                )}
              </div>

              <dl className="space-y-1.5 text-[11px]">
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-slate-500 dark:text-slate-400">MAC Address</dt>
                  <dd className="font-mono font-medium tabular-nums text-right">
                    {selectedDevice.mac}
                    {selectedDevice.isPrivateMac && (
                      <span className="ml-1.5 font-sans text-slate-400">(Private)</span>
                    )}
                  </dd>
                </div>

                {selectedDevice.eeroNodeName && (
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-slate-500 dark:text-slate-400">eero Mesh Node</dt>
                    <dd className="font-medium text-sky-600 dark:text-sky-400 text-right">
                      {selectedDevice.eeroNodeName}
                      {selectedDevice.wifiBand ? ` · ${selectedDevice.wifiBand}` : ''}
                      {selectedDevice.channelWidth ? ` · ${selectedDevice.channelWidth}` : ''}
                      {selectedDevice.isGuest ? ' · Guest' : ''}
                    </dd>
                  </div>
                )}

                {(selectedDevice.signalDbm !== undefined ||
                  selectedDevice.scoreBars !== undefined) && (
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-slate-500 dark:text-slate-400">Wi-Fi Signal</dt>
                    <dd className="font-mono tabular-nums text-right">
                      {selectedDevice.signalDbm !== undefined
                        ? `${selectedDevice.signalDbm} dBm`
                        : ''}
                      {selectedDevice.signalDbm !== undefined &&
                      selectedDevice.scoreBars !== undefined
                        ? ' · '
                        : ''}
                      {selectedDevice.scoreBars !== undefined
                        ? `${selectedDevice.scoreBars}/5 bars`
                        : ''}
                    </dd>
                  </div>
                )}

                {(selectedDevice.rxBitrate || selectedDevice.txBitrate) && (
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-slate-500 dark:text-slate-400">PHY Link Rate</dt>
                    <dd className="font-mono tabular-nums text-right">
                      {selectedDevice.rxBitrate ? `RX ${selectedDevice.rxBitrate}` : ''}
                      {selectedDevice.rxBitrate && selectedDevice.txBitrate ? ' · ' : ''}
                      {selectedDevice.txBitrate ? `TX ${selectedDevice.txBitrate}` : ''}
                    </dd>
                  </div>
                )}

                {selectedDevice.eeroProfileName && (
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-slate-500 dark:text-slate-400">eero Profile</dt>
                    <dd className="font-medium text-right">{selectedDevice.eeroProfileName}</dd>
                  </div>
                )}

                <div className="flex items-center justify-between gap-2">
                  <dt className="text-slate-500 dark:text-slate-400">Ping Latency</dt>
                  <dd className="font-mono tabular-nums text-right">
                    {selectedDevice.latencyMs === 0
                      ? '<1 ms (Local Host)'
                      : `${selectedDevice.latencyMs} ms`}
                  </dd>
                </div>

                {selectedDevice.discoveredName && (
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-slate-500 dark:text-slate-400">Network Hostname</dt>
                    <dd className="font-mono truncate max-w-[200px] text-right">
                      {selectedDevice.discoveredName}
                    </dd>
                  </div>
                )}

                {selectedDevice.openServices && selectedDevice.openServices.length > 0 && (
                  <div className="flex items-start justify-between gap-2">
                    <dt className="text-slate-500 dark:text-slate-400 shrink-0">
                      Detected Services
                    </dt>
                    <dd className="text-right font-mono text-sky-600 dark:text-sky-400">
                      {selectedDevice.openServices.join(' · ')}
                    </dd>
                  </div>
                )}

                {selectedDevice.discoverySources &&
                  selectedDevice.discoverySources.length > 0 && (
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-slate-500 dark:text-slate-400">Discovery Sources</dt>
                      <dd className="text-right text-slate-600 dark:text-slate-300">
                        {selectedDevice.discoverySources.join(' · ')}
                      </dd>
                    </div>
                  )}
              </dl>
            </div>

            {/* Column 3: Live Bandwidth & Active Connections */}
            <div className="lg:col-span-4 p-4 flex flex-col min-h-0">
              <div className="flex items-baseline justify-between gap-3">
                <div className="flex items-baseline gap-4">
                  <div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">Download</div>
                    <div className="font-mono text-sm font-semibold text-sky-600 tabular-nums dark:text-sky-400">
                      {formatSpeed(selectedDevice.inBps)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">Upload</div>
                    <div className="font-mono text-sm font-semibold text-amber-600 tabular-nums dark:text-amber-400">
                      {formatSpeed(selectedDevice.outBps)}
                    </div>
                  </div>
                </div>
                <div className="text-right text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  {selectedDevice.totalInBytes + selectedDevice.totalOutBytes > 0
                    ? `${formatBytes(selectedDevice.totalInBytes + selectedDevice.totalOutBytes)} session`
                    : selectedDevice.eeroSource
                      ? 'eero idle / standby'
                      : 'LAN neighbor'}
                </div>
              </div>

              {selectedDevice.inBps + selectedDevice.outBps > 0 && (
                <div className="mt-2">
                  <svg viewBox="0 0 280 46" className="h-8 w-full overflow-visible">
                    <polyline
                      fill="none"
                      stroke={selectedDevice.blocked ? '#94A3B8' : '#38BDF8'}
                      strokeWidth="2"
                      strokeLinejoin="round"
                      strokeLinecap="round"
                      points={sparklinePath}
                    />
                  </svg>
                </div>
              )}

              <div
                className={`mt-2.5 pt-2.5 border-t ${tokens.border} flex-1 flex flex-col min-h-0`}
              >
                <div className="flex items-center justify-between text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1.5">
                  <span className="inline-flex items-center gap-1.5">
                    <Globe className="h-3.5 w-3.5 text-sky-500" />
                    Active External Destinations ({selectedDevice.activeDestinations.length})
                  </span>
                  <span>Live Rate</span>
                </div>

                {selectedDevice.activeDestinations.length > 0 ? (
                  <div className="flex-1 overflow-y-auto divide-y divide-slate-200/70 dark:divide-white/[0.06] max-h-[155px] pr-1">
                    {selectedDevice.activeDestinations.map((dst) => (
                      <div
                        key={dst.id}
                        className={`py-1.5 flex items-center justify-between gap-2 ${
                          dst.suspicious && !dst.blocked ? 'bg-red-500/[0.04] px-1 rounded' : ''
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono text-[11px] font-medium truncate">
                              {dst.domain}
                            </span>
                            {dst.suspicious && (
                              <span className="text-[10px] font-semibold text-red-600 dark:text-red-400 whitespace-nowrap">
                                · Flagged
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                            <span className="font-mono">
                              {dst.ip}:{dst.port}
                            </span>
                            {' · '}
                            {dst.protocol}
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <div className="text-right font-mono text-[10px] tabular-nums">
                            <span className="text-sky-600 dark:text-sky-400">
                              ↓ {formatSpeed(dst.blocked ? 0 : dst.inBps)}
                            </span>
                            {' · '}
                            <span className="text-amber-600 dark:text-amber-400">
                              ↑ {formatSpeed(dst.blocked ? 0 : dst.outBps)}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              onToggleDestinationBlock(selectedDevice.id, dst.id);
                              if (!dst.blocked) {
                                onBlockIpInFirewall(
                                  dst.ip,
                                  `Blocked destination ${dst.domain} for ${selectedDevice.name}`
                                );
                              }
                            }}
                            className={`rounded border px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap ${
                              dst.blocked
                                ? 'border-emerald-600/40 text-emerald-600 dark:text-emerald-400'
                                : 'border-red-500/40 text-red-600 hover:bg-red-500/10 dark:text-red-400'
                            }`}
                          >
                            {dst.blocked ? 'Unblock' : 'Block'}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                    {selectedDevice.id === 'win-local-host'
                      ? 'No external internet sockets active right now. Live per-app sockets appear here and in the Graph & Inspect tabs.'
                      : 'eero exposes mesh node, Wi-Fi band, signal strength, PHY link speed, and router usage counters—per-site socket lists are isolated to each device by eero and are only directly readable on this Windows PC.'}
                  </p>
                )}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Bottom High-Density Table: All Connected Network Devices */}
      <section className={`rounded-xl border ${tokens.surface} overflow-hidden`}>
        <div
          className={`flex flex-wrap items-center justify-between gap-3 border-b ${tokens.border} px-4 py-3`}
        >
          <div className="flex flex-wrap items-center gap-3">
            <div>
              <h2 className="text-sm font-semibold">Connected Network Devices</h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Custom labels, categories, and Ethernet/Wi-Fi tags are saved permanently by MAC address
              </p>
            </div>
            <div className={`inline-flex items-center rounded-md p-0.5 ${tokens.segmentedBg}`}>
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'wired', label: `Ethernet (${wiredCount})` },
                  { id: 'wifi', label: `Wi-Fi (${wifiCount})` },
                  { id: 'unlabeled', label: 'Unlabeled' },
                  { id: 'flagged', label: 'Review' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setDeviceFilter(tab.id)}
                  className={`rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                    deviceFilter === tab.id
                      ? tokens.segmentedActive
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={deviceSearch}
                onChange={(e) => setDeviceSearch(e.target.value)}
                placeholder="Filter label, IP, MAC, vendor..."
                className={`w-48 rounded-md border py-1 pl-8 pr-2.5 text-xs focus:border-sky-500 focus:outline-none ${tokens.inputBg}`}
              />
            </div>

            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as DeviceSortKey)}
              className={`rounded-md border px-2.5 py-1 text-xs focus:border-sky-500 focus:outline-none ${tokens.inputBg}`}
              aria-label="Sort connected devices"
            >
              <option value="bandwidth">Sort: Activity</option>
              <option value="ip">Sort: IP Address</option>
              <option value="latency">Sort: Ping Latency</option>
              <option value="name">Sort: Device Name</option>
              <option value="trust">Sort: Unverified First</option>
            </select>

            {untrustedCount > 0 && onTrustAllDevices && (
              <button
                type="button"
                onClick={onTrustAllDevices}
                className={`inline-flex items-center gap-1 rounded-md border ${tokens.border} px-2.5 py-1 text-xs font-medium text-emerald-700 hover:bg-emerald-500/10 dark:text-emerald-400 whitespace-nowrap`}
              >
                <CheckCheck className="h-3.5 w-3.5" />
                Trust All
              </button>
            )}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className={`border-b ${tokens.border} text-slate-500 dark:text-slate-400`}>
                <th className="py-2.5 pl-4 pr-3 font-medium">Device Label &amp; Hardware</th>
                <th className="px-3 py-2.5 font-medium">Link &amp; Latency</th>
                <th className="px-3 py-2.5 font-medium">Discovered Services / Activity</th>
                <th className="px-3 py-2.5 font-medium text-right">Live Rate</th>
                <th className="px-3 py-2.5 font-medium">Status</th>
                <th className="py-2.5 pl-3 pr-4 font-medium text-right">Controls</th>
              </tr>
            </thead>
            <tbody className={`divide-y ${tokens.divider}`}>
              {sortedDevices.length === 0 ? (
                <tr>
                  <td
                    colSpan={6}
                    className="py-8 text-center text-slate-500 dark:text-slate-400"
                  >
                    No connected devices match the active filter.
                  </td>
                </tr>
              ) : (
                sortedDevices.map((dev) => {
                  const isSelected = selectedDevice?.id === dev.id;
                  const wireless = isWirelessLink(dev.connectionType);
                  const devTotal = dev.inBps + dev.outBps;
                  const downWidth = Math.round(
                    (dev.inBps / Math.max(1, maxClientBps)) * 100
                  );
                  const upWidth = Math.round(
                    (dev.outBps / Math.max(1, maxClientBps)) * 100
                  );
                  const topDst = [...dev.activeDestinations].sort(
                    (a, b) => b.inBps + b.outBps - (a.inBps + a.outBps)
                  )[0];

                  return (
                    <tr
                      key={dev.id}
                      onClick={() => setSelectedDeviceId(dev.id)}
                      className={`cursor-pointer transition-colors ${tokens.rowHover} ${
                        isSelected ? 'bg-sky-500/[0.06]' : ''
                      }`}
                    >
                      <td className="py-3 pl-4 pr-3">
                        <div className="flex items-start gap-2.5">
                          <div className="mt-0.5 text-slate-500 dark:text-slate-400 shrink-0">
                            <DeviceTypeGlyph type={dev.type} />
                          </div>
                          <div className="min-w-0">
                            {editingId === dev.id ? (
                              <div
                                className="flex items-center gap-1"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <input
                                  type="text"
                                  value={draftName}
                                  onChange={(e) => setDraftName(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') commitEdit(dev.id);
                                    if (e.key === 'Escape') cancelEdit();
                                  }}
                                  placeholder="Custom device label..."
                                  className={`w-48 rounded border border-sky-500 px-2 py-0.5 text-xs focus:outline-none ${tokens.inputBg}`}
                                  autoFocus
                                />
                                <button
                                  type="button"
                                  onClick={() => commitEdit(dev.id)}
                                  className="rounded p-1 text-emerald-600 hover:bg-emerald-500/10"
                                  title="Save label (Enter)"
                                  aria-label="Save label"
                                >
                                  <Check className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={cancelEdit}
                                  className="rounded p-1 text-slate-400 hover:bg-slate-500/10 hover:text-slate-600 dark:hover:text-slate-200"
                                  title="Cancel (Esc)"
                                  aria-label="Cancel rename"
                                >
                                  <X className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            ) : (
                              <div className="flex items-center gap-1.5">
                                <span
                                  className="font-medium truncate"
                                  onDoubleClick={(e) => {
                                    e.stopPropagation();
                                    startEdit(dev);
                                  }}
                                  title="Double-click to rename"
                                >
                                  {dev.name}
                                </span>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    startEdit(dev);
                                  }}
                                  className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-sky-600 dark:hover:bg-white/5 dark:hover:text-sky-400 shrink-0 transition-colors"
                                  title="Rename device"
                                  aria-label={`Rename ${dev.name}`}
                                >
                                  <Edit3 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            )}
                            <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                              <span className="font-mono tabular-nums">{dev.ip}</span>
                              {' · '}
                              <span className="font-mono">{dev.mac}</span>
                              {' · '}
                              <span>{dev.vendor}</span>
                              {' · '}
                              <span>{dev.type}</span>
                            </div>
                          </div>
                        </div>
                      </td>

                      <td className="px-3 py-3 whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5 font-medium text-slate-700 dark:text-slate-200">
                          {wireless ? (
                            <Wifi className="h-3.5 w-3.5 text-indigo-500" />
                          ) : (
                            <Cable className="h-3.5 w-3.5 text-emerald-500" />
                          )}
                          {formatLinkLabel(dev)}
                          {dev.eeroNodeName && (
                            <span className="font-normal text-sky-600 dark:text-sky-400">
                              · {dev.eeroNodeName}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                          {dev.latencyMs === 0 ? '<1 ms' : `${dev.latencyMs} ms RTT`}
                          {dev.signalDbm ? ` · ${dev.signalDbm} dBm` : ''}
                          {dev.scoreBars !== undefined ? ` · ${dev.scoreBars}/5` : ''}
                          {dev.rxBitrate ? ` · ${dev.rxBitrate}` : ''}
                          {' · '}
                          Seen {formatRelativeTime(dev.lastSeen)}
                        </div>
                      </td>

                      <td className="px-3 py-3 max-w-[240px]">
                        {topDst ? (
                          <div>
                            <div
                              className={`font-mono text-[11px] truncate ${
                                topDst.suspicious
                                  ? 'font-semibold text-red-600 dark:text-red-400'
                                  : 'text-slate-700 dark:text-slate-300'
                              }`}
                            >
                              {topDst.domain}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">
                              {topDst.category} · {dev.activeDestinations.length} active
                            </div>
                          </div>
                        ) : dev.openServices && dev.openServices.length > 0 ? (
                          <div>
                            <div className="font-mono text-[11px] text-sky-600 dark:text-sky-400 truncate">
                              {dev.openServices.join(' · ')}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">
                              {(dev.discoverySources || ['ARP']).join(' · ')}
                            </div>
                          </div>
                        ) : (
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            {(dev.discoverySources || ['ARP']).join(' · ')}
                          </div>
                        )}
                      </td>

                      <td className="px-3 py-3 text-right font-mono text-[11px] tabular-nums whitespace-nowrap">
                        {devTotal > 0 ? (
                          <div>
                            <div className="inline-flex items-center gap-0.5 text-sky-600 dark:text-sky-400">
                              <ArrowDownLeft className="h-3 w-3" />
                              {formatSpeed(dev.inBps)}
                            </div>
                            <div className="flex items-center justify-end gap-0.5 text-amber-600 dark:text-amber-400">
                              <ArrowUpRight className="h-3 w-3" />
                              {formatSpeed(dev.outBps)}
                            </div>
                            <div className="mt-1 ml-auto flex h-1 w-20 overflow-hidden rounded-full bg-slate-200 dark:bg-white/10">
                              <div
                                className="bg-sky-500"
                                style={{ width: `${Math.min(100, downWidth)}%` }}
                              />
                              <div
                                className="bg-amber-500"
                                style={{
                                  width: `${Math.min(100 - Math.min(100, downWidth), upWidth)}%`,
                                }}
                              />
                            </div>
                          </div>
                        ) : (
                          <span className="text-slate-400">LAN Neighbor</span>
                        )}
                      </td>

                      <td className="px-3 py-3 whitespace-nowrap">
                        {dev.blocked ? (
                          <span className="inline-flex items-center gap-1 font-medium text-red-600 dark:text-red-400">
                            <ShieldBan className="h-3.5 w-3.5" />
                            Isolated
                          </span>
                        ) : dev.trusted ? (
                          <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                            <ShieldCheck className="h-3.5 w-3.5" />
                            Trusted
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-300">
                            <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />
                            Unverified
                          </span>
                        )}
                      </td>

                      <td
                        className="py-3 pl-3 pr-4 text-right whitespace-nowrap"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {dev.id === 'win-local-host' || dev.type === 'Router' ? (
                          <span className="text-[11px] text-slate-400">
                            {dev.id === 'win-local-host' ? 'This PC' : 'Gateway'}
                          </span>
                        ) : (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => onToggleTrust(dev.id)}
                              className={`rounded border ${tokens.border} px-2 py-1 text-[11px] font-medium hover:bg-slate-100 dark:hover:bg-white/5`}
                            >
                              {dev.trusted ? 'Unverify' : 'Trust'}
                            </button>
                            <button
                              type="button"
                              onClick={() => onToggleBlock(dev.id)}
                              className={`rounded border px-2 py-1 text-[11px] font-medium ${
                                dev.blocked
                                  ? 'border-emerald-600/40 text-emerald-600 dark:text-emerald-400'
                                  : 'border-red-500/40 text-red-600 hover:bg-red-500/10 dark:text-red-400'
                              }`}
                            >
                              {dev.blocked ? 'Unblock' : 'Isolate'}
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
      </>
      )}

      <EeroConnectModal
        open={eeroModalOpen}
        tokens={tokens}
        isWindowsDesktop={isWindowsDesktop}
        eeroStatus={eeroStatus}
        eeroNodes={eeroNodes}
        eeroSyncing={eeroSyncing}
        eeroError={eeroError}
        onClose={() => setEeroModalOpen(false)}
        onStartLogin={
          onStartEeroLogin ||
          (async () => ({ ok: false, error: 'eero sync requires Windows Desktop.' }))
        }
        onVerifyLogin={
          onVerifyEeroLogin ||
          (async () => ({ ok: false, error: 'eero sync requires Windows Desktop.' }))
        }
        onSyncNow={
          onSyncEeroNow ||
          (async () => ({ ok: false, error: 'eero sync requires Windows Desktop.' }))
        }
        onDisconnect={onDisconnectEero || (async () => {})}
        onClearError={onClearEeroError || (() => {})}
      />
    </div>
  );
};
