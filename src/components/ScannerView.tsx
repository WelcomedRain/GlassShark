import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Download,
  Radar,
  Search,
  ShieldAlert,
  ShieldBan,
  ShieldCheck,
  Square,
} from 'lucide-react';
import {
  DISCOVERABLE_SCAN_HOST,
  INITIAL_SCAN_RESULTS,
  ScannedHost,
  ScannedPort,
} from '../data/scannerData';
import { usePersistentState } from '../hooks/usePersistentState';
import type { EeroNodeInfo, EeroStatus, EeroSyncResult } from '../types/desktop';
import { CustomFirewallRule, NetworkDevice } from '../types/network';
import { ThemeTokens } from '../types/theme';
import { downloadCsv, formatRelativeTime } from '../utils/format';
import { explainPortShort, explainScannedHost } from '../utils/threatExplainer';
import { LanActivityMapView } from './LanActivityMapView';
import { ThreatExplanationPanel } from './ThreatExplanationPanel';

interface ScannerViewProps {
  devices: NetworkDevice[];
  customRules: CustomFirewallRule[];
  isScanningLan: boolean;
  tokens: ThemeTokens;
  onScanLan: () => void;
  onToggleDeviceTrust: (deviceId: string) => void;
  onToggleDeviceBlock: (deviceId: string) => void;
  onToggleDestinationBlock: (deviceId: string, destinationId: string) => void;
  onRenameDevice: (deviceId: string, name: string) => void;
  onSetDeviceType: (deviceId: string, type: NetworkDevice['type']) => void;
  onSetDeviceConnectionType: (deviceId: string, conn: NetworkDevice['connectionType']) => void;
  onTrustAllDevices: () => void;
  isWindowsDesktop?: boolean;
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

type ScannerSubTab = 'lan-devices' | 'port-scan';
type ScanProfile = 'common' | 'audit' | 'ping';

const SERVICE_PORT_CATALOG: Record<
  string,
  { port: number; service: string; banner: string; risk: ScannedPort['risk'] }
> = {
  Telnet: {
    port: 23,
    service: 'Telnet',
    banner: 'Open TCP/23 Telnet service detected on local LAN',
    risk: 'exposed',
  },
  FTP: {
    port: 21,
    service: 'FTP',
    banner: 'Open TCP/21 plaintext FTP server detected on local LAN',
    risk: 'exposed',
  },
  VNC: {
    port: 5900,
    service: 'VNC',
    banner: 'Open TCP/5900 remote desktop (VNC) listener',
    risk: 'exposed',
  },
  'RTSP Camera': {
    port: 554,
    service: 'RTSP',
    banner: 'RTSP video streaming endpoint',
    risk: 'caution',
  },
  'SMB Share': {
    port: 445,
    service: 'SMB',
    banner: 'Windows / Samba file sharing service',
    risk: 'caution',
  },
  'Windows RDP': {
    port: 3389,
    service: 'RDP',
    banner: 'Microsoft Remote Desktop Protocol listener',
    risk: 'caution',
  },
  'HTTP-Alt': {
    port: 8080,
    service: 'HTTP-Alt',
    banner: 'Alternate unencrypted HTTP web or management port',
    risk: 'caution',
  },
  HTTP: {
    port: 80,
    service: 'HTTP',
    banner: 'Local HTTP web interface',
    risk: 'caution',
  },
  HTTPS: {
    port: 443,
    service: 'HTTPS',
    banner: 'TLS-encrypted HTTPS web service',
    risk: 'normal',
  },
  'HTTPS-Alt': {
    port: 8443,
    service: 'HTTPS-Alt',
    banner: 'Alternate TLS-encrypted web interface',
    risk: 'normal',
  },
  SSH: {
    port: 22,
    service: 'SSH',
    banner: 'OpenSSH encrypted administration shell',
    risk: 'normal',
  },
  'IPP Printer': {
    port: 631,
    service: 'IPP',
    banner: 'Internet Printing Protocol (AirPrint / CUPS)',
    risk: 'normal',
  },
  Printer: {
    port: 9100,
    service: 'JetDirect',
    banner: 'Raw TCP network print spooler',
    risk: 'normal',
  },
  'Apple iOS': {
    port: 62078,
    service: 'Apple Lockdownd',
    banner: 'Apple iOS / iPadOS local Wi-Fi sync daemon',
    risk: 'normal',
  },
  Roku: {
    port: 8060,
    service: 'Roku ECP',
    banner: 'Roku External Control Protocol (local remote control)',
    risk: 'normal',
  },
  Chromecast: {
    port: 8008,
    service: 'Google Cast',
    banner: 'Google Cast / Android TV local casting receiver',
    risk: 'normal',
  },
  Sonos: {
    port: 1400,
    service: 'Sonos UPnP',
    banner: 'Sonos local speaker control endpoint',
    risk: 'normal',
  },
  'Apple AFP': {
    port: 548,
    service: 'AFP',
    banner: 'Apple Filing Protocol share',
    risk: 'normal',
  },
  'NAS / Web': {
    port: 5000,
    service: 'NAS Web / UPnP',
    banner: 'Local NAS management or UPnP HTTP service',
    risk: 'normal',
  },
  'Windows WSD': {
    port: 5357,
    service: 'WSDAPI',
    banner: 'Windows Web Services for Devices discovery',
    risk: 'normal',
  },
};

function buildLiveScannedHostsFromDevices(
  devices: NetworkDevice[],
  profile: ScanProfile
): ScannedHost[] {
  return devices
    .filter((d) => /^\d+\.\d+\.\d+\.\d+$/.test(d.ip))
    .map((d) => {
      const ports: ScannedPort[] = [];
      if (profile !== 'ping' && Array.isArray(d.openServices)) {
        const seenPorts = new Set<number>();
        for (const label of d.openServices) {
          const entry = SERVICE_PORT_CATALOG[label];
          if (!entry || seenPorts.has(entry.port)) continue;
          seenPorts.add(entry.port);
          ports.push({
            port: entry.port,
            protocol: 'TCP',
            service: entry.service,
            banner: entry.banner,
            risk: entry.risk,
          });
        }
        ports.sort((a, b) => a.port - b.port);
      }

      const hasExposed = ports.some((p) => p.risk === 'exposed');
      const hasCaution = ports.some((p) => p.risk === 'caution');
      const exposureLevel: ScannedHost['exposureLevel'] = hasExposed
        ? 'exposed'
        : hasCaution
          ? 'review'
          : 'nominal';

      const osFingerprint =
        d.id === 'win-local-host'
          ? 'Windows 11 (This PC)'
          : d.modelName
            ? `${d.type} · ${d.modelName}`
            : d.eeroNodeName
              ? `${d.type} · via ${d.eeroNodeName}`
              : `${d.type} (${d.connectionType})`;

      return {
        id: d.id,
        ip: d.ip,
        hostname: d.discoveredName || d.name,
        mac: d.mac,
        vendor: d.vendor,
        osFingerprint,
        rttMs: d.latencyMs === 0 ? 0.2 : d.latencyMs,
        exposureLevel,
        lastScanned: d.lastSeen,
        ports,
      };
    });
}

export const ScannerView: React.FC<ScannerViewProps> = ({
  devices,
  customRules,
  isScanningLan,
  tokens,
  onScanLan,
  onToggleDeviceTrust,
  onToggleDeviceBlock,
  onToggleDestinationBlock,
  onRenameDevice,
  onSetDeviceType,
  onSetDeviceConnectionType,
  onTrustAllDevices,
  isWindowsDesktop,
  onBlockIpInFirewall,
  eeroStatus,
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
  const [subTab, setSubTab] = usePersistentState<ScannerSubTab>(
    'prismwire_scanner_subTab_v2',
    'lan-devices'
  );
  const [targetCidr, setTargetCidr] = usePersistentState<string>(
    'prismwire_scanner_cidr',
    '192.168.1.0/24'
  );
  const [profile, setProfile] = usePersistentState<ScanProfile>(
    'prismwire_scanner_profile',
    'audit'
  );
  const [search, setSearch] = useState('');
  const [onlyExposed, setOnlyExposed] = usePersistentState<boolean>(
    'prismwire_scanner_onlyExposed',
    false
  );

  // Web preview uses sample scan results; Windows Desktop ALWAYS renders real scanned devices only
  const [demoScanResults, setDemoScanResults] = useState<ScannedHost[]>(() =>
    isWindowsDesktop ? [] : INITIAL_SCAN_RESULTS
  );
  const [isDemoPortScanning, setIsDemoPortScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState(100);
  const [expandedHostId, setExpandedHostId] = useState<string | null>(() =>
    isWindowsDesktop ? null : 'scan-5'
  );
  const timerRef = useRef<number | null>(null);

  const localHostIp = useMemo(
    () => devices.find((d) => d.id === 'win-local-host')?.ip || '192.168.1.104',
    [devices]
  );

  // On Windows Desktop, automatically keep target CIDR aligned with the real local subnet (e.g. 192.168.4.0/24)
  useEffect(() => {
    if (!isWindowsDesktop) return;
    const sampleIp =
      devices.find((d) => d.id === 'win-local-host' && /^\d+\.\d+\.\d+\.\d+$/.test(d.ip))?.ip ||
      devices.find((d) => /^\d+\.\d+\.\d+\.\d+$/.test(d.ip))?.ip;
    if (sampleIp) {
      const m = /^(\d+\.\d+\.\d+)\.\d+$/.exec(sampleIp);
      if (m) {
        const realCidr = `${m[1]}.0/24`;
        if (targetCidr === '192.168.1.0/24' && realCidr !== '192.168.1.0/24') {
          setTargetCidr(realCidr);
        }
      }
    }
  }, [isWindowsDesktop, devices, targetCidr, setTargetCidr]);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
    };
  }, []);

  const liveWindowsScanResults = useMemo(
    () => (isWindowsDesktop ? buildLiveScannedHostsFromDevices(devices, profile) : []),
    [isWindowsDesktop, devices, profile]
  );

  const scanResults = isWindowsDesktop ? liveWindowsScanResults : demoScanResults;
  const isPortScanning = isWindowsDesktop ? isScanningLan : isDemoPortScanning;

  const blockedIpSet = useMemo(() => {
    const s = new Set<string>();
    customRules.forEach((r) => {
      if (r.action === 'block' && r.targetType === 'ip') {
        s.add(r.target.trim());
      }
    });
    return s;
  }, [customRules]);

  const startPortScan = () => {
    if (isPortScanning) return;

    if (isWindowsDesktop) {
      onScanLan();
      return;
    }

    setIsDemoPortScanning(true);
    setScanProgress(4);

    const allHosts = [...INITIAL_SCAN_RESULTS, DISCOVERABLE_SCAN_HOST];
    let step = 0;

    setDemoScanResults([]);
    timerRef.current = window.setInterval(() => {
      step += 1;
      const pct = Math.min(100, Math.round((step / 12) * 100));
      setScanProgress(pct);

      const revealCount = Math.min(allHosts.length, Math.ceil((step / 10) * allHosts.length));
      const now = Date.now();
      setDemoScanResults(
        allHosts.slice(0, revealCount).map((h) => ({
          ...h,
          lastScanned: now,
          rttMs: Number(Math.max(0.2, h.rttMs + (Math.random() - 0.5) * 1.4).toFixed(1)),
          ports: profile === 'ping' ? [] : h.ports,
        }))
      );

      if (step >= 12) {
        if (timerRef.current) window.clearInterval(timerRef.current);
        timerRef.current = null;
        setIsDemoPortScanning(false);
        setScanProgress(100);
      }
    }, 210);
  };

  const stopPortScan = () => {
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    setIsDemoPortScanning(false);
  };

  const filteredHosts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return scanResults.filter((h) => {
      if (onlyExposed && h.exposureLevel === 'nominal') return false;
      if (!q) return true;
      return (
        h.ip.toLowerCase().includes(q) ||
        h.hostname.toLowerCase().includes(q) ||
        h.vendor.toLowerCase().includes(q) ||
        h.osFingerprint.toLowerCase().includes(q) ||
        h.ports.some(
          (p) =>
            String(p.port).includes(q) || p.service.toLowerCase().includes(q)
        )
      );
    });
  }, [scanResults, search, onlyExposed]);

  const totalOpenPorts = scanResults.reduce((s, h) => s + h.ports.length, 0);
  const exposedHostsCount = scanResults.filter((h) => h.exposureLevel === 'exposed').length;

  const handleExportScan = () => {
    downloadCsv(
      'glassshark-network-scan.csv',
      ['IP', 'Hostname', 'MAC', 'Vendor', 'OS Fingerprint', 'RTT ms', 'Exposure', 'Open Ports'],
      filteredHosts.map((h) => [
        h.ip,
        h.hostname,
        h.mac,
        h.vendor,
        h.osFingerprint,
        h.rttMs,
        h.exposureLevel,
        h.ports.map((p) => `${p.port}/${p.service}`).join('; '),
      ])
    );
  };

  const subTabSwitcher = (
    <div className="flex flex-wrap items-center gap-2">
      <div className={`inline-flex items-center rounded-lg p-0.5 ${tokens.segmentedBg}`}>
        <button
          type="button"
          onClick={() => setSubTab('lan-devices')}
          className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
            subTab === 'lan-devices'
              ? tokens.segmentedActive
              : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
          }`}
        >
          Connected Devices ({devices.length})
        </button>
        <button
          type="button"
          onClick={() => setSubTab('port-scan')}
          className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
            subTab === 'port-scan'
              ? tokens.segmentedActive
              : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
          }`}
        >
          Subnet &amp; Port Scanner
        </button>
      </div>

      {subTab === 'port-scan' && (
        <button
          type="button"
          onClick={handleExportScan}
          disabled={filteredHosts.length === 0}
          className={`inline-flex items-center gap-1.5 rounded-md border ${tokens.border} px-2.5 py-1.5 text-xs font-medium text-slate-700 whitespace-nowrap transition-colors hover:bg-slate-100 disabled:opacity-40 dark:text-slate-200 dark:hover:bg-white/5`}
        >
          <Download className="h-3.5 w-3.5" />
          Export CSV
        </button>
      )}
    </div>
  );

  return (
    <div className="space-y-4">
      {subTab === 'lan-devices' ? (
        <LanActivityMapView
          devices={devices}
          isScanning={isScanningLan}
          tokens={tokens}
          subTabSwitcher={subTabSwitcher}
          onScanNetwork={onScanLan}
          onToggleTrust={onToggleDeviceTrust}
          onToggleBlock={onToggleDeviceBlock}
          onToggleDestinationBlock={onToggleDestinationBlock}
          onRenameDevice={onRenameDevice}
          onSetDeviceType={onSetDeviceType}
          onSetDeviceConnectionType={onSetDeviceConnectionType}
          onTrustAllDevices={onTrustAllDevices}
          isWindowsDesktop={isWindowsDesktop}
          onBlockIpInFirewall={onBlockIpInFirewall}
          eeroStatus={eeroStatus}
          eeroNodes={eeroNodes}
          eeroSyncing={eeroSyncing}
          eeroError={eeroError}
          routerProvider={routerProvider}
          onOpenRouterSync={onOpenRouterSync}
          onStartEeroLogin={onStartEeroLogin}
          onVerifyEeroLogin={onVerifyEeroLogin}
          onSyncEeroNow={onSyncEeroNow}
          onDisconnectEero={onDisconnectEero}
          onClearEeroError={onClearEeroError}
        />
      ) : (
        <>
          {/* Unified Scanner KPI Summary + Sub-Tab Switcher on one compact row */}
          <div
            className={`flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between border-b ${tokens.border} pb-3.5`}
          >
            <div className="grid flex-1 grid-cols-2 gap-x-6 gap-y-2.5 sm:grid-cols-4">
              <div>
                <div className="text-xs text-slate-500 dark:text-slate-400">Active Target</div>
                <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums">
                  {targetCidr}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {profile === 'audit'
                    ? 'Security Audit'
                    : profile === 'common'
                      ? 'Top 100 Ports'
                      : 'ICMP / ARP Sweep'}
                </div>
              </div>

              <div>
                <div className="text-xs text-slate-500 dark:text-slate-400">Responsive Hosts</div>
                <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums">
                  {scanResults.length}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {isPortScanning ? `Probing subnet (${scanProgress}%)` : 'Sweep complete'}
                </div>
              </div>

              <div>
                <div className="text-xs text-slate-500 dark:text-slate-400">Open Ports Found</div>
                <div className="mt-0.5 font-mono text-lg font-semibold text-sky-600 tabular-nums dark:text-sky-400">
                  {totalOpenPorts}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  TCP &amp; UDP listening services
                </div>
              </div>

              <div>
                <div className="text-xs text-slate-500 dark:text-slate-400">Exposed Services</div>
                <div
                  className={`mt-0.5 font-mono text-lg font-semibold tabular-nums ${
                    exposedHostsCount > 0
                      ? 'text-red-600 dark:text-red-400'
                      : 'text-emerald-600 dark:text-emerald-400'
                  }`}
                >
                  {exposedHostsCount}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {exposedHostsCount > 0 ? 'Unencrypted / risky ports open' : 'No critical exposures'}
                </div>
              </div>
            </div>

            <div className="shrink-0 xl:pl-5 xl:border-l xl:border-slate-200/80 dark:xl:border-white/[0.08]">
              {subTabSwitcher}
            </div>
          </div>

          {/* Scan Control Bar */}
          <section className={`rounded-xl border ${tokens.surface} p-4`}>
            <div className="flex flex-wrap items-end gap-3">
              <div className="flex-1 min-w-[200px]">
                <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  Target Subnet or Host IP
                </label>
                <input
                  type="text"
                  value={targetCidr}
                  onChange={(e) => setTargetCidr(e.target.value)}
                  className={`mt-1 w-full rounded-md border px-3 py-1.5 font-mono text-xs focus:border-sky-500 focus:outline-none ${tokens.inputBg}`}
                  placeholder="192.168.1.0/24"
                />
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  Scan Profile
                </label>
                <select
                  value={profile}
                  onChange={(e) => setProfile(e.target.value as ScanProfile)}
                  className={`mt-1 rounded-md border px-3 py-1.5 text-xs focus:border-sky-500 focus:outline-none ${tokens.inputBg}`}
                >
                  <option value="audit">Security Audit (Ports + Banners)</option>
                  <option value="common">Quick Common Ports</option>
                  <option value="ping">Fast ARP / Ping Sweep</option>
                </select>
              </div>

              {isPortScanning ? (
                <button
                  type="button"
                  onClick={stopPortScan}
                  className="inline-flex items-center gap-1.5 rounded-md bg-red-600 px-4 py-1.5 text-xs font-medium text-white whitespace-nowrap hover:bg-red-500"
                >
                  <Square className="h-3.5 w-3.5" />
                  Stop Scan
                </button>
              ) : (
                <button
                  type="button"
                  onClick={startPortScan}
                  className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-4 py-1.5 text-xs font-medium text-white whitespace-nowrap hover:bg-slate-800 dark:bg-sky-600 dark:hover:bg-sky-500"
                >
                  <Radar className="h-3.5 w-3.5" />
                  Run Network Scan
                </button>
              )}
            </div>

            {isPortScanning && (
              <div className="mt-3.5">
                <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                  <span>Probing {targetCidr} for active hosts and open services...</span>
                  <span className="font-mono tabular-nums">
                    {isWindowsDesktop ? 'Live scan' : `${scanProgress}%`}
                  </span>
                </div>
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-white/10">
                  <div
                    className={`h-full bg-sky-500 transition-all duration-200 ${
                      isWindowsDesktop ? 'w-2/3 animate-pulse' : ''
                    }`}
                    style={isWindowsDesktop ? undefined : { width: `${scanProgress}%` }}
                  />
                </div>
              </div>
            )}
          </section>

          {/* Discovered Hosts & Open Ports Table */}
          <section className={`rounded-xl border ${tokens.surface} overflow-hidden`}>
            <div className={`flex flex-wrap items-center justify-between gap-3 border-b ${tokens.border} px-4 py-3`}>
              <h2 className="text-sm font-semibold">Discovered Hosts &amp; Open Services</h2>
              <div className="flex items-center gap-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Filter IP, OS, or port..."
                    className={`w-52 rounded-md border py-1 pl-8 pr-2.5 text-xs focus:border-sky-500 focus:outline-none ${tokens.inputBg}`}
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setOnlyExposed((v) => !v)}
                  className={`rounded-md border px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                    onlyExposed
                      ? 'border-red-500/50 bg-red-500/10 text-red-600 dark:text-red-400'
                      : `${tokens.border} text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200`
                  }`}
                >
                  Review / Exposed Only
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className={`border-b ${tokens.border} text-slate-500 dark:text-slate-400`}>
                    <th className="py-2.5 pl-4 pr-3 font-medium">Host &amp; Hardware</th>
                    <th className="px-3 py-2.5 font-medium">OS Fingerprint</th>
                    <th className="px-3 py-2.5 font-medium">Open Ports</th>
                    <th className="px-3 py-2.5 font-medium">Posture</th>
                    <th className="px-3 py-2.5 font-medium text-right">RTT</th>
                    <th className="py-2.5 pl-3 pr-4 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className={`divide-y ${tokens.divider}`}>
                  {filteredHosts.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-10 text-center text-slate-500 dark:text-slate-400">
                        {isPortScanning
                          ? 'Scanning subnet for responsive hosts...'
                          : 'No hosts match the active filter.'}
                      </td>
                    </tr>
                  ) : (
                    filteredHosts.map((host) => {
                      const isExpanded = expandedHostId === host.id;
                      const isBlocked = blockedIpSet.has(host.ip);
                      return (
                        <React.Fragment key={host.id}>
                          <tr
                            className={`transition-colors ${tokens.rowHover} ${
                              host.exposureLevel === 'exposed'
                                ? 'bg-red-500/[0.04]'
                                : ''
                            }`}
                          >
                            <td className="py-3 pl-4 pr-3">
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedHostId(isExpanded ? null : host.id)
                                }
                                className="flex items-start gap-2 text-left group"
                              >
                                <span className="mt-0.5 text-slate-400">
                                  {isExpanded ? (
                                    <ChevronDown className="h-3.5 w-3.5" />
                                  ) : (
                                    <ChevronRight className="h-3.5 w-3.5" />
                                  )}
                                </span>
                                <div>
                                  <div className="font-mono font-medium group-hover:text-sky-600 dark:group-hover:text-sky-400">
                                    {host.ip}{' '}
                                    <span className="font-sans font-normal text-slate-500 dark:text-slate-400">
                                      ({host.hostname})
                                    </span>
                                  </div>
                                  <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                                    <span className="font-mono">{host.mac}</span>
                                    <span className="mx-1.5" aria-hidden="true">·</span>
                                    <span>{host.vendor}</span>
                                  </div>
                                </div>
                              </button>
                            </td>

                            <td className="px-3 py-3 text-slate-700 dark:text-slate-300 whitespace-nowrap">
                              {host.osFingerprint}
                            </td>

                            <td className="px-3 py-3 font-mono text-[11px]">
                              {host.ports.length === 0 ? (
                                <span className="text-slate-400">
                                  {profile === 'ping'
                                    ? 'Not probed (Ping only)'
                                    : 'No common ports open'}
                                </span>
                              ) : (
                                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                  {host.ports.map((p, i) => (
                                    <React.Fragment key={`${p.port}-${p.protocol}`}>
                                      {i > 0 && (
                                        <span className="text-slate-400" aria-hidden="true">
                                          ·
                                        </span>
                                      )}
                                      <span
                                        className={
                                          p.risk === 'exposed'
                                            ? 'font-semibold text-red-600 dark:text-red-400'
                                            : p.risk === 'caution'
                                              ? 'font-medium text-amber-600 dark:text-amber-400'
                                              : 'text-slate-700 dark:text-slate-300'
                                        }
                                      >
                                        {p.port}/{p.service}
                                      </span>
                                    </React.Fragment>
                                  ))}
                                </div>
                              )}
                            </td>

                            <td className="px-3 py-3 whitespace-nowrap">
                              {host.exposureLevel === 'exposed' ? (
                                <span className="inline-flex items-center gap-1 font-medium text-red-600 dark:text-red-400">
                                  <ShieldAlert className="h-3.5 w-3.5" />
                                  Exposed
                                </span>
                              ) : host.exposureLevel === 'review' ? (
                                <span className="inline-flex items-center gap-1 font-medium text-amber-600 dark:text-amber-400">
                                  <AlertTriangle className="h-3.5 w-3.5" />
                                  Review
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                                  <ShieldCheck className="h-3.5 w-3.5" />
                                  Nominal
                                </span>
                              )}
                            </td>

                            <td className="px-3 py-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
                              {host.rttMs.toFixed(1)} ms
                            </td>

                            <td className="py-3 pl-3 pr-4 text-right whitespace-nowrap">
                              {host.ip === localHostIp || host.id === 'win-local-host' ? (
                                <span className="text-[11px] text-slate-400">Local host</span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onBlockIpInFirewall(
                                      host.ip,
                                      `Blocked from Scanner (${host.hostname})`
                                    )
                                  }
                                  disabled={isBlocked}
                                  className={`inline-flex items-center gap-1 rounded border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                                    isBlocked
                                      ? 'border-red-500/40 bg-red-500/10 text-red-600 dark:text-red-400'
                                      : `${tokens.border} text-slate-700 hover:border-red-500/50 hover:text-red-600 dark:text-slate-300 dark:hover:text-red-400`
                                  }`}
                                >
                                  <ShieldBan className="h-3 w-3" />
                                  {isBlocked ? 'IP Blocked' : 'Block IP'}
                                </button>
                              )}
                            </td>
                          </tr>

                          {/* Expanded Port & Service Banner Details + Plain-Language Risk Assessment */}
                          {isExpanded && host.ports.length > 0 && (() => {
                            const hostExplanation = explainScannedHost(host);
                            return (
                              <tr className={tokens.surfaceSubtle}>
                                <td colSpan={6} className="px-8 py-4 space-y-3.5">
                                  <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                                    <span className="font-medium text-slate-700 dark:text-slate-300">
                                      Service Banners &amp; Port Inspection — {host.ip}
                                    </span>
                                    <span className="font-mono">
                                      Scanned {formatRelativeTime(host.lastScanned)}
                                    </span>
                                  </div>
                                  <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
                                    {host.ports.map((p) => {
                                      const note = explainPortShort(p);
                                      return (
                                        <div
                                          key={`${host.id}-${p.port}`}
                                          className={`rounded-md border ${tokens.border} px-3 py-2.5 text-xs`}
                                        >
                                          <div className="flex items-center justify-between">
                                            <span className="font-mono font-semibold">
                                              {p.port}/{p.protocol} · {p.service}
                                            </span>
                                            <span
                                              className={`text-[11px] font-medium ${
                                                p.risk === 'exposed'
                                                  ? 'text-red-600 dark:text-red-400'
                                                  : p.risk === 'caution'
                                                    ? 'text-amber-600 dark:text-amber-400'
                                                    : 'text-emerald-600 dark:text-emerald-400'
                                              }`}
                                            >
                                              {p.risk === 'exposed'
                                                ? 'Exposed'
                                                : p.risk === 'caution'
                                                  ? 'Review'
                                                  : 'Normal'}
                                            </span>
                                          </div>
                                          <div className="mt-1 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                                            {p.banner}
                                          </div>
                                          {note && (
                                            <p className="mt-1.5 text-[11px] leading-relaxed text-slate-700 dark:text-slate-300">
                                              {note}
                                            </p>
                                          )}
                                        </div>
                                      );
                                    })}
                                  </div>

                                  {hostExplanation && (
                                    <ThreatExplanationPanel explanation={hostExplanation} compact />
                                  )}
                                </td>
                              </tr>
                            );
                          })()}
                        </React.Fragment>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
};
