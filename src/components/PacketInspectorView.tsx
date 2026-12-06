import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Download,
  Filter,
  Globe,
  Lock,
  LockOpen,
  Pause,
  Play,
  ShieldAlert,
  ShieldBan,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { usePersistentState } from '../hooks/usePersistentState';
import {
  CapturedFrame,
  DnsQueryRecord,
  NetworkApp,
} from '../types/network';
import { ThemeTokens } from '../types/theme';
import {
  downloadCsv,
  formatBytes,
  formatSpeed,
  formatTime,
} from '../utils/format';
import { explainAppImpact, explainAppThreat } from '../utils/threatExplainer';

interface PacketInspectorViewProps {
  frames: CapturedFrame[];
  dnsQueries: DnsQueryRecord[];
  apps: NetworkApp[];
  isPaused: boolean;
  tokens: ThemeTokens;
  onTogglePause: () => void;
  onClearFrames: () => void;
  onToggleAppBlock: (appId: string) => void;
  onAddIpRule: (ip: string, note: string) => void;
  onAddDomainRule: (domain: string, note: string) => void;
  onInspectApp: (appId: string) => void;
}

type InspectorMode = 'packets' | 'dns' | 'conversations';

interface FilterPreset {
  id: string;
  label: string;
  expression: string;
}

const FILTER_PRESETS: FilterPreset[] = [
  { id: 'all', label: 'All Frames', expression: '' },
  { id: 'flagged', label: 'Flagged / Suspicious', expression: 'risk == suspicious || risk == elevated' },
  { id: 'plaintext', label: 'Unencrypted Only', expression: '!tls && !https' },
  { id: 'port4444', label: 'Port 4444 / C2', expression: 'tcp.port == 4444 || tcp.port == 8443 || tcp.port == 3333' },
  { id: 'dns', label: 'DNS Traffic', expression: 'dns' },
  { id: 'dropped', label: 'Firewall Dropped', expression: 'dropped' },
];

/** Evaluates a single Wireshark-like display filter clause against a captured frame */
function evalSingleClause(frame: CapturedFrame, rawClause: string): boolean {
  let clause = rawClause.trim();
  if (!clause) return true;

  let negate = false;
  if (clause.startsWith('!')) {
    negate = true;
    clause = clause.slice(1).trim();
  }

  const lower = clause.toLowerCase();
  let matched = false;

  // Binary comparison operators: ==, !=, >, <
  const cmpMatch = lower.match(/^([a-z0-9_.]+)\s*(==|!=|>=|<=|>|<|contains)\s*(.+)$/);
  if (cmpMatch) {
    const [, field, op, rawVal] = cmpMatch;
    const val = rawVal.replace(/^["']|["']$/g, '').trim();

    const compareStr = (actual: string) => {
      const a = actual.toLowerCase();
      if (op === '==') return a === val || a.includes(val);
      if (op === '!=') return a !== val && !a.includes(val);
      if (op === 'contains') return a.includes(val);
      return false;
    };

    const compareNum = (actual: number) => {
      const n = Number(val);
      if (Number.isNaN(n)) return false;
      if (op === '==') return actual === n;
      if (op === '!=') return actual !== n;
      if (op === '>') return actual > n;
      if (op === '<') return actual < n;
      if (op === '>=') return actual >= n;
      if (op === '<=') return actual <= n;
      return false;
    };

    switch (field) {
      case 'port':
      case 'tcp.port':
      case 'udp.port':
        matched = compareNum(frame.dstPort) || compareNum(frame.srcPort);
        break;
      case 'ip.dst':
        matched = compareStr(frame.dstIp);
        break;
      case 'ip.src':
        matched = compareStr(frame.srcIp);
        break;
      case 'ip.addr':
      case 'ip':
        matched = compareStr(frame.dstIp) || compareStr(frame.srcIp);
        break;
      case 'host':
      case 'dns.qry.name':
      case 'tls.sni':
        matched = compareStr(frame.dstHost);
        break;
      case 'country':
        matched = compareStr(frame.countryCode) || compareStr(frame.country);
        break;
      case 'app':
      case 'process':
        matched = compareStr(frame.appName) || compareStr(frame.binaryName);
        break;
      case 'risk':
        matched = compareStr(frame.riskLevel);
        break;
      case 'proto':
      case 'protocol':
        matched = compareStr(frame.protocol);
        break;
      case 'bytes':
      case 'frame.len':
        matched = compareNum(frame.lengthBytes);
        break;
      default:
        matched =
          frame.info.toLowerCase().includes(val) ||
          frame.dstHost.toLowerCase().includes(val) ||
          frame.appName.toLowerCase().includes(val);
    }
  } else {
    // Shorthand protocol / flag keywords or free text search
    switch (lower) {
      case 'tcp':
        matched = frame.protocol === 'TCP' || frame.protocol === 'HTTPS' || frame.protocol === 'TLS' || frame.protocol === 'HTTP';
        break;
      case 'udp':
        matched = frame.protocol === 'UDP' || frame.protocol === 'WebRTC';
        break;
      case 'dns':
        matched = frame.protocol === 'DNS';
        break;
      case 'tls':
        matched = frame.protocol === 'TLS' || frame.encrypted;
        break;
      case 'https':
        matched = frame.protocol === 'HTTPS';
        break;
      case 'http':
        matched = frame.protocol === 'HTTP';
        break;
      case 'webrtc':
        matched = frame.protocol === 'WebRTC';
        break;
      case 'dropped':
      case 'blocked':
        matched = frame.dropped;
        break;
      case 'suspicious':
      case 'flagged':
        matched = frame.riskLevel !== 'safe';
        break;
      case 'unencrypted':
      case 'plaintext':
        matched = !frame.encrypted;
        break;
      default:
        matched =
          frame.appName.toLowerCase().includes(lower) ||
          frame.binaryName.toLowerCase().includes(lower) ||
          frame.dstHost.toLowerCase().includes(lower) ||
          frame.dstIp.toLowerCase().includes(lower) ||
          frame.country.toLowerCase().includes(lower) ||
          frame.protocol.toLowerCase().includes(lower) ||
          frame.info.toLowerCase().includes(lower) ||
          String(frame.dstPort) === lower;
    }
  }

  return negate ? !matched : matched;
}

function matchesDisplayFilter(frame: CapturedFrame, expr: string): boolean {
  const trimmed = expr.trim();
  if (!trimmed) return true;
  // Support OR (||) of AND (&&) groups
  const orGroups = trimmed.split('||');
  return orGroups.some((group) => {
    const andClauses = group.split('&&');
    return andClauses.every((clause) => evalSingleClause(frame, clause));
  });
}

export const PacketInspectorView: React.FC<PacketInspectorViewProps> = ({
  frames,
  dnsQueries,
  apps,
  isPaused,
  tokens,
  onTogglePause,
  onClearFrames,
  onToggleAppBlock,
  onAddIpRule,
  onAddDomainRule,
  onInspectApp,
}) => {
  const [mode, setMode] = usePersistentState<InspectorMode>(
    'prismwire_inspect_mode',
    'packets'
  );
  const [displayFilter, setDisplayFilter] = usePersistentState<string>(
    'prismwire_inspect_filter',
    ''
  );
  const [selectedFrameId, setSelectedFrameId] = useState<string | null>(null);
  const [selectedFrameSnapshot, setSelectedFrameSnapshot] = useState<CapturedFrame | null>(null);
  const [dnsOnlyFlagged, setDnsOnlyFlagged] = usePersistentState<boolean>(
    'prismwire_inspect_dnsFlagged',
    false
  );
  const [expandedLayers, setExpandedLayers] = useState<Record<string, boolean>>({
    frame: true,
    ip: true,
    transport: true,
    app: true,
  });

  const appMap = useMemo(() => {
    const m = new Map<string, NetworkApp>();
    apps.forEach((a) => m.set(a.id, a));
    return m;
  }, [apps]);

  const filteredFrames = useMemo(
    () => frames.filter((f) => matchesDisplayFilter(f, displayFilter)),
    [frames, displayFilter]
  );

  const selectedFrame = useMemo(() => {
    if (selectedFrameId) {
      const found = filteredFrames.find((f) => f.id === selectedFrameId);
      if (found) return found;
      // Preserve user's clicked frame even after the 140-frame ring buffer rolls past it
      if (selectedFrameSnapshot && selectedFrameSnapshot.id === selectedFrameId) {
        return selectedFrameSnapshot;
      }
    }
    return (
      filteredFrames.find((f) => f.riskLevel !== 'safe') ??
      filteredFrames[0] ??
      null
    );
  }, [filteredFrames, selectedFrameId, selectedFrameSnapshot]);

  const selectedLinkedApp = selectedFrame ? appMap.get(selectedFrame.appId) : undefined;
  const selectedThreatExplanation =
    selectedLinkedApp && selectedLinkedApp.riskLevel !== 'safe'
      ? explainAppThreat(selectedLinkedApp)
      : null;
  const selectedAppImpact =
    selectedLinkedApp && !selectedThreatExplanation
      ? explainAppImpact(selectedLinkedApp)
      : null;

  const filteredDns = useMemo(() => {
    const q = displayFilter.trim().toLowerCase();
    return dnsQueries.filter((d) => {
      if (dnsOnlyFlagged && d.riskLevel === 'safe') return false;
      if (!q || q === 'dns') return true;
      return (
        d.domain.toLowerCase().includes(q) ||
        d.appName.toLowerCase().includes(q) ||
        d.resolvedIp.toLowerCase().includes(q) ||
        d.country.toLowerCase().includes(q)
      );
    });
  }, [dnsQueries, dnsOnlyFlagged, displayFilter]);

  // Wireshark-style Conversations table with In/Out exfiltration balance & beaconing rhythm
  const conversations = useMemo(() => {
    const rows: {
      id: string;
      app: NetworkApp;
      hostIp: string;
      hostname: string;
      country: string;
      countryCode: string;
      port: number;
      protocol: string;
      inBps: number;
      outBps: number;
      totalBytes: number;
      uploadPct: number;
      pattern: 'Periodic Beacon' | 'Heavy Egress' | 'Symmetric Stream' | 'Normal Download';
      flagged: boolean;
      blocked: boolean;
    }[] = [];

    apps.forEach((app) => {
      app.hosts.forEach((host) => {
        const isBlocked = app.firewallState === 'blocked' || Boolean(host.blocked);
        const totalSpeed = Math.max(1, host.inBps + host.outBps);
        const uploadPct = Math.round((host.outBps / totalSpeed) * 100);
        const isFlagged = Boolean(host.suspicious) || app.riskLevel !== 'safe';

        let pattern: 'Periodic Beacon' | 'Heavy Egress' | 'Symmetric Stream' | 'Normal Download' =
          'Normal Download';
        if (app.riskLevel === 'elevated') {
          pattern = 'Periodic Beacon';
        } else if (uploadPct >= 72) {
          pattern = 'Heavy Egress';
        } else if (uploadPct >= 35 && uploadPct <= 65) {
          pattern = 'Symmetric Stream';
        }

        rows.push({
          id: `${app.id}-${host.id}`,
          app,
          hostIp: host.ip,
          hostname: host.hostname,
          country: host.country,
          countryCode: host.countryCode,
          port: host.port,
          protocol: host.protocol,
          inBps: isBlocked ? 0 : host.inBps,
          outBps: isBlocked ? 0 : host.outBps,
          totalBytes: host.totalBytes,
          uploadPct: isBlocked ? 0 : uploadPct,
          pattern,
          flagged: isFlagged,
          blocked: isBlocked,
        });
      });
    });

    return rows.sort((a, b) => {
      if (a.flagged !== b.flagged) return a.flagged ? -1 : 1;
      return b.inBps + b.outBps - (a.inBps + a.outBps);
    });
  }, [apps]);

  const handleExportFrames = () => {
    downloadCsv(
      'glassshark-packet-capture.csv',
      ['No', 'Time', 'Process', 'Source', 'Destination', 'Host', 'Protocol', 'Port', 'Bytes', 'Status', 'Info'],
      filteredFrames.map((f) => [
        f.frameNo,
        new Date(f.timestamp).toISOString(),
        f.appName,
        `${f.srcIp}:${f.srcPort}`,
        `${f.dstIp}:${f.dstPort}`,
        f.dstHost,
        f.protocol,
        f.dstPort,
        f.lengthBytes,
        f.dropped ? 'DROPPED' : f.riskLevel,
        f.info,
      ])
    );
  };

  const toggleLayer = (key: string) => {
    setExpandedLayers((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const unencryptedCount = frames.filter((f) => !f.encrypted && !f.dropped).length;
  const droppedCount = frames.filter((f) => f.dropped).length;
  const flaggedDnsCount = dnsQueries.filter((d) => d.riskLevel !== 'safe').length;

  return (
    <div className="space-y-5">
      {/* Top Sub-Mode Switcher & Capture Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className={`inline-flex items-center rounded-lg p-1 ${tokens.segmentedBg}`}>
          {(
            [
              { id: 'packets', label: `Live Packet Stream (${frames.length})` },
              { id: 'dns', label: `DNS Query Log (${dnsQueries.length})` },
              { id: 'conversations', label: `Conversations & Egress Balance (${conversations.length})` },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setMode(tab.id)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                mode === tab.id
                  ? tokens.segmentedActive
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onTogglePause}
            className={`inline-flex items-center gap-1.5 rounded-md border ${tokens.border} px-3 py-1.5 text-xs font-medium whitespace-nowrap hover:bg-slate-100 dark:hover:bg-white/5`}
          >
            {isPaused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
            {isPaused ? 'Resume Capture' : 'Pause Capture'}
          </button>

          {mode === 'packets' && (
            <>
              <button
                type="button"
                onClick={onClearFrames}
                className={`inline-flex items-center gap-1.5 rounded-md border ${tokens.border} px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-white/5`}
                title="Clear packet buffer"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Clear
              </button>
              <button
                type="button"
                onClick={handleExportFrames}
                className={`inline-flex items-center gap-1.5 rounded-md border ${tokens.border} px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-white/5`}
              >
                <Download className="h-3.5 w-3.5" />
                Export CSV
              </button>
            </>
          )}
        </div>
      </div>

      {/* Wireshark-Style Display Filter Bar */}
      {mode !== 'conversations' && (
        <section className={`rounded-xl border ${tokens.surface} p-3.5 space-y-2.5`}>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[260px]">
              <Filter className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-sky-500" />
              <input
                type="text"
                value={displayFilter}
                onChange={(e) => setDisplayFilter(e.target.value)}
                placeholder="Display filter (e.g. tcp.port == 4444 || risk == suspicious, !tls, ip.dst == 185.220.101.44, dns)"
                className={`w-full rounded-md border py-1.5 pl-9 pr-24 font-mono text-xs focus:border-sky-500 focus:outline-none ${tokens.inputBg}`}
              />
              {displayFilter && (
                <button
                  type="button"
                  onClick={() => setDisplayFilter('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded px-2 py-0.5 text-[11px] text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
                >
                  Clear
                </button>
              )}
            </div>

            <div className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
              {mode === 'packets'
                ? `${filteredFrames.length} / ${frames.length} frames · ${unencryptedCount} unencrypted · ${droppedCount} dropped`
                : `${filteredDns.length} DNS queries · ${flaggedDnsCount} flagged`}
            </div>
          </div>

          {mode === 'packets' ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-slate-500 dark:text-slate-400 mr-1">
                Quick filters:
              </span>
              {FILTER_PRESETS.map((preset) => {
                const active = displayFilter === preset.expression;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => setDisplayFilter(preset.expression)}
                    className={`rounded-md border px-2.5 py-1 text-[11px] font-medium whitespace-nowrap transition-colors ${
                      active
                        ? 'border-sky-500/60 bg-sky-500/12 text-sky-700 dark:text-sky-300'
                        : `${tokens.border} text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200`
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="flex items-center justify-between text-xs">
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                {typeof window !== 'undefined' && window.glasssharkDesktop?.isDesktop
                  ? 'Live Windows DNS Client cache lookups (Get-DnsClientCache)'
                  : 'Inspecting sample DNS lookups (browser preview mode)'}
              </span>
              <button
                type="button"
                onClick={() => setDnsOnlyFlagged((v) => !v)}
                className={`rounded-md border px-2.5 py-1 text-[11px] font-medium whitespace-nowrap ${
                  dnsOnlyFlagged
                    ? 'border-red-500/50 bg-red-500/10 text-red-600 dark:text-red-400'
                    : `${tokens.border} text-slate-600 dark:text-slate-400`
                }`}
              >
                Flagged Domains Only ({flaggedDnsCount})
              </button>
            </div>
          )}
        </section>
      )}

      {/* MODE A: WIRESHARK-INSPIRED LIVE PACKET STREAM + PROTOCOL DISSECTOR */}
      {mode === 'packets' && (
        <div className="space-y-4">
          {/* Pane 1: Color-Coded Live Frame Table */}
          <section className={`rounded-xl border ${tokens.surface} overflow-hidden`}>
            <div className="max-h-[clamp(240px,42vh,720px)] overflow-auto">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 z-10 bg-slate-50 dark:bg-[#0D1320]">
                  <tr className={`border-b ${tokens.border} text-slate-500 dark:text-slate-400`}>
                    <th className="py-2 pl-3 pr-2 font-medium w-16">No.</th>
                    <th className="px-2 py-2 font-medium w-24">Time</th>
                    <th className="px-2 py-2 font-medium">Process</th>
                    <th className="px-2 py-2 font-medium">Destination</th>
                    <th className="px-2 py-2 font-medium w-20">Proto</th>
                    <th className="px-2 py-2 font-medium w-16 text-right">Port</th>
                    <th className="px-2 py-2 font-medium w-16 text-right">Len</th>
                    <th className="py-2 pl-2 pr-3 font-medium">Info</th>
                  </tr>
                </thead>
                <tbody className={`divide-y ${tokens.divider} font-mono text-[11px]`}>
                  {filteredFrames.length === 0 ? (
                    <tr>
                      <td
                        colSpan={8}
                        className="py-10 text-center font-sans text-xs text-slate-500 dark:text-slate-400"
                      >
                        <div>No packets match your display filter.</div>
                        {displayFilter.trim().toLowerCase() === 'dns' && dnsQueries.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setMode('dns')}
                            className="mt-2 inline-flex items-center gap-1 rounded-md border border-sky-500/40 bg-sky-500/10 px-3 py-1 text-xs font-medium text-sky-700 hover:bg-sky-500/15 dark:text-sky-300"
                          >
                            View {dnsQueries.length} cached lookups in DNS Query Log
                          </button>
                        )}
                      </td>
                    </tr>
                  ) : (
                    filteredFrames.map((f) => {
                      const isSelected = selectedFrame?.id === f.id;
                      const rowTint = isSelected
                        ? 'bg-sky-500/15 border-l-2 border-l-sky-500'
                        : f.dropped
                          ? 'bg-slate-500/[0.06] text-slate-400 line-through'
                          : f.riskLevel === 'suspicious'
                            ? 'bg-red-500/[0.07]'
                            : f.riskLevel === 'elevated'
                              ? 'bg-amber-500/[0.06]'
                              : '';

                      return (
                        <tr
                          key={f.id}
                          onClick={() => {
                            setSelectedFrameId(f.id);
                            setSelectedFrameSnapshot(f);
                          }}
                          className={`cursor-pointer ${tokens.rowHover} ${rowTint}`}
                        >
                          <td className="py-1.5 pl-3 pr-2 tabular-nums text-slate-500 dark:text-slate-400">
                            {f.frameNo}
                          </td>
                          <td className="px-2 py-1.5 tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                            {formatTime(f.timestamp)}
                          </td>
                          <td className="px-2 py-1.5 font-sans font-medium whitespace-nowrap">
                            {f.appName}
                          </td>
                          <td className="px-2 py-1.5 whitespace-nowrap">
                            <span>{f.dstIp}</span>
                            <span className="ml-1.5 text-slate-400">({f.countryCode})</span>
                          </td>
                          <td className="px-2 py-1.5 whitespace-nowrap">
                            <span
                              className={
                                f.dropped
                                  ? 'text-slate-500'
                                  : f.riskLevel === 'suspicious'
                                    ? 'font-semibold text-red-600 dark:text-red-400'
                                    : f.protocol === 'DNS'
                                      ? 'text-sky-600 dark:text-sky-400'
                                      : f.encrypted
                                        ? 'text-emerald-600 dark:text-emerald-400'
                                        : 'text-amber-600 dark:text-amber-400'
                              }
                            >
                              {f.protocol}
                            </span>
                          </td>
                          <td className="px-2 py-1.5 text-right tabular-nums">{f.dstPort}</td>
                          <td className="px-2 py-1.5 text-right tabular-nums text-slate-500 dark:text-slate-400">
                            {f.lengthBytes}
                          </td>
                          <td className="py-1.5 pl-2 pr-3 max-w-md truncate">
                            {f.info}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {/* Pane 2 & 3: Layered Protocol Dissector + Stream & Risk Inspector */}
          {selectedFrame && (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              {/* Left: Expandable Protocol Dissector Tree */}
              <section
                className={`lg:col-span-7 rounded-xl border ${tokens.surface} p-4 space-y-2 text-xs`}
              >
                <div className="flex items-center justify-between pb-1">
                  <h3 className="text-xs font-semibold">
                    Protocol Dissector — Frame #{selectedFrame.frameNo}
                  </h3>
                  <span
                    className={`inline-flex items-center gap-1 text-[11px] font-medium ${
                      selectedFrame.encrypted
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-amber-600 dark:text-amber-400'
                    }`}
                  >
                    {selectedFrame.encrypted ? (
                      <>
                        <Lock className="h-3 w-3" /> Encrypted ({selectedFrame.protocol})
                      </>
                    ) : (
                      <>
                        <LockOpen className="h-3 w-3" /> Unencrypted / Raw Payload
                      </>
                    )}
                  </span>
                </div>

                {/* Layer 1: Frame */}
                <div className={`rounded-md border ${tokens.border}`}>
                  <button
                    type="button"
                    onClick={() => toggleLayer('frame')}
                    className="flex w-full items-center gap-1.5 px-3 py-2 text-left font-mono text-[11px] font-medium hover:bg-slate-50 dark:hover:bg-white/[0.03]"
                  >
                    {expandedLayers.frame ? (
                      <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
                    )}
                    Frame {selectedFrame.frameNo}: {selectedFrame.lengthBytes} bytes on wire (
                    {selectedFrame.lengthBytes * 8} bits)
                  </button>
                  {expandedLayers.frame && (
                    <div className="border-t border-slate-200/70 dark:border-white/[0.06] px-7 py-2 font-mono text-[11px] space-y-0.5 text-slate-600 dark:text-slate-400">
                      <div>Arrival Time: {formatTime(selectedFrame.timestamp)}</div>
                      <div>
                        Owning Process: {selectedFrame.appName} ({selectedFrame.binaryName})
                      </div>
                      <div>
                        Firewall Verdict:{' '}
                        <span
                          className={
                            selectedFrame.dropped
                              ? 'font-semibold text-red-500'
                              : 'text-emerald-600 dark:text-emerald-400'
                          }
                        >
                          {selectedFrame.dropped ? 'DROPPED BY RULE' : 'PERMITTED'}
                        </span>
                      </div>
                    </div>
                  )}
                </div>

                {/* Layer 2: IPv4 */}
                <div className={`rounded-md border ${tokens.border}`}>
                  <button
                    type="button"
                    onClick={() => toggleLayer('ip')}
                    className="flex w-full items-center gap-1.5 px-3 py-2 text-left font-mono text-[11px] font-medium hover:bg-slate-50 dark:hover:bg-white/[0.03]"
                  >
                    {expandedLayers.ip ? (
                      <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
                    )}
                    Internet Protocol Version 4, Src: {selectedFrame.srcIp}, Dst:{' '}
                    {selectedFrame.dstIp}
                  </button>
                  {expandedLayers.ip && (
                    <div className="border-t border-slate-200/70 dark:border-white/[0.06] px-7 py-2 font-mono text-[11px] space-y-0.5 text-slate-600 dark:text-slate-400">
                      <div>
                        Remote Hostname: {selectedFrame.dstHost} ({selectedFrame.country})
                      </div>
                      <div>Autonomous System: {selectedFrame.asn}</div>
                      <div>Direction: {selectedFrame.direction === 'outbound' ? 'Outbound (Egress)' : 'Inbound (Ingress)'}</div>
                    </div>
                  )}
                </div>

                {/* Layer 3: Transport */}
                <div className={`rounded-md border ${tokens.border}`}>
                  <button
                    type="button"
                    onClick={() => toggleLayer('transport')}
                    className="flex w-full items-center gap-1.5 px-3 py-2 text-left font-mono text-[11px] font-medium hover:bg-slate-50 dark:hover:bg-white/[0.03]"
                  >
                    {expandedLayers.transport ? (
                      <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
                    )}
                    Transport Layer ({selectedFrame.protocol}), Src Port: {selectedFrame.srcPort},
                    Dst Port: {selectedFrame.dstPort}
                  </button>
                  {expandedLayers.transport && (
                    <div className="border-t border-slate-200/70 dark:border-white/[0.06] px-7 py-2 font-mono text-[11px] space-y-0.5 text-slate-600 dark:text-slate-400">
                      {selectedFrame.tcpFlags && <div>Flags: [{selectedFrame.tcpFlags}]</div>}
                      {selectedFrame.tlsSni && (
                        <div>TLS Server Name Indication (SNI): {selectedFrame.tlsSni}</div>
                      )}
                      <div>Summary: {selectedFrame.info}</div>
                    </div>
                  )}
                </div>
              </section>

              {/* Right: Follow Stream Context + Plain-Language Risk Assessment */}
              <section
                className={`lg:col-span-5 rounded-xl border ${tokens.surface} p-4 flex flex-col justify-between gap-4`}
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="text-xs font-semibold">Stream Context &amp; Quick Actions</h3>
                      <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                        {selectedFrame.appName} ↔ {selectedFrame.dstHost}:{selectedFrame.dstPort}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onInspectApp(selectedFrame.appId)}
                      className="text-xs font-medium text-sky-600 hover:underline dark:text-sky-400 whitespace-nowrap"
                    >
                      Inspect Process
                    </button>
                  </div>

                  {selectedThreatExplanation ? (
                    <div className="rounded-lg border border-red-500/25 bg-red-500/[0.06] p-3 text-xs space-y-2">
                      <div className="flex items-center gap-1.5 font-semibold text-red-600 dark:text-red-400">
                        <ShieldAlert className="h-4 w-4 shrink-0" />
                        {selectedThreatExplanation.recommendedLabel}
                      </div>
                      <p className="text-[11px] leading-relaxed text-slate-700 dark:text-slate-300">
                        {selectedThreatExplanation.summary}
                      </p>
                      <div className="grid grid-cols-1 gap-1.5 pt-1 text-[11px]">
                        <div>
                          <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                            If you block:{' '}
                          </span>
                          <span className="text-slate-600 dark:text-slate-300">
                            {selectedThreatExplanation.ifYouBlock}
                          </span>
                        </div>
                      </div>
                    </div>
                  ) : selectedAppImpact ? (
                    <div
                      className={`rounded-lg border p-3 text-xs space-y-2 ${
                        selectedAppImpact.safetyTier === 'do-not-block'
                          ? 'border-amber-500/35 bg-amber-500/[0.06] dark:border-amber-400/30 dark:bg-amber-500/[0.08]'
                          : 'border-slate-200 bg-slate-50/80 dark:border-slate-700/80 dark:bg-slate-800/40'
                      }`}
                    >
                      <div
                        className={`flex items-center gap-1.5 font-semibold ${
                          selectedAppImpact.safetyTier === 'do-not-block'
                            ? 'text-amber-800 dark:text-amber-300'
                            : 'text-slate-800 dark:text-slate-100'
                        }`}
                      >
                        <ShieldCheck className="h-4 w-4 shrink-0" />
                        {selectedAppImpact.safetyTier === 'do-not-block'
                          ? 'System-critical · Do not block'
                          : selectedAppImpact.safetyTier === 'caution'
                            ? 'Review before blocking'
                            : 'Low impact to block'}
                      </div>
                      <p className="text-[11px] leading-relaxed text-slate-700 dark:text-slate-300">
                        {selectedAppImpact.networkRole}
                      </p>
                      <div className="grid grid-cols-1 gap-1.5 pt-1 text-[11px]">
                        <div>
                          <span className="font-semibold text-slate-800 dark:text-slate-200">
                            If you block:{' '}
                          </span>
                          <span className="text-slate-600 dark:text-slate-300">
                            {selectedAppImpact.ifYouBlock}
                          </span>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className={`rounded-lg border ${tokens.border} ${tokens.surfaceSubtle} p-3 text-xs space-y-1.5`}>
                      <div className="flex items-center gap-1.5 font-medium text-emerald-600 dark:text-emerald-400">
                        <ShieldCheck className="h-4 w-4" />
                        Verified signed application traffic
                      </div>
                      <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
                        This stream belongs to a digitally signed process communicating with a recognized ASN ({selectedFrame.asn}).
                      </p>
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 border-t border-slate-200/70 pt-3 dark:border-white/[0.07]">
                  <button
                    type="button"
                    onClick={() => onToggleAppBlock(selectedFrame.appId)}
                    className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap ${
                      selectedLinkedApp?.firewallState === 'blocked'
                        ? 'bg-emerald-600 text-white hover:bg-emerald-500'
                        : 'bg-red-600 text-white hover:bg-red-500'
                    }`}
                  >
                    <ShieldBan className="h-3.5 w-3.5" />
                    {selectedLinkedApp?.firewallState === 'blocked'
                      ? 'Allow Process'
                      : 'Block Process'}
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      onAddIpRule(
                        selectedFrame.dstIp,
                        `Blocked IP from Packet Inspector (Frame #${selectedFrame.frameNo})`
                      )
                    }
                    className={`rounded-md border ${tokens.border} px-2.5 py-1.5 text-xs font-medium hover:bg-slate-100 dark:hover:bg-white/5`}
                  >
                    Block IP {selectedFrame.dstIp}
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      onAddDomainRule(
                        selectedFrame.dstHost,
                        `Blocked domain from Packet Inspector`
                      )
                    }
                    className={`rounded-md border ${tokens.border} px-2.5 py-1.5 text-xs font-medium hover:bg-slate-100 dark:hover:bg-white/5`}
                  >
                    Block Domain
                  </button>
                </div>
              </section>
            </div>
          )}
        </div>
      )}

      {/* MODE B: LIVE DNS QUERY LOG */}
      {mode === 'dns' && (
        <section className={`rounded-xl border ${tokens.surface} overflow-hidden`}>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className={`border-b ${tokens.border} text-slate-500 dark:text-slate-400`}>
                  <th className="py-2.5 pl-4 pr-3 font-medium">Time</th>
                  <th className="px-3 py-2.5 font-medium">Process</th>
                  <th className="px-3 py-2.5 font-medium">Type</th>
                  <th className="px-3 py-2.5 font-medium">Queried Domain</th>
                  <th className="px-3 py-2.5 font-medium">Resolved IP</th>
                  <th className="px-3 py-2.5 font-medium text-right">Latency</th>
                  <th className="px-3 py-2.5 font-medium">Reputation</th>
                  <th className="py-2.5 pl-3 pr-4 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className={`divide-y ${tokens.divider}`}>
                {filteredDns.map((q) => (
                  <React.Fragment key={q.id}>
                    <tr
                      className={`transition-colors ${tokens.rowHover} ${
                        q.riskLevel === 'suspicious'
                          ? 'bg-red-500/[0.05]'
                          : q.riskLevel === 'elevated'
                            ? 'bg-amber-500/[0.04]'
                            : ''
                      }`}
                    >
                      <td className="py-2.5 pl-4 pr-3 font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                        {formatTime(q.timestamp)}
                      </td>
                      <td className="px-3 py-2.5 font-medium whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => onInspectApp(q.appId)}
                          className="hover:text-sky-600 dark:hover:text-sky-400"
                        >
                          {q.appName}
                        </button>
                      </td>
                      <td className="px-3 py-2.5 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                        {q.queryType}
                      </td>
                      <td className="px-3 py-2.5 font-mono text-[11px] font-medium">
                        {q.domain}
                      </td>
                      <td className="px-3 py-2.5 font-mono text-[11px] tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {q.resolvedIp} <span className="text-slate-400">({q.countryCode})</span>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400">
                        {q.latencyMs} ms
                      </td>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        {q.status === 'BLOCKED' ? (
                          <span className="inline-flex items-center gap-1 text-slate-500">
                            <ShieldBan className="h-3.5 w-3.5" />
                            Sinkholed
                          </span>
                        ) : q.riskLevel === 'suspicious' ? (
                          <span className="inline-flex items-center gap-1 font-semibold text-red-600 dark:text-red-400">
                            <ShieldAlert className="h-3.5 w-3.5" />
                            Malicious
                          </span>
                        ) : q.riskLevel === 'elevated' ? (
                          <span className="inline-flex items-center gap-1 font-medium text-amber-600 dark:text-amber-400">
                            <AlertTriangle className="h-3.5 w-3.5" />
                            Unverified
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                            <Globe className="h-3.5 w-3.5" />
                            Clean
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 pl-3 pr-4 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() =>
                            onAddDomainRule(q.domain, `Blocked domain from DNS Query Log`)
                          }
                          className="rounded border border-red-500/40 px-2 py-1 text-[11px] font-medium text-red-600 hover:bg-red-500/10 dark:text-red-400"
                        >
                          Block Domain
                        </button>
                      </td>
                    </tr>
                    {q.riskNote && (
                      <tr className="bg-red-500/[0.03]">
                        <td
                          colSpan={8}
                          className="px-4 py-1.5 text-[11px] text-slate-600 dark:text-slate-300"
                        >
                          <span className="font-semibold text-red-600 dark:text-red-400">
                            Why flagged:{' '}
                          </span>
                          {q.riskNote}
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* MODE C: CONVERSATIONS & UPLOAD/DOWNLOAD EXFILTRATION BALANCE */}
      {mode === 'conversations' && (
        <section className={`rounded-xl border ${tokens.surface} overflow-hidden`}>
          <div className={`flex flex-wrap items-center justify-between gap-2 border-b ${tokens.border} px-4 py-3`}>
            <div>
              <h2 className="text-sm font-semibold">
                Active Conversations &amp; Upload / Download Balance
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Asymmetric upload-heavy streams (amber/red right shift) highlight potential data exfiltration or periodic C2 beacons
              </p>
            </div>
            <div className="flex items-center gap-3 text-[11px] text-slate-500 dark:text-slate-400">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-sky-500" />
                Inbound %
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-amber-500" />
                Outbound %
              </span>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className={`border-b ${tokens.border} text-slate-500 dark:text-slate-400`}>
                  <th className="py-2.5 pl-4 pr-3 font-medium">Process ↔ Remote Endpoint</th>
                  <th className="px-3 py-2.5 font-medium">Behavior Pattern</th>
                  <th className="px-3 py-2.5 font-medium w-56">In / Out Balance</th>
                  <th className="px-3 py-2.5 font-medium text-right">Live Speed</th>
                  <th className="px-3 py-2.5 font-medium text-right">Session Volume</th>
                  <th className="py-2.5 pl-3 pr-4 font-medium text-right">Action</th>
                </tr>
              </thead>
              <tbody className={`divide-y ${tokens.divider}`}>
                {conversations.map((c) => {
                  const downPct = c.blocked ? 0 : 100 - c.uploadPct;
                  return (
                    <tr
                      key={c.id}
                      className={`transition-colors ${tokens.rowHover} ${
                        c.flagged && !c.blocked ? 'bg-red-500/[0.04]' : ''
                      }`}
                    >
                      <td className="py-3 pl-4 pr-3">
                        <button
                          type="button"
                          onClick={() => onInspectApp(c.app.id)}
                          className="font-medium hover:text-sky-600 dark:hover:text-sky-400 text-left block"
                        >
                          {c.app.name}
                        </button>
                        <div className="mt-0.5 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                          {c.hostname} ({c.hostIp}:{c.port} · {c.protocol} · {c.countryCode})
                        </div>
                      </td>

                      <td className="px-3 py-3 whitespace-nowrap">
                        {c.blocked ? (
                          <span className="text-slate-400">Blocked</span>
                        ) : c.pattern === 'Heavy Egress' && c.flagged ? (
                          <span className="inline-flex items-center gap-1 font-semibold text-red-600 dark:text-red-400">
                            <ShieldAlert className="h-3.5 w-3.5" />
                            Heavy Egress ({c.uploadPct}% up)
                          </span>
                        ) : c.pattern === 'Periodic Beacon' ? (
                          <span className="inline-flex items-center gap-1 font-medium text-amber-600 dark:text-amber-400">
                            <AlertTriangle className="h-3.5 w-3.5" />
                            Periodic Beacon
                          </span>
                        ) : (
                          <span className="text-slate-600 dark:text-slate-300">{c.pattern}</span>
                        )}
                      </td>

                      <td className="px-3 py-3">
                        <div className="flex items-center gap-2 font-mono text-[10px] tabular-nums">
                          <span className="w-8 text-sky-600 dark:text-sky-400">{downPct}%</span>
                          <div className="flex h-2 flex-1 overflow-hidden rounded-full bg-slate-200 dark:bg-white/10">
                            <div
                              className="bg-sky-500"
                              style={{ width: `${downPct}%` }}
                            />
                            <div
                              className={c.flagged ? 'bg-red-500' : 'bg-amber-500'}
                              style={{ width: `${c.uploadPct}%` }}
                            />
                          </div>
                          <span
                            className={`w-8 text-right ${
                              c.flagged
                                ? 'font-semibold text-red-600 dark:text-red-400'
                                : 'text-amber-600 dark:text-amber-400'
                            }`}
                          >
                            {c.uploadPct}%
                          </span>
                        </div>
                      </td>

                      <td className="px-3 py-3 text-right font-mono text-[11px] tabular-nums whitespace-nowrap">
                        <div className="inline-flex items-center gap-0.5 text-sky-600 dark:text-sky-400">
                          <ArrowDownLeft className="h-3 w-3" />
                          {formatSpeed(c.inBps)}
                        </div>
                        <div className="flex items-center justify-end gap-0.5 text-amber-600 dark:text-amber-400">
                          <ArrowUpRight className="h-3 w-3" />
                          {formatSpeed(c.outBps)}
                        </div>
                      </td>

                      <td className="px-3 py-3 text-right font-mono text-[11px] tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
                        {formatBytes(c.totalBytes)}
                      </td>

                      <td className="py-3 pl-3 pr-4 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => onToggleAppBlock(c.app.id)}
                          className={`rounded border px-2.5 py-1 text-[11px] font-medium ${
                            c.app.firewallState === 'blocked'
                              ? 'border-emerald-600/40 text-emerald-600 dark:text-emerald-400'
                              : 'border-red-500/40 text-red-600 hover:bg-red-500/10 dark:text-red-400'
                          }`}
                        >
                          {c.app.firewallState === 'blocked' ? 'Allow' : 'Block App'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
};
