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
} from '../data/scannerData';
import { usePersistentState } from '../hooks/usePersistentState';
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
}

type ScannerSubTab = 'lan-devices' | 'port-scan';
type ScanProfile = 'common' | 'audit' | 'ping';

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

  const [scanResults, setScanResults] = useState<ScannedHost[]>(INITIAL_SCAN_RESULTS);
  const [isPortScanning, setIsPortScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState(100);
  const [expandedHostId, setExpandedHostId] = useState<string | null>('scan-5');
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
    };
  }, []);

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
    setIsPortScanning(true);
    setScanProgress(4);

    const allHosts = [...INITIAL_SCAN_RESULTS, DISCOVERABLE_SCAN_HOST];
    let step = 0;

    setScanResults([]);
    timerRef.current = window.setInterval(() => {
      step += 1;
      const pct = Math.min(100, Math.round((step / 12) * 100));
      setScanProgress(pct);

      const revealCount = Math.min(allHosts.length, Math.ceil((step / 10) * allHosts.length));
      const now = Date.now();
      setScanResults(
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
        setIsPortScanning(false);
        setScanProgress(100);
      }
    }, 210);
  };

  const stopPortScan = () => {
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    setIsPortScanning(false);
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

  return (
    <div className="space-y-6">
      {/* Sub-navigation switcher between LAN Activity & Map and Subnet & Port Scanner */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className={`inline-flex items-center rounded-lg p-1 ${tokens.segmentedBg}`}>
          <button
            type="button"
            onClick={() => setSubTab('lan-devices')}
            className={`rounded-md px-3.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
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
            className={`rounded-md px-3.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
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
            className={`inline-flex items-center gap-1.5 rounded-md border ${tokens.border} px-3 py-1.5 text-xs font-medium text-slate-700 whitespace-nowrap transition-colors hover:bg-slate-100 disabled:opacity-40 dark:text-slate-200 dark:hover:bg-white/5`}
          >
            <Download className="h-3.5 w-3.5" />
            Export Scan CSV
          </button>
        )}
      </div>

      {subTab === 'lan-devices' ? (
        <LanActivityMapView
          devices={devices}
          isScanning={isScanningLan}
          tokens={tokens}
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
        />
      ) : (
        <>
          {/* Scanner KPI Summary */}
          <div className={`grid grid-cols-2 gap-4 lg:grid-cols-4 border-b ${tokens.border} pb-5`}>
            <div>
              <div className="text-xs text-slate-500 dark:text-slate-400">Active Target</div>
              <div className="mt-1 font-mono text-xl font-semibold tabular-nums">
                {targetCidr}
              </div>
              <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                Profile: {profile === 'audit' ? 'Security Audit' : profile === 'common' ? 'Top 100 Ports' : 'ICMP / ARP Sweep'}
              </div>
            </div>

            <div>
              <div className="text-xs text-slate-500 dark:text-slate-400">Responsive Hosts</div>
              <div className="mt-1 font-mono text-xl font-semibold tabular-nums">
                {scanResults.length}
              </div>
              <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                {isPortScanning ? `Probing subnet (${scanProgress}%)` : 'Sweep complete'}
              </div>
            </div>

            <div>
              <div className="text-xs text-slate-500 dark:text-slate-400">Open Ports Found</div>
              <div className="mt-1 font-mono text-xl font-semibold text-sky-600 tabular-nums dark:text-sky-400">
                {totalOpenPorts}
              </div>
              <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                TCP &amp; UDP listening services
              </div>
            </div>

            <div>
              <div className="text-xs text-slate-500 dark:text-slate-400">Exposed Services</div>
              <div
                className={`mt-1 font-mono text-xl font-semibold tabular-nums ${
                  exposedHostsCount > 0
                    ? 'text-red-600 dark:text-red-400'
                    : 'text-emerald-600 dark:text-emerald-400'
                }`}
              >
                {exposedHostsCount}
              </div>
              <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                {exposedHostsCount > 0 ? 'Unencrypted / risky ports open' : 'No critical exposures'}
              </div>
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
                  <span className="font-mono tabular-nums">{scanProgress}%</span>
                </div>
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-white/10">
                  <div
                    className="h-full bg-sky-500 transition-all duration-200"
                    style={{ width: `${scanProgress}%` }}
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
                                <span className="text-slate-400">Not probed (Ping only)</span>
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
                              {host.ip === '192.168.1.104' ? (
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
