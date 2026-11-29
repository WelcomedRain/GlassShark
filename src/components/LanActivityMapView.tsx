import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Cable,
  Check,
  Edit3,
  Globe,
  HardDrive,
  Laptop,
  Monitor,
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
import { NetworkDevice } from '../types/network';
import { ThemeTokens } from '../types/theme';
import { formatBytes, formatRelativeTime, formatSpeed } from '../utils/format';

interface LanActivityMapViewProps {
  devices: NetworkDevice[];
  isScanning: boolean;
  tokens: ThemeTokens;
  onScanNetwork: () => void;
  onToggleTrust: (deviceId: string) => void;
  onToggleBlock: (deviceId: string) => void;
  onToggleDestinationBlock: (deviceId: string, destinationId: string) => void;
  onRenameDevice: (deviceId: string, name: string) => void;
  onSetDeviceType?: (deviceId: string, type: NetworkDevice['type']) => void;
  onBlockIpInFirewall: (ip: string, note: string) => void;
}

const DEVICE_TYPES: NetworkDevice['type'][] = [
  'Router',
  'Workstation',
  'Laptop',
  'Phone',
  'Media',
  'NAS',
  'IoT',
  'Unknown',
];

type DeviceSortKey = 'bandwidth' | 'download' | 'upload' | 'name' | 'trust';

const DeviceTypeGlyph: React.FC<{ type: NetworkDevice['type']; className?: string }> = ({
  type,
  className = 'h-4 w-4',
}) => {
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
    default:
      return <Wifi className={className} />;
  }
};

export const LanActivityMapView: React.FC<LanActivityMapViewProps> = ({
  devices,
  isScanning,
  tokens,
  onScanNetwork,
  onToggleTrust,
  onToggleBlock,
  onToggleDestinationBlock,
  onRenameDevice,
  onSetDeviceType,
  onBlockIpInFirewall,
}) => {
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('dev-7');
  const [sortBy, setSortBy] = usePersistentState<DeviceSortKey>(
    'prismwire_lan_sortBy',
    'bandwidth'
  );
  const [trustFilter, setTrustFilter] = usePersistentState<'all' | 'trusted' | 'flagged'>(
    'prismwire_lan_trustFilter',
    'all'
  );
  const [deviceSearch, setDeviceSearch] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');

  const routerDevice = useMemo(
    () => devices.find((d) => d.type === 'Router') ?? devices[0],
    [devices]
  );

  const clientDevices = useMemo(
    () => devices.filter((d) => d.id !== routerDevice?.id),
    [devices, routerDevice]
  );

  const totalLanIn = devices.reduce((s, d) => s + d.inBps, 0);
  const totalLanOut = devices.reduce((s, d) => s + d.outBps, 0);
  const totalLanBps = totalLanIn + totalLanOut;

  const topBandwidthHog = useMemo(() => {
    const activeClients = clientDevices
      .filter((d) => !d.blocked && d.online)
      .sort((a, b) => b.inBps + b.outBps - (a.inBps + a.outBps));
    return activeClients[0] ?? null;
  }, [clientDevices]);

  const flaggedDevicesCount = devices.filter(
    (d) =>
      !d.trusted ||
      d.activeDestinations.some((dst) => dst.suspicious && !dst.blocked)
  ).length;

  const selectedDevice = useMemo(() => {
    const found = devices.find((d) => d.id === selectedDeviceId);
    return found ?? topBandwidthHog ?? devices[0] ?? null;
  }, [devices, selectedDeviceId, topBandwidthHog]);

  const sortedDevices = useMemo(() => {
    const q = deviceSearch.trim().toLowerCase();
    const filtered = devices.filter((d) => {
      if (trustFilter === 'trusted' && !d.trusted) return false;
      if (
        trustFilter === 'flagged' &&
        !(!d.trusted || d.activeDestinations.some((dst) => dst.suspicious))
      ) {
        return false;
      }
      if (!q) return true;
      return (
        d.name.toLowerCase().includes(q) ||
        d.ip.toLowerCase().includes(q) ||
        d.mac.toLowerCase().includes(q) ||
        d.vendor.toLowerCase().includes(q) ||
        d.type.toLowerCase().includes(q)
      );
    });

    return [...filtered].sort((a, b) => {
      if (sortBy === 'download') return b.inBps - a.inBps;
      if (sortBy === 'upload') return b.outBps - a.outBps;
      if (sortBy === 'name') return a.name.localeCompare(b.name);
      if (sortBy === 'trust') return Number(a.trusted) - Number(b.trusted);
      return b.inBps + b.outBps - (a.inBps + a.outBps);
    });
  }, [devices, sortBy, trustFilter, deviceSearch]);

  const maxClientBps = Math.max(
    100_000,
    ...clientDevices.map((d) => d.inBps + d.outBps)
  );

  // Radial Hub-and-Spoke geometry (680x420 viewBox)
  const mapNodes = useMemo(() => {
    const cx = 340;
    const cy = 228;
    const rx = 248;
    const ry = 148;
    const count = Math.max(1, clientDevices.length);

    return clientDevices.map((dev, index) => {
      // Spread evenly around the router, keeping top 12-o'clock clear for Internet WAN uplink
      const startAngle = -Math.PI / 2 + 0.48;
      const sweep = Math.PI * 2 - 0.96;
      const angle =
        count === 1
          ? Math.PI / 2
          : startAngle + (index / (count - 1)) * sweep;
      return {
        dev,
        x: cx + Math.cos(angle) * rx,
        y: cy + Math.sin(angle) * ry,
      };
    });
  }, [clientDevices]);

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

  // Sparkline polyline for selected device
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

  const wiredCount = devices.filter((d) => d.connectionType === 'Ethernet').length;
  const wifiCount = devices.length - wiredCount;

  return (
    <div className="space-y-5">
      {/* Top 4-KPI LAN Activity Summary */}
      <div className={`grid grid-cols-2 gap-4 lg:grid-cols-4 border-b ${tokens.border} pb-4`}>
        <div>
          <div className="text-xs text-slate-500 dark:text-slate-400">Total LAN Throughput</div>
          <div className="mt-1 font-mono text-xl font-semibold tabular-nums">
            {formatSpeed(totalLanBps)}
          </div>
          <div className="mt-0.5 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
            <span className="text-sky-600 dark:text-sky-400">↓ {formatSpeed(totalLanIn)}</span>
            {' · '}
            <span className="text-amber-600 dark:text-amber-400">↑ {formatSpeed(totalLanOut)}</span>
          </div>
        </div>

        <div>
          <div className="text-xs text-slate-500 dark:text-slate-400">Top Bandwidth Hog</div>
          <div className="mt-1 text-xl font-semibold truncate">
            {topBandwidthHog ? topBandwidthHog.name : 'Idle'}
          </div>
          <div className="mt-0.5 font-mono text-xs tabular-nums text-sky-600 dark:text-sky-400">
            {topBandwidthHog
              ? `${formatSpeed(topBandwidthHog.inBps + topBandwidthHog.outBps)} (${Math.round(
                  ((topBandwidthHog.inBps + topBandwidthHog.outBps) / Math.max(1, totalLanBps)) *
                    100
                )}% of LAN)`
              : '0% utilization'}
          </div>
        </div>

        <div>
          <div className="text-xs text-slate-500 dark:text-slate-400">Connected Devices</div>
          <div className="mt-1 font-mono text-xl font-semibold tabular-nums">
            {devices.length}
          </div>
          <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            {wiredCount} Ethernet · {wifiCount} Wi-Fi · {devices.filter((d) => d.blocked).length}{' '}
            isolated
          </div>
        </div>

        <div>
          <div className="text-xs text-slate-500 dark:text-slate-400">Unrecognized / Flagged</div>
          <div
            className={`mt-1 font-mono text-xl font-semibold tabular-nums ${
              flaggedDevicesCount > 0
                ? 'text-amber-600 dark:text-amber-400'
                : 'text-emerald-600 dark:text-emerald-400'
            }`}
          >
            {flaggedDevicesCount}
          </div>
          <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            {flaggedDevicesCount > 0
              ? 'Review untrusted LAN hosts'
              : 'All LAN devices verified'}
          </div>
        </div>
      </div>

      {/* Hero Split: Live Hub-and-Spoke Map + Selected Device Live Activity & Destinations */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-12 items-stretch">
        {/* Left: Interactive Hub-and-Spoke Bandwidth Topology */}
        <section
          className={`xl:col-span-7 flex flex-col rounded-xl border ${tokens.surface} overflow-hidden`}
        >
          <div
            className={`flex flex-wrap items-center justify-between gap-2 border-b ${tokens.border} px-4 py-3`}
          >
            <div>
              <h2 className="text-sm font-semibold">Live LAN Hub-and-Spoke Map</h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Line thickness reflects real-time device bandwidth · Click any device to see its connections
              </p>
            </div>
            <button
              type="button"
              onClick={onScanNetwork}
              disabled={isScanning}
              className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white whitespace-nowrap hover:bg-slate-800 disabled:opacity-60 dark:bg-sky-600 dark:hover:bg-sky-500"
            >
              <Radar className={`h-3.5 w-3.5 ${isScanning ? 'animate-spin' : ''}`} />
              {isScanning ? 'Scanning LAN...' : 'Scan for Devices'}
            </button>
          </div>

          <div className="relative flex-1 flex items-center justify-center p-3 min-h-[300px]">
            <svg
              viewBox="0 0 680 420"
              className="w-full h-full max-h-[clamp(260px,48vh,720px)] select-none"
              role="img"
              aria-label="Live LAN hub and spoke network topology map"
            >
              <defs>
                <radialGradient id="hubGlow" cx="50%" cy="50%" r="50%">
                  <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.22" />
                  <stop offset="100%" stopColor="#38BDF8" stopOpacity="0" />
                </radialGradient>
              </defs>

              {/* Subtle orbital reference ring */}
              <ellipse
                cx="340"
                cy="228"
                rx="248"
                ry="148"
                fill="none"
                stroke={tokens.isDark ? 'rgba(148,163,184,0.1)' : 'rgba(15,23,42,0.08)'}
                strokeDasharray="3 5"
              />

              {/* WAN / Internet Uplink Node at Top */}
              <line
                x1="340"
                y1="56"
                x2="340"
                y2="196"
                stroke={tokens.graphColors.inbound}
                strokeWidth="3"
                strokeOpacity="0.55"
              />
              <g transform="translate(340, 36)">
                <rect
                  x="-76"
                  y="-18"
                  width="152"
                  height="36"
                  rx="18"
                  fill={tokens.isDark ? '#0F172A' : '#FFFFFF'}
                  stroke={tokens.isDark ? 'rgba(56,189,248,0.4)' : 'rgba(2,132,199,0.35)'}
                  strokeWidth="1.2"
                />
                <text
                  x="0"
                  y="-2"
                  textAnchor="middle"
                  className="fill-slate-900 dark:fill-slate-100 text-[10px] font-semibold"
                >
                  Internet / WAN Uplink
                </text>
                <text
                  x="0"
                  y="11"
                  textAnchor="middle"
                  className="fill-sky-600 dark:fill-sky-400 font-mono text-[10px]"
                >
                  {formatSpeed(totalLanBps)}
                </text>
              </g>

              {/* Spokes from Center Router to Each Client Device */}
              {mapNodes.map(({ dev, x, y }) => {
                const devBps = dev.inBps + dev.outBps;
                const shareRatio = Math.min(1, devBps / maxClientBps);
                const isSelected = selectedDevice?.id === dev.id;
                const hasSuspicious =
                  !dev.trusted ||
                  dev.activeDestinations.some((dst) => dst.suspicious && !dst.blocked);
                const isHog = topBandwidthHog?.id === dev.id && devBps > 500_000;
                const uploadHeavy = dev.outBps > dev.inBps * 1.4 && dev.outBps > 80_000;

                const strokeColor = dev.blocked
                  ? '#94A3B8'
                  : hasSuspicious
                    ? '#EF4444'
                    : uploadHeavy
                      ? '#F59E0B'
                      : isHog
                        ? '#22D3EE'
                        : '#38BDF8';

                const strokeWidth = dev.blocked
                  ? 1.25
                  : Math.max(1.5, 1.5 + shareRatio * 6.5);

                const midX = (340 + x) / 2;
                const midY = (228 + y) / 2;

                return (
                  <g key={`spoke-${dev.id}`}>
                    <line
                      x1="340"
                      y1="228"
                      x2={x}
                      y2={y}
                      stroke={strokeColor}
                      strokeWidth={strokeWidth}
                      strokeOpacity={dev.blocked ? 0.35 : isSelected ? 0.95 : 0.62}
                      strokeDasharray={
                        dev.blocked
                          ? '5 5'
                          : dev.connectionType !== 'Ethernet'
                            ? undefined
                            : undefined
                      }
                      strokeLinecap="round"
                    />
                    {/* Live speed tag on active spoke */}
                    {!dev.blocked && devBps > 40_000 && (
                      <g transform={`translate(${midX}, ${midY})`}>
                        <rect
                          x="-30"
                          y="-9"
                          width="60"
                          height="18"
                          rx="4"
                          fill={tokens.isDark ? '#0B111E' : '#FFFFFF'}
                          fillOpacity="0.92"
                          stroke={strokeColor}
                          strokeOpacity="0.35"
                          strokeWidth="0.9"
                        />
                        <text
                          x="0"
                          y="3"
                          textAnchor="middle"
                          className="font-mono text-[9.5px] font-medium"
                          fill={
                            hasSuspicious
                              ? '#EF4444'
                              : tokens.isDark
                                ? '#E2E8F0'
                                : '#0F172A'
                          }
                        >
                          {formatSpeed(devBps)}
                        </text>
                      </g>
                    )}
                  </g>
                );
              })}

              {/* Center Hub: Router Node */}
              {routerDevice && (
                <g
                  transform="translate(340, 228)"
                  onClick={() => setSelectedDeviceId(routerDevice.id)}
                  className="cursor-pointer"
                >
                  <circle r="44" fill="url(#hubGlow)" />
                  <circle
                    r="28"
                    fill={tokens.isDark ? '#0F172A' : '#FFFFFF'}
                    stroke={
                      selectedDevice?.id === routerDevice.id
                        ? '#38BDF8'
                        : tokens.isDark
                          ? 'rgba(148,163,184,0.35)'
                          : 'rgba(15,23,42,0.2)'
                    }
                    strokeWidth={selectedDevice?.id === routerDevice.id ? 2.4 : 1.5}
                  />
                  <text
                    x="0"
                    y="-2"
                    textAnchor="middle"
                    className="fill-slate-900 dark:fill-slate-100 text-[10px] font-bold"
                  >
                    Router
                  </text>
                  <text
                    x="0"
                    y="11"
                    textAnchor="middle"
                    className="fill-slate-500 dark:fill-slate-400 font-mono text-[9px]"
                  >
                    {routerDevice.ip}
                  </text>
                </g>
              )}

              {/* Client Device Nodes */}
              {mapNodes.map(({ dev, x, y }) => {
                const isSelected = selectedDevice?.id === dev.id;
                const hasSuspicious =
                  !dev.trusted ||
                  dev.activeDestinations.some((dst) => dst.suspicious && !dst.blocked);
                const isHog =
                  topBandwidthHog?.id === dev.id && dev.inBps + dev.outBps > 500_000;
                const ringColor = dev.blocked
                  ? '#94A3B8'
                  : hasSuspicious
                    ? '#EF4444'
                    : isHog
                      ? '#22D3EE'
                      : isSelected
                        ? '#38BDF8'
                        : tokens.isDark
                          ? 'rgba(148,163,184,0.32)'
                          : 'rgba(15,23,42,0.2)';

                const shortName =
                  dev.name.length > 20 ? `${dev.name.slice(0, 18)}…` : dev.name;

                return (
                  <g
                    key={dev.id}
                    transform={`translate(${x}, ${y})`}
                    onClick={() => setSelectedDeviceId(dev.id)}
                    className="cursor-pointer"
                  >
                    {isSelected && (
                      <circle
                        r="27"
                        fill="none"
                        stroke="#38BDF8"
                        strokeWidth="2"
                        strokeOpacity="0.6"
                      />
                    )}
                    <circle
                      r="21"
                      fill={tokens.isDark ? '#111827' : '#FFFFFF'}
                      stroke={ringColor}
                      strokeWidth={isSelected || hasSuspicious || isHog ? 2.2 : 1.4}
                    />
                    <text
                      x="0"
                      y="3"
                      textAnchor="middle"
                      className="font-mono text-[9.5px] font-semibold"
                      fill={
                        dev.blocked
                          ? '#94A3B8'
                          : hasSuspicious
                            ? '#EF4444'
                            : tokens.isDark
                              ? '#E2E8F0'
                              : '#0F172A'
                      }
                    >
                      .{dev.ip.split('.').pop()}
                    </text>

                    {/* Device Label Below Node */}
                    <text
                      x="0"
                      y="34"
                      textAnchor="middle"
                      className="text-[10.5px] font-semibold"
                      fill={tokens.isDark ? '#F1F5F9' : '#0F172A'}
                    >
                      {shortName}
                    </text>
                    <text
                      x="0"
                      y="46"
                      textAnchor="middle"
                      className="text-[9.5px]"
                      fill={
                        dev.blocked
                          ? '#EF4444'
                          : hasSuspicious
                            ? '#F59E0B'
                            : isHog
                              ? '#0EA5E9'
                              : tokens.isDark
                                ? '#94A3B8'
                                : '#64748B'
                      }
                    >
                      {dev.blocked
                        ? 'Isolated'
                        : hasSuspicious
                          ? 'Unrecognized · Review'
                          : isHog
                            ? 'Top Bandwidth'
                            : dev.connectionType}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>
        </section>

        {/* Right: Selected LAN Device Live Inspector (eero / Network Magic Style) */}
        <section
          className={`xl:col-span-5 flex flex-col rounded-xl border ${tokens.surface} overflow-hidden`}
        >
          {selectedDevice ? (
            <>
              <div className={`border-b ${tokens.border} px-4 py-3.5`}>
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2.5 min-w-0">
                    <div
                      className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border ${
                        selectedDevice.blocked
                          ? 'border-red-500/30 bg-red-500/10 text-red-500'
                          : !selectedDevice.trusted
                            ? 'border-amber-500/30 bg-amber-500/10 text-amber-500'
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
                            placeholder="Enter custom label..."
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
                        <div className="flex items-center gap-2">
                          <h3 className="text-sm font-semibold truncate">
                            {selectedDevice.name}
                          </h3>
                          <button
                            type="button"
                            onClick={() => startEdit(selectedDevice)}
                            className={`inline-flex items-center gap-1 rounded border ${tokens.border} px-1.5 py-0.5 text-[10px] font-medium text-slate-600 hover:border-sky-500/50 hover:text-sky-600 dark:text-slate-300 dark:hover:text-sky-400 shrink-0`}
                            title="Rename this device label"
                          >
                            <Edit3 className="h-2.5 w-2.5" />
                            Rename
                          </button>
                        </div>
                      )}
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400">
                        <span className="font-mono tabular-nums">{selectedDevice.ip}</span>
                        <span>·</span>
                        <span>{selectedDevice.vendor}</span>
                        <span>·</span>
                        <span className="inline-flex items-center gap-1">
                          {selectedDevice.connectionType === 'Ethernet' ? (
                            <Cable className="h-3 w-3" />
                          ) : (
                            <Wifi className="h-3 w-3" />
                          )}
                          {selectedDevice.connectionType}
                          {selectedDevice.signalDbm ? ` (${selectedDevice.signalDbm} dBm)` : ''}
                        </span>
                        {onSetDeviceType && (
                          <>
                            <span>·</span>
                            <label className="inline-flex items-center gap-1">
                              <span className="sr-only">Device type</span>
                              <select
                                value={selectedDevice.type}
                                onChange={(e) =>
                                  onSetDeviceType(
                                    selectedDevice.id,
                                    e.target.value as NetworkDevice['type']
                                  )
                                }
                                className={`rounded border px-1.5 py-0.5 text-[10px] font-medium focus:border-sky-500 focus:outline-none ${tokens.inputBg}`}
                                title="Change device category icon"
                              >
                                {DEVICE_TYPES.map((t) => (
                                  <option key={t} value={t}>
                                    {t}
                                  </option>
                                ))}
                              </select>
                            </label>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  {selectedDevice.type !== 'Workstation' &&
                    selectedDevice.type !== 'Router' && (
                      <button
                        type="button"
                        onClick={() => onToggleBlock(selectedDevice.id)}
                        className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                          selectedDevice.blocked
                            ? 'bg-emerald-600 text-white hover:bg-emerald-500'
                            : 'bg-red-600 text-white hover:bg-red-500'
                        }`}
                      >
                        <ShieldBan className="h-3.5 w-3.5" />
                        {selectedDevice.blocked ? 'Unblock' : 'Isolate'}
                      </button>
                    )}
                </div>

                {/* Live Speed & 30s Sparkline */}
                <div className="mt-3.5 grid grid-cols-3 gap-2 items-end">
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
                  <div className="text-right">
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">LAN Share</div>
                    <div className="font-mono text-sm font-semibold tabular-nums">
                      {Math.round(
                        ((selectedDevice.inBps + selectedDevice.outBps) /
                          Math.max(1, totalLanBps)) *
                          100
                      )}
                      %
                    </div>
                  </div>
                </div>

                <div className={`mt-2.5 rounded-md border ${tokens.border} ${tokens.surfaceSubtle} p-2`}>
                  <div className="flex items-center justify-between text-[10px] text-slate-500 dark:text-slate-400 mb-1">
                    <span>30-second live activity</span>
                    <span className="font-mono tabular-nums">
                      MAC {selectedDevice.mac} · RTT{' '}
                      {selectedDevice.latencyMs === 0 ? '<1' : selectedDevice.latencyMs} ms
                    </span>
                  </div>
                  <svg viewBox="0 0 280 46" className="h-10 w-full overflow-visible">
                    <polyline
                      fill="none"
                      stroke={
                        selectedDevice.blocked
                          ? '#94A3B8'
                          : !selectedDevice.trusted
                            ? '#EF4444'
                            : '#38BDF8'
                      }
                      strokeWidth="2"
                      strokeLinejoin="round"
                      strokeLinecap="round"
                      points={sparklinePath}
                    />
                  </svg>
                </div>

                {/* Plain-language Risk Assessment ONLY if untrusted or has suspicious destination */}
                {(!selectedDevice.trusted ||
                  selectedDevice.activeDestinations.some((d) => d.suspicious)) && (
                  <div className="mt-3 rounded-md border border-amber-500/30 bg-amber-500/[0.07] p-2.5 text-[11px] leading-relaxed">
                    <div className="flex items-center gap-1.5 font-semibold text-amber-700 dark:text-amber-400">
                      <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                      Why this LAN device needs attention
                    </div>
                    <p className="mt-1 text-slate-700 dark:text-slate-300">
                      {!selectedDevice.trusted
                        ? `Unrecognized ${selectedDevice.vendor} hardware sending sustained outbound traffic to external servers. If you don't recognize this gadget, isolate it immediately—your other home devices won't be affected.`
                        : 'One or more active external destinations on this host are flagged as suspicious.'}
                    </p>
                  </div>
                )}
              </div>

              {/* Where This Device Is Connecting */}
              <div className="flex-1 flex flex-col min-h-0">
                <div
                  className={`flex items-center justify-between border-b ${tokens.border} px-4 py-2 text-[11px] font-medium text-slate-500 dark:text-slate-400`}
                >
                  <span className="inline-flex items-center gap-1.5">
                    <Globe className="h-3.5 w-3.5 text-sky-500" />
                    Active External Destinations ({selectedDevice.activeDestinations.length})
                  </span>
                  <span>Live Rate</span>
                </div>

                <div className="flex-1 overflow-y-auto divide-y divide-slate-200/70 dark:divide-white/[0.06] max-h-[clamp(180px,28vh,460px)]">
                  {selectedDevice.activeDestinations.map((dst) => (
                    <div
                      key={dst.id}
                      className={`px-4 py-2.5 flex items-start justify-between gap-3 ${
                        dst.suspicious && !dst.blocked ? 'bg-red-500/[0.04]' : ''
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-xs font-medium truncate">
                            {dst.domain}
                          </span>
                          {dst.suspicious && (
                            <span className="text-[10px] font-semibold text-red-600 dark:text-red-400 whitespace-nowrap">
                              · Flagged
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                          <span className="font-mono">{dst.ip}:{dst.port}</span>
                          {' · '}
                          {dst.category}
                          {' · '}
                          {dst.country}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <div className="text-right font-mono text-[11px] tabular-nums">
                          <div className="text-sky-600 dark:text-sky-400">
                            ↓ {formatSpeed(dst.blocked ? 0 : dst.inBps)}
                          </div>
                          <div className="text-amber-600 dark:text-amber-400">
                            ↑ {formatSpeed(dst.blocked ? 0 : dst.outBps)}
                          </div>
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
                          className={`rounded border px-2 py-1 text-[10px] font-medium whitespace-nowrap ${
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

                {/* Device Footer Actions */}
                {selectedDevice.type !== 'Workstation' && selectedDevice.type !== 'Router' && (
                  <div
                    className={`flex items-center justify-between border-t ${tokens.border} px-4 py-2.5 text-xs`}
                  >
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      Total transferred: {formatBytes(selectedDevice.totalInBytes + selectedDevice.totalOutBytes)}
                    </span>
                    <button
                      type="button"
                      onClick={() => onToggleTrust(selectedDevice.id)}
                      className={`rounded-md border ${tokens.border} px-2.5 py-1 text-[11px] font-medium hover:bg-slate-100 dark:hover:bg-white/5`}
                    >
                      {selectedDevice.trusted ? 'Mark Untrusted' : 'Trust This Device'}
                    </button>
                  </div>
                )}
              </div>
            </>
          ) : null}
        </section>
      </div>

      {/* Bottom Leaderboard: All Connected Router / LAN Devices with Inline Custom Labeling */}
      <section className={`rounded-xl border ${tokens.surface} overflow-hidden`}>
        <div
          className={`flex flex-wrap items-center justify-between gap-3 border-b ${tokens.border} px-4 py-3`}
        >
          <div className="flex flex-wrap items-center gap-3">
            <div>
              <h2 className="text-sm font-semibold">Connected Network Devices</h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Click Rename on any device to assign a friendly label — saved permanently by MAC address
              </p>
            </div>
            <div className={`inline-flex items-center rounded-md p-0.5 ${tokens.segmentedBg}`}>
              {(
                [
                  { id: 'all', label: 'All Devices' },
                  { id: 'trusted', label: 'Trusted' },
                  { id: 'flagged', label: 'Unrecognized / Flagged' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setTrustFilter(tab.id)}
                  className={`rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                    trustFilter === tab.id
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
            <span className="text-slate-500 dark:text-slate-400">Sort by:</span>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as DeviceSortKey)}
              className={`rounded-md border px-2.5 py-1 text-xs focus:border-sky-500 focus:outline-none ${tokens.inputBg}`}
            >
              <option value="bandwidth">Total Bandwidth (Hogs First)</option>
              <option value="download">Download Speed</option>
              <option value="upload">Upload Speed</option>
              <option value="trust">Unrecognized First</option>
              <option value="name">Device Name</option>
            </select>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className={`border-b ${tokens.border} text-slate-500 dark:text-slate-400`}>
                <th className="py-2.5 pl-4 pr-3 font-medium">Device Label &amp; Hardware</th>
                <th className="px-3 py-2.5 font-medium">Top Destination</th>
                <th className="px-3 py-2.5 font-medium w-48">Live Bandwidth Share</th>
                <th className="px-3 py-2.5 font-medium text-right">Down / Up</th>
                <th className="px-3 py-2.5 font-medium">Status</th>
                <th className="py-2.5 pl-3 pr-4 font-medium text-right">Controls</th>
              </tr>
            </thead>
            <tbody className={`divide-y ${tokens.divider}`}>
              {sortedDevices.map((dev) => {
                const isSelected = selectedDevice?.id === dev.id;
                const devTotal = dev.inBps + dev.outBps;
                const sharePct = Math.round((devTotal / Math.max(1, totalLanBps)) * 100);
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
                      isSelected
                        ? 'bg-sky-500/[0.06]'
                        : !dev.trusted && !dev.blocked
                          ? 'bg-amber-500/[0.04]'
                          : ''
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
                            <div className="flex items-center gap-2">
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
                                className={`inline-flex items-center gap-1 rounded border ${tokens.border} px-1.5 py-0.5 text-[10px] font-medium text-slate-500 hover:border-sky-500/50 hover:text-sky-600 dark:text-slate-400 dark:hover:text-sky-400 shrink-0`}
                                title="Rename device label"
                              >
                                <Edit3 className="h-2.5 w-2.5" />
                                Rename
                              </button>
                            </div>
                          )}
                          <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                            <span className="font-mono">{dev.ip}</span>
                            {' · '}
                            <span className="font-mono">{dev.mac}</span>
                            {' · '}
                            <span>{dev.vendor}</span>
                            {' · '}
                            {dev.connectionType}
                            {' · '}
                            Seen {formatRelativeTime(dev.lastSeen)}
                          </div>
                        </div>
                      </div>
                    </td>

                    <td className="px-3 py-3 max-w-[220px]">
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
                      ) : (
                        <span className="text-slate-400">No active destinations</span>
                      )}
                    </td>

                    <td className="px-3 py-3">
                      <div className="flex items-center gap-2">
                        <div className="flex h-2 flex-1 overflow-hidden rounded-full bg-slate-200 dark:bg-white/10">
                          <div
                            className="bg-sky-500 transition-all duration-300"
                            style={{ width: `${Math.min(100, downWidth)}%` }}
                          />
                          <div
                            className="bg-amber-500 transition-all duration-300"
                            style={{
                              width: `${Math.min(100 - Math.min(100, downWidth), upWidth)}%`,
                            }}
                          />
                        </div>
                        <span className="w-8 text-right font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                          {sharePct}%
                        </span>
                      </div>
                    </td>

                    <td className="px-3 py-3 text-right font-mono text-[11px] tabular-nums whitespace-nowrap">
                      <div className="inline-flex items-center gap-0.5 text-sky-600 dark:text-sky-400">
                        <ArrowDownLeft className="h-3 w-3" />
                        {formatSpeed(dev.inBps)}
                      </div>
                      <div className="flex items-center justify-end gap-0.5 text-amber-600 dark:text-amber-400">
                        <ArrowUpRight className="h-3 w-3" />
                        {formatSpeed(dev.outBps)}
                      </div>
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
                        <span className="inline-flex items-center gap-1 font-medium text-amber-600 dark:text-amber-400">
                          <AlertTriangle className="h-3.5 w-3.5" />
                          Unrecognized
                        </span>
                      )}
                    </td>

                    <td
                      className="py-3 pl-3 pr-4 text-right whitespace-nowrap"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {dev.type === 'Workstation' || dev.type === 'Router' ? (
                        <span className="text-[11px] text-slate-400">
                          {dev.type === 'Workstation' ? 'Local host' : 'Gateway'}
                        </span>
                      ) : (
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => onToggleTrust(dev.id)}
                            className={`rounded border ${tokens.border} px-2 py-1 text-[11px] font-medium hover:bg-slate-100 dark:hover:bg-white/5`}
                          >
                            {dev.trusted ? 'Untrust' : 'Trust'}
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
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
