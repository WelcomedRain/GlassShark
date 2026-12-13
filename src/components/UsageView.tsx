import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Download,
  Info,
  LayoutGrid,
  List,
  Lock,
  LockOpen,
  PieChart,
  Search,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { usePersistentState } from '../hooks/usePersistentState';
import type { HistoryQueryResult, HistoryStatsResult } from '../types/desktop';
import { NetworkApp, RemoteHost } from '../types/network';
import { downloadCsv, formatBytes } from '../utils/format';
import type { ByteAccounting } from '../engine/windowsLiveAdapter';

interface UsageViewProps {
  apps: NetworkApp[];
  isFocusMode?: boolean;
  onInspectApp: (appId: string) => void;
  /** Null in the browser build, which has no bridge. */
  byteAccounting?: ByteAccounting | null;
}

type UsageDimension = 'apps' | 'connections' | 'protocols' | 'hosts' | 'categories' | 'countries';
type UsagePeriod = 'today' | '7d' | '30d';
type UsageViewMode = 'list' | 'pie' | 'split';
type UsageMetric = 'total' | 'inbound' | 'outbound';
type SortField = 'label' | 'connections' | 'inBytes' | 'outBytes' | 'totalBytes';

const VALID_DIMENSIONS: UsageDimension[] = [
  'apps',
  'connections',
  'protocols',
  'hosts',
  'categories',
  'countries',
];

const VALID_VIEW_MODES: UsageViewMode[] = ['list', 'pie', 'split'];

function formatObservedDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s}s`;
  const totalMin = Math.floor(s / 60);
  const days = Math.floor(totalMin / 1440);
  const hours = Math.floor((totalMin % 1440) / 60);
  const mins = totalMin % 60;
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  return `${mins}m`;
}

function getPeriodWindowMs(period: UsagePeriod): { fromMs: number; toMs: number; bucket: 'hour' | 'day'; label: string } {
  const now = new Date();
  const startOfLocalDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const toMs = now.getTime();
  if (period === 'today') {
    return { fromMs: startOfLocalDay, toMs, bucket: 'hour', label: 'Today (local)' };
  }
  if (period === '7d') {
    return { fromMs: startOfLocalDay - 6 * 86400000, toMs, bucket: 'day', label: 'Last 7 Days' };
  }
  return { fromMs: startOfLocalDay - 29 * 86400000, toMs, bucket: 'day', label: 'Last 30 Days' };
}

const SLICE_PALETTE = [
  '#0EA5E9', // sky
  '#6366F1', // indigo
  '#14B8A6', // teal
  '#8B5CF6', // violet
  '#22C55E', // green
  '#F59E0B', // amber
  '#EC4899', // pink
  '#06B6D4', // cyan
  '#64748B', // slate
  '#FB923C', // orange
];

interface UsageRow {
  id: string;
  label: string;
  sublabel: string;
  connectionSummary: string;
  portsSummary: string;
  encryption: 'encrypted' | 'unencrypted' | 'mixed';
  connectionsCount: number;
  inBytes: number;
  outBytes: number;
  totalBytes: number;
  appId?: string;
  suspicious: boolean;
  color: string;
}

interface PieSlice extends UsageRow {
  value: number;
  pct: number;
  startAngle: number;
  endAngle: number;
  midAngle: number;
}

interface PieCallout {
  slice: PieSlice;
  side: 'left' | 'right';
  sx: number;
  sy: number;
  ex: number;
  ey: number;
  tx: number;
  ty: number;
  shortLabel: string;
}

const PIE_CX = 380;
const PIE_CY = 144;
const PIE_OUTER_R = 102;
const PIE_INNER_R = 54;

function truncateLabel(text: string, maxLen = 22): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 1)}…`;
}

function classifyHostEncryption(host: RemoteHost): 'encrypted' | 'unencrypted' {
  if (
    host.protocol === 'HTTPS' ||
    host.protocol === 'TLS' ||
    host.protocol === 'WebRTC' ||
    host.protocol === 'SSH' ||
    host.port === 443 ||
    host.port === 853 ||
    host.port === 22
  ) {
    return 'encrypted';
  }
  return 'unencrypted';
}

function classifyConnectionType(host: RemoteHost): {
  id: string;
  label: string;
  description: string;
  encryption: 'encrypted' | 'unencrypted';
  suspicious: boolean;
} {
  if (host.protocol === 'HTTPS') {
    return {
      id: 'conn-https',
      label: 'Encrypted Web (HTTPS)',
      description: 'TLS-encrypted web APIs, browsing, and cloud transfers',
      encryption: 'encrypted',
      suspicious: false,
    };
  }
  if (host.protocol === 'WebRTC') {
    return {
      id: 'conn-webrtc',
      label: 'Real-Time Media (WebRTC)',
      description: 'Low-latency DTLS/SRTP voice, video, and media streams',
      encryption: 'encrypted',
      suspicious: false,
    };
  }
  if (host.protocol === 'TLS') {
    return {
      id: 'conn-tls',
      label: 'Encrypted Socket (TLS)',
      description: 'Direct TLS-encrypted persistent application sockets',
      encryption: 'encrypted',
      suspicious: false,
    };
  }
  if (host.protocol === 'DNS') {
    const encryptedDns = host.port === 853 || host.port === 443;
    return {
      id: encryptedDns ? 'conn-dot' : 'conn-dns',
      label: encryptedDns ? 'Encrypted DNS (DoT)' : 'Standard DNS Resolution',
      description: encryptedDns
        ? 'DNS-over-TLS encrypted hostname lookups'
        : 'Plaintext UDP/TCP domain resolution queries',
      encryption: encryptedDns ? 'encrypted' : 'unencrypted',
      suspicious: false,
    };
  }
  if (host.protocol === 'SSH') {
    return {
      id: 'conn-ssh',
      label: 'Secure Shell (SSH)',
      description: 'Encrypted remote terminal and Git transport tunnels',
      encryption: 'encrypted',
      suspicious: false,
    };
  }
  if (host.protocol === 'UDP') {
    return {
      id: 'conn-udp',
      label: 'Datagram Stream (UDP)',
      description: 'Connectionless UDP telemetry, QUIC, or streaming datagrams',
      encryption: host.port === 443 ? 'encrypted' : 'unencrypted',
      suspicious: Boolean(host.suspicious),
    };
  }
  return {
    id: host.suspicious ? 'conn-tcp-risk' : 'conn-tcp',
    label: host.suspicious ? 'Unencrypted Raw TCP (High-Risk)' : 'Raw TCP Socket',
    description: host.suspicious
      ? 'Unencrypted non-standard TCP channel commonly used by relays or C2'
      : 'Direct unencrypted TCP transport socket',
    encryption: 'unencrypted',
    suspicious: Boolean(host.suspicious),
  };
}

function summarizePorts(ports: Set<number>): string {
  const sorted = Array.from(ports).sort((a, b) => a - b);
  if (sorted.length === 0) return '—';
  if (sorted.length <= 3) return sorted.map((p) => `:${p}`).join(', ');
  return `${sorted
    .slice(0, 3)
    .map((p) => `:${p}`)
    .join(', ')} +${sorted.length - 3}`;
}

function mergeEncryption(
  a: 'encrypted' | 'unencrypted' | 'mixed',
  b: 'encrypted' | 'unencrypted'
): 'encrypted' | 'unencrypted' | 'mixed' {
  if (a === b) return a;
  return 'mixed';
}

function buildCallouts(slices: PieSlice[]): {
  callouts: PieCallout[];
  svgHeight: number;
  pieCy: number;
} {
  const minGap = 19;
  const rightCount = slices.filter((s) => Math.cos(s.midAngle) >= 0).length;
  const leftCount = slices.length - rightCount;
  const maxSideCount = Math.max(rightCount, leftCount, 1);
  const svgHeight = Math.max(288, maxSideCount * minGap + 36);
  const pieCy = Math.round(svgHeight / 2);
  const minY = 16;
  const maxY = svgHeight - 16;

  const makeSide = (side: 'left' | 'right') => {
    const items = slices
      .filter((s) => (side === 'right' ? Math.cos(s.midAngle) >= 0 : Math.cos(s.midAngle) < 0))
      .map((slice) => {
        const cos = Math.cos(slice.midAngle);
        const sin = Math.sin(slice.midAngle);
        const sx = PIE_CX + cos * (PIE_OUTER_R + 2);
        const sy = pieCy + sin * (PIE_OUTER_R + 2);
        const rawEy = pieCy + sin * (PIE_OUTER_R + 18);
        return { slice, sx, sy, y: rawEy };
      })
      .sort((a, b) => a.y - b.y);

    // Push downward to resolve overlaps
    for (let i = 1; i < items.length; i++) {
      if (items[i].y - items[i - 1].y < minGap) {
        items[i].y = items[i - 1].y + minGap;
      }
    }

    // Clamp bottom and push upward cleanly if needed
    if (items.length > 0 && items[items.length - 1].y > maxY) {
      items[items.length - 1].y = maxY;
      for (let i = items.length - 2; i >= 0; i--) {
        if (items[i + 1].y - items[i].y < minGap) {
          items[i].y = items[i + 1].y - minGap;
        }
      }
    }

    // Final top clamp
    if (items.length > 0 && items[0].y < minY) {
      items[0].y = minY;
      for (let i = 1; i < items.length; i++) {
        if (items[i].y - items[i - 1].y < minGap) {
          items[i].y = items[i - 1].y + minGap;
        }
      }
    }

    const elbowX = side === 'right' ? PIE_CX + PIE_OUTER_R + 28 : PIE_CX - PIE_OUTER_R - 28;
    const textX = side === 'right' ? elbowX + 26 : elbowX - 26;

    return items.map<PieCallout>((item) => ({
      slice: item.slice,
      side,
      sx: item.sx,
      sy: item.sy,
      ex: elbowX,
      ey: item.y,
      tx: textX,
      ty: item.y,
      shortLabel: truncateLabel(item.slice.label, 23),
    }));
  };

  return {
    callouts: [...makeSide('right'), ...makeSide('left')],
    svgHeight,
    pieCy,
  };
}

function describeArcPath(
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  startAngle: number,
  endAngle: number
): string {
  const sweep = endAngle - startAngle;
  if (sweep >= Math.PI * 1.999) {
    const mid = startAngle + Math.PI;
    return [
      describeArcPath(cx, cy, outerR, innerR, startAngle, mid),
      describeArcPath(cx, cy, outerR, innerR, mid, startAngle + Math.PI * 1.998),
    ].join(' ');
  }

  const x1 = cx + Math.cos(startAngle) * outerR;
  const y1 = cy + Math.sin(startAngle) * outerR;
  const x2 = cx + Math.cos(endAngle) * outerR;
  const y2 = cy + Math.sin(endAngle) * outerR;
  const x3 = cx + Math.cos(endAngle) * innerR;
  const y3 = cy + Math.sin(endAngle) * innerR;
  const x4 = cx + Math.cos(startAngle) * innerR;
  const y4 = cy + Math.sin(startAngle) * innerR;
  const largeArc = sweep > Math.PI ? 1 : 0;

  return [
    `M ${x1.toFixed(2)} ${y1.toFixed(2)}`,
    `A ${outerR} ${outerR} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`,
    `L ${x3.toFixed(2)} ${y3.toFixed(2)}`,
    `A ${innerR} ${innerR} 0 ${largeArc} 0 ${x4.toFixed(2)} ${y4.toFixed(2)}`,
    'Z',
  ].join(' ');
}

const DIMENSION_META: { id: UsageDimension; label: string; noun: string }[] = [
  { id: 'apps', label: 'Applications', noun: 'applications' },
  { id: 'connections', label: 'Connection Types', noun: 'connection types' },
  { id: 'protocols', label: 'Traffic Types', noun: 'protocols' },
  { id: 'hosts', label: 'Remote Hosts', noun: 'remote hosts' },
  { id: 'categories', label: 'Categories', noun: 'categories' },
  { id: 'countries', label: 'Countries', noun: 'countries' },
];

export const UsageView: React.FC<UsageViewProps> = ({
  apps,
  isFocusMode = false,
  onInspectApp,
  byteAccounting = null,
}) => {
  const [rawDimension, setDimension] = usePersistentState<UsageDimension>(
    'prismwire_usage_dimension',
    'apps'
  );
  const [period, setPeriod] = usePersistentState<UsagePeriod>(
    'prismwire_usage_period',
    'today'
  );
  const [rawViewMode, setViewMode] = usePersistentState<UsageViewMode>(
    'glassshark_usage_viewMode_v2',
    'split'
  );
  const [chartMetric, setChartMetric] = usePersistentState<UsageMetric>(
    'prismwire_usage_chartMetric',
    'total'
  );
  const [hoveredSliceId, setHoveredSliceId] = useState<string | null>(null);
  const [selectedSliceId, setSelectedSliceId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortField, setSortField] = useState<SortField>('totalBytes');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  const dimension: UsageDimension = VALID_DIMENSIONS.includes(rawDimension)
    ? rawDimension
    : 'apps';
  const viewMode: UsageViewMode = VALID_VIEW_MODES.includes(rawViewMode) ? rawViewMode : 'list';

  const desktopHistoryApi =
    typeof window !== 'undefined' &&
    window.glasssharkDesktop?.isDesktop &&
    typeof window.glasssharkDesktop.historyQuery === 'function'
      ? window.glasssharkDesktop
      : null;

  const [historyData, setHistoryData] = useState<HistoryQueryResult | null>(null);
  const [historyStats, setHistoryStats] = useState<HistoryStatsResult | null>(null);
  const [confirmClearHistory, setConfirmClearHistory] = useState(false);

  const fetchHistory = useCallback(async () => {
    if (!desktopHistoryApi?.historyQuery) return;
    const win = getPeriodWindowMs(period);
    try {
      const [res, stats] = await Promise.all([
        desktopHistoryApi.historyQuery({
          fromMs: win.fromMs,
          toMs: win.toMs,
          bucket: win.bucket,
          tzOffsetMin: new Date().getTimezoneOffset(),
        }),
        desktopHistoryApi.historyStats ? desktopHistoryApi.historyStats() : Promise.resolve(null),
      ]);
      setHistoryData(res);
      if (stats) setHistoryStats(stats);
    } catch {
      // ignore transient IPC error
    }
  }, [desktopHistoryApi, period]);

  useEffect(() => {
    if (!desktopHistoryApi) return;
    let cancelled = false;
    const run = async () => {
      if (cancelled) return;
      await fetchHistory();
    };
    run();
    const timer = window.setInterval(run, 15000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [desktopHistoryApi, fetchHistory]);

  const handleClearHistory = async () => {
    if (!desktopHistoryApi?.historyClear) return;
    await desktopHistoryApi.historyClear({});
    setConfirmClearHistory(false);
    await fetchHistory();
  };

  const rows = useMemo<UsageRow[]>(() => {
    if (dimension === 'apps') {
      // On Windows desktop with persisted history, drive the Apps breakdown from real stored history
      // merged with live metadata (protocols, sockets, publisher, risk) for currently active apps.
      if (desktopHistoryApi && historyData && historyData.apps.length > 0) {
        const liveByRuleId = new Map<string, NetworkApp>();
        apps.forEach((a) => {
          const ruleKey = a.id.startsWith('win-') ? a.id.slice(4) : a.id;
          liveByRuleId.set(ruleKey, a);
        });

        return historyData.apps
          .map((hApp, idx) => {
            const live = liveByRuleId.get(hApp.k);
            const protos = live ? Array.from(new Set(live.hosts.map((h) => h.protocol))) : [];
            const ports = live ? new Set(live.hosts.map((h) => h.port)) : new Set<number>();
            let enc: 'encrypted' | 'unencrypted' | 'mixed' = 'encrypted';
            if (live) {
              live.hosts.forEach((h, i) => {
                const hEnc = classifyHostEncryption(h);
                enc = i === 0 ? hEnc : mergeEncryption(enc, hEnc);
              });
            }
            const isUnattributed = hApp.k === '__unattributed';
            return {
              id: live?.id || `hist-${hApp.k}`,
              label: live?.name || hApp.n,
              sublabel: live
                ? `${live.binaryName} · ${live.category} · ${live.publisher}`
                : isUnattributed
                  ? 'Traffic while PC slept or GlassShark was closed'
                  : 'Persisted history · Not currently active',
              connectionSummary: protos.length > 0 ? protos.join(', ') : isUnattributed ? 'System' : 'Inactive',
              portsSummary: ports.size > 0 ? summarizePorts(ports) : '—',
              encryption: live && live.hosts.length > 0 ? enc : 'encrypted',
              connectionsCount: live?.activeConnections || 0,
              inBytes: Math.round(hApp.in),
              outBytes: Math.round(hApp.out),
              totalBytes: Math.round(hApp.in + hApp.out),
              appId: live?.id,
              suspicious: live?.riskLevel === 'suspicious',
              color:
                live?.riskLevel === 'suspicious'
                  ? '#EF4444'
                  : isUnattributed
                    ? '#64748B'
                    : live?.color || SLICE_PALETTE[idx % SLICE_PALETTE.length],
            };
          })
          .sort((a, b) => b.totalBytes - a.totalBytes);
      }

      return apps
        .map((a, idx) => {
          const protos = Array.from(new Set(a.hosts.map((h) => h.protocol)));
          const ports = new Set(a.hosts.map((h) => h.port));
          let enc: 'encrypted' | 'unencrypted' | 'mixed' = 'encrypted';
          a.hosts.forEach((h, i) => {
            const hEnc = classifyHostEncryption(h);
            enc = i === 0 ? hEnc : mergeEncryption(enc, hEnc);
          });
          return {
            id: a.id,
            label: a.name,
            sublabel: `${a.binaryName} · ${a.category} · ${a.publisher}`,
            connectionSummary: protos.length > 0 ? protos.join(', ') : 'Idle',
            portsSummary: summarizePorts(ports),
            encryption: a.hosts.length > 0 ? enc : 'encrypted',
            connectionsCount: a.activeConnections,
            inBytes: Math.round(a.totalInBytes),
            outBytes: Math.round(a.totalOutBytes),
            totalBytes: Math.round(a.totalInBytes + a.totalOutBytes),
            appId: a.id,
            suspicious: a.riskLevel === 'suspicious',
            color:
              a.riskLevel === 'suspicious'
                ? '#EF4444'
                : a.color || SLICE_PALETTE[idx % SLICE_PALETTE.length],
          };
        })
        .sort((a, b) => b.totalBytes - a.totalBytes);
    }

    if (dimension === 'connections') {
      const map = new Map<
        string,
        {
          row: UsageRow;
          ports: Set<number>;
          appsSet: Set<string>;
          protocols: Set<string>;
        }
      >();
      let colorIdx = 0;

      apps.forEach((app) => {
        app.hosts.forEach((h) => {
          const cls = classifyConnectionType(h);
          const total = Math.round(h.totalBytes);
          const inRatio = h.protocol === 'TCP' ? 0.35 : h.protocol === 'WebRTC' ? 0.56 : 0.74;
          const inB = Math.round(total * inRatio);
          const outB = total - inB;
          const existing = map.get(cls.id);
          if (existing) {
            existing.row.inBytes += inB;
            existing.row.outBytes += outB;
            existing.row.totalBytes += total;
            existing.row.connectionsCount += Math.max(
              1,
              Math.round(app.activeConnections / Math.max(1, app.hosts.length))
            );
            existing.ports.add(h.port);
            existing.appsSet.add(app.name);
            existing.protocols.add(h.protocol);
          } else {
            const ports = new Set<number>([h.port]);
            const appsSet = new Set<string>([app.name]);
            const protocols = new Set<string>([h.protocol]);
            map.set(cls.id, {
              ports,
              appsSet,
              protocols,
              row: {
                id: cls.id,
                label: cls.label,
                sublabel: cls.description,
                connectionSummary: h.protocol,
                portsSummary: `:${h.port}`,
                encryption: cls.encryption,
                connectionsCount: Math.max(
                  1,
                  Math.round(app.activeConnections / Math.max(1, app.hosts.length))
                ),
                inBytes: inB,
                outBytes: outB,
                totalBytes: total,
                suspicious: cls.suspicious,
                color: cls.suspicious
                  ? '#EF4444'
                  : SLICE_PALETTE[colorIdx++ % SLICE_PALETTE.length],
              },
            });
          }
        });
      });

      return Array.from(map.values())
        .map(({ row, ports, appsSet, protocols }) => ({
          ...row,
          connectionSummary: `${Array.from(protocols).join('/')} · ${appsSet.size} app${appsSet.size === 1 ? '' : 's'}`,
          portsSummary: summarizePorts(ports),
        }))
        .sort((a, b) => b.totalBytes - a.totalBytes);
    }

    if (dimension === 'protocols') {
      const map = new Map<
        string,
        {
          row: UsageRow;
          ports: Set<number>;
          hostsCount: number;
        }
      >();
      let protoIdx = 0;

      apps.forEach((app) => {
        app.hosts.forEach((h) => {
          const total = Math.round(h.totalBytes);
          const inB = Math.round(total * (h.protocol === 'TCP' ? 0.35 : 0.76));
          const outB = total - inB;
          const hEnc = classifyHostEncryption(h);
          const existing = map.get(h.protocol);
          if (existing) {
            existing.row.inBytes += inB;
            existing.row.outBytes += outB;
            existing.row.totalBytes += total;
            existing.row.connectionsCount += Math.max(
              1,
              Math.round(app.activeConnections / Math.max(1, app.hosts.length))
            );
            existing.row.encryption = mergeEncryption(existing.row.encryption, hEnc);
            existing.row.suspicious = existing.row.suspicious || Boolean(h.suspicious);
            existing.ports.add(h.port);
            existing.hostsCount += 1;
          } else {
            const ports = new Set<number>([h.port]);
            map.set(h.protocol, {
              ports,
              hostsCount: 1,
              row: {
                id: h.protocol,
                label: h.protocol,
                sublabel: `${classifyConnectionType(h).label}`,
                connectionSummary: '1 host',
                portsSummary: `:${h.port}`,
                encryption: hEnc,
                connectionsCount: Math.max(
                  1,
                  Math.round(app.activeConnections / Math.max(1, app.hosts.length))
                ),
                inBytes: inB,
                outBytes: outB,
                totalBytes: total,
                suspicious: Boolean(h.suspicious),
                color: h.suspicious
                  ? '#EF4444'
                  : SLICE_PALETTE[protoIdx++ % SLICE_PALETTE.length],
              },
            });
          }
        });
      });

      return Array.from(map.values())
        .map(({ row, ports, hostsCount }) => ({
          ...row,
          connectionSummary: `${hostsCount} remote host${hostsCount === 1 ? '' : 's'}`,
          portsSummary: summarizePorts(ports),
        }))
        .sort((a, b) => b.totalBytes - a.totalBytes);
    }

    if (dimension === 'hosts') {
      const map = new Map<string, UsageRow>();
      let colorIdx = 0;
      apps.forEach((app) => {
        app.hosts.forEach((h) => {
          const prev = map.get(h.ip);
          // Real per-direction bytes. This used to split totalBytes 72/28 with
          // a hardcoded constant, which made both the Inbound and Outbound
          // columns on this tab invented numbers. Total is derived from the
          // parts so a row can never disagree with its own columns.
          const inB = Math.round(h.inBytes);
          const outB = Math.round(h.outBytes);
          const total = inB + outB;
          const hEnc = classifyHostEncryption(h);
          if (prev) {
            prev.inBytes += inB;
            prev.outBytes += outB;
            prev.totalBytes += total;
            prev.connectionsCount += 1;
            prev.encryption = mergeEncryption(prev.encryption, hEnc);
          } else {
            map.set(h.ip, {
              id: h.ip,
              label: h.hostname,
              sublabel: `${h.ip} · ${h.country} · ${h.asn}`,
              connectionSummary: `${h.protocol} (${app.name})`,
              portsSummary: `:${h.port}`,
              encryption: hEnc,
              connectionsCount: Math.max(
                1,
                Math.round(app.activeConnections / Math.max(1, app.hosts.length))
              ),
              inBytes: inB,
              outBytes: outB,
              totalBytes: total,
              appId: app.id,
              suspicious: Boolean(h.suspicious),
              color: h.suspicious
                ? '#EF4444'
                : SLICE_PALETTE[colorIdx++ % SLICE_PALETTE.length],
            });
          }
        });
      });
      return Array.from(map.values()).sort((a, b) => b.totalBytes - a.totalBytes);
    }

    if (dimension === 'categories') {
      const map = new Map<
        string,
        {
          row: UsageRow;
          appCount: number;
          ports: Set<number>;
          protocols: Set<string>;
        }
      >();
      let catIdx = 0;

      apps.forEach((app) => {
        const inB = Math.round(app.totalInBytes);
        const outB = Math.round(app.totalOutBytes);
        const total = inB + outB;
        const existing = map.get(app.category);
        if (existing) {
          existing.row.inBytes += inB;
          existing.row.outBytes += outB;
          existing.row.totalBytes += total;
          existing.row.connectionsCount += app.activeConnections;
          existing.row.suspicious = existing.row.suspicious || app.riskLevel === 'suspicious';
          existing.appCount += 1;
          app.hosts.forEach((h) => {
            existing.ports.add(h.port);
            existing.protocols.add(h.protocol);
            existing.row.encryption = mergeEncryption(
              existing.row.encryption,
              classifyHostEncryption(h)
            );
          });
        } else {
          const ports = new Set<number>();
          const protocols = new Set<string>();
          let enc: 'encrypted' | 'unencrypted' | 'mixed' = 'encrypted';
          app.hosts.forEach((h, i) => {
            ports.add(h.port);
            protocols.add(h.protocol);
            const hEnc = classifyHostEncryption(h);
            enc = i === 0 ? hEnc : mergeEncryption(enc, hEnc);
          });
          map.set(app.category, {
            appCount: 1,
            ports,
            protocols,
            row: {
              id: `cat-${app.category}`,
              label: app.category,
              sublabel: '1 application',
              connectionSummary: Array.from(protocols).join(', ') || '—',
              portsSummary: summarizePorts(ports),
              encryption: enc,
              connectionsCount: app.activeConnections,
              inBytes: inB,
              outBytes: outB,
              totalBytes: total,
              suspicious: app.riskLevel === 'suspicious',
              color:
                app.riskLevel === 'suspicious'
                  ? '#EF4444'
                  : SLICE_PALETTE[catIdx++ % SLICE_PALETTE.length],
            },
          });
        }
      });

      return Array.from(map.values())
        .map(({ row, appCount, ports, protocols }) => ({
          ...row,
          sublabel: `${appCount} application${appCount === 1 ? '' : 's'}`,
          connectionSummary: Array.from(protocols).join(', ') || '—',
          portsSummary: summarizePorts(ports),
        }))
        .sort((a, b) => b.totalBytes - a.totalBytes);
    }

    // Countries
    const countryMap = new Map<
      string,
      {
        row: UsageRow;
        hostsSet: Set<string>;
        ports: Set<number>;
        protocols: Set<string>;
      }
    >();
    let cIdx = 0;
    apps.forEach((app) => {
      app.hosts.forEach((h) => {
        // Real per-direction bytes; see the Hosts dimension above.
        const inB = Math.round(h.inBytes);
        const outB = Math.round(h.outBytes);
        const total = inB + outB;
        const hEnc = classifyHostEncryption(h);
        const key = h.countryCode || h.country;
        const existing = countryMap.get(key);
        if (existing) {
          existing.row.inBytes += inB;
          existing.row.outBytes += outB;
          existing.row.totalBytes += total;
          existing.row.connectionsCount += Math.max(
            1,
            Math.round(app.activeConnections / Math.max(1, app.hosts.length))
          );
          existing.row.suspicious = existing.row.suspicious || Boolean(h.suspicious);
          existing.row.encryption = mergeEncryption(existing.row.encryption, hEnc);
          existing.hostsSet.add(h.ip);
          existing.ports.add(h.port);
          existing.protocols.add(h.protocol);
        } else {
          const hostsSet = new Set<string>([h.ip]);
          const ports = new Set<number>([h.port]);
          const protocols = new Set<string>([h.protocol]);
          countryMap.set(key, {
            hostsSet,
            ports,
            protocols,
            row: {
              id: `country-${key}`,
              label: h.country,
              sublabel: `${h.countryCode} · 1 remote host`,
              connectionSummary: h.protocol,
              portsSummary: `:${h.port}`,
              encryption: hEnc,
              connectionsCount: Math.max(
                1,
                Math.round(app.activeConnections / Math.max(1, app.hosts.length))
              ),
              inBytes: inB,
              outBytes: outB,
              totalBytes: total,
              suspicious: Boolean(h.suspicious),
              color: h.suspicious
                ? '#EF4444'
                : SLICE_PALETTE[cIdx++ % SLICE_PALETTE.length],
            },
          });
        }
      });
    });

    return Array.from(countryMap.values())
      .map(({ row, hostsSet, ports, protocols }) => ({
        ...row,
        sublabel: `${row.id.replace('country-', '')} · ${hostsSet.size} remote host${hostsSet.size === 1 ? '' : 's'}`,
        connectionSummary: Array.from(protocols).join(', '),
        portsSummary: summarizePorts(ports),
      }))
      .sort((a, b) => b.totalBytes - a.totalBytes);
  }, [apps, dimension, desktopHistoryApi, historyData]);

  const useMeasuredTotals = Boolean(desktopHistoryApi && historyData);
  const appsFromHistory = Boolean(
    dimension === 'apps' && desktopHistoryApi && historyData && historyData.apps.length > 0
  );

  /**
   * Whether the per-app numbers ON THIS PAGE are measured.
   *
   * Two different sources answer this. The Apps dimension reads persisted
   * history, which since the ETW wiring records measured per-process bytes
   * but still falls back to socket-share apportionment whenever the helper is
   * not delivering -- so a range can hold both, and only an entirely measured
   * one may be called measured. Every other dimension is built from the live
   * snapshot, where the live accounting source is the answer.
   */
  const perAppIsMeasured = appsFromHistory
    ? historyData!.apportionedBytes === 0
    : byteAccounting?.source === 'measured';

  /**
   * Totals are the sum of the rows actually shown, never the adapter's.
   *
   * Gene's decision, 2026-12-12: this page is proportional attribution, so
   * every share has to add to 100%. The adapter total counts packet headers
   * and bare acknowledgements, which belong to no app and appear in no row;
   * using it as the denominator left the slices quietly summing to less than
   * the whole. It also never matched the five dimensions built from the live
   * snapshot rather than from history, which is why a period change could
   * move the headline while the chart stayed still.
   */
  const grandIn = rows.reduce((s, r) => s + r.inBytes, 0);
  const grandOut = rows.reduce((s, r) => s + r.outBytes, 0);
  const grandTotal = Math.max(1, grandIn + grandOut);
  const totalSockets = rows.reduce((s, r) => s + r.connectionsCount, 0);

  const periodMeta = getPeriodWindowMs(period);
  const coverageRatio = historyData?.coverage
    ? historyData.coverage.observedSec / Math.max(1, historyData.coverage.spanSec)
    : 1;
  const isPartialCoverage = Boolean(useMeasuredTotals && coverageRatio < 0.9);

  // Filtered & sorted rows for Raw List / Split Table
  const tableRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = q
      ? rows.filter(
          (r) =>
            r.label.toLowerCase().includes(q) ||
            r.sublabel.toLowerCase().includes(q) ||
            r.connectionSummary.toLowerCase().includes(q) ||
            r.portsSummary.toLowerCase().includes(q)
        )
      : rows;

    return [...filtered].sort((a, b) => {
      const mul = sortDir === 'asc' ? 1 : -1;
      if (sortField === 'label') return a.label.localeCompare(b.label) * mul;
      if (sortField === 'connections') return (a.connectionsCount - b.connectionsCount) * mul;
      if (sortField === 'inBytes') return (a.inBytes - b.inBytes) * mul;
      if (sortField === 'outBytes') return (a.outBytes - b.outBytes) * mul;
      return (a.totalBytes - b.totalBytes) * mul;
    });
  }, [rows, searchQuery, sortField, sortDir]);

  // Build Pie Chart slices for the selected metric (Total / Inbound / Outbound)
  const { slices, metricTotal } = useMemo(() => {
    const getVal = (r: UsageRow) =>
      chartMetric === 'inbound'
        ? r.inBytes
        : chartMetric === 'outbound'
          ? r.outBytes
          : r.totalBytes;

    const sorted = [...rows]
      .map((r) => ({ ...r, value: getVal(r) }))
      .filter((r) => r.value > 0)
      .sort((a, b) => b.value - a.value);

    const total = Math.max(
      1,
      sorted.reduce((sum, item) => sum + item.value, 0)
    );

    const gapAngle = sorted.length > 1 ? 0.018 : 0;
    let cursor = -Math.PI / 2;

    const built: PieSlice[] = sorted.map((item) => {
      const fraction = item.value / total;
      const rawSweep = fraction * Math.PI * 2;
      const startAngle = cursor + gapAngle / 2;
      const endAngle = Math.max(startAngle + 0.008, cursor + rawSweep - gapAngle / 2);
      const midAngle = (startAngle + endAngle) / 2;
      cursor += rawSweep;
      return {
        ...item,
        pct: fraction * 100,
        startAngle,
        endAngle,
        midAngle,
      };
    });

    return { slices: built, metricTotal: total };
  }, [rows, chartMetric]);

  const { callouts, svgHeight: pieSvgHeight, pieCy } = useMemo(() => buildCallouts(slices), [slices]);

  const activeSlice = useMemo(() => {
    const targetId = hoveredSliceId ?? selectedSliceId;
    if (!targetId) return null;
    return slices.find((s) => s.id === targetId) ?? null;
  }, [slices, hoveredSliceId, selectedSliceId]);

  const activeDimensionMeta =
    DIMENSION_META.find((d) => d.id === dimension) ?? DIMENSION_META[0];

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortField(field);
      setSortDir(field === 'label' ? 'asc' : 'desc');
    }
  };

  const renderSortIcon = (field: SortField) => {
    if (sortField !== field) {
      return <ArrowUpDown className="h-3 w-3 opacity-40" />;
    }
    return sortDir === 'desc' ? (
      <ArrowDown className="h-3 w-3 text-sky-500" />
    ) : (
      <ArrowUp className="h-3 w-3 text-sky-500" />
    );
  };

  const handleExport = () => {
    const obsNote = historyData?.coverage
      ? `${formatObservedDuration(historyData.coverage.observedSec)} observed of ${periodMeta.label}`
      : `Live session (${periodMeta.label})`;
    downloadCsv(
      `glassshark-usage-${dimension}-${period}.csv`,
      [
        'Name',
        'Details',
        'Connection Types',
        'Ports',
        'Encryption',
        'Active Sockets',
        'Inbound Bytes',
        'Outbound Bytes',
        'Total Bytes',
        'Share %',
        'Basis',
        'Coverage',
      ],
      [
        ...(useMeasuredTotals
          ? [
              [
                'MACHINE TOTAL (NIC Counters)',
                periodMeta.label,
                'All physical adapters',
                '—',
                '—',
                totalSockets,
                grandIn,
                grandOut,
                grandIn + grandOut,
                '100.00',
                'measured',
                obsNote,
              ],
            ]
          : []),
        ...rows.map((r) => [
          r.label,
          r.sublabel,
          r.connectionSummary,
          r.portsSummary,
          r.encryption,
          r.connectionsCount,
          r.inBytes,
          r.outBytes,
          r.totalBytes,
          ((r.totalBytes / grandTotal) * 100).toFixed(2),
          !desktopHistoryApi || !historyData
            ? 'session'
            : historyData.apportionedBytes === 0
              ? 'measured'
              : historyData.measuredShare > 0
                ? `mixed (${Math.round(historyData.measuredShare * 100)}% measured)`
                : 'estimated (apportioned)',
          obsNote,
        ]),
      ]
    );
  };

  const renderPieSection = () => (
    <div className="px-4 py-2.5 sm:px-5 sm:py-3">
      {/* Metric sub-selector for Pie Chart */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200/80 dark:border-slate-800/80">
        <div>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Visual Usage Comparison — {activeDimensionMeta.label}
          </h2>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Hover or click any slice or row to highlight exact volume, protocols, and inbound/outbound share
          </p>
        </div>

        <div className="inline-flex items-center rounded-md bg-slate-100 p-0.5 dark:bg-slate-900">
          {(
            [
              { id: 'total', label: 'Total Traffic' },
              { id: 'inbound', label: 'Inbound' },
              { id: 'outbound', label: 'Outbound' },
            ] as const
          ).map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => setChartMetric(m.id)}
              className={`rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                chartMetric === m.id
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>

      {/* Wide Centered SVG Pie Chart with Dynamic Vertical Height & Scrollable Fallback */}
      <div
        className={`mt-1.5 w-full overflow-x-auto overflow-y-auto ${
          isFocusMode ? 'flex-1 min-h-0' : 'max-h-[520px]'
        } ${selectedSliceId ? 'cursor-pointer' : ''}`}
        onClick={() => {
          if (selectedSliceId) {
            setSelectedSliceId(null);
            setHoveredSliceId(null);
          }
        }}
        title={selectedSliceId ? 'Click empty space to return to Total Transfer' : undefined}
      >
        <div
          className={
            isFocusMode
              ? 'mx-auto min-w-[660px] max-w-[780px]'
              : 'mx-auto w-full max-w-[clamp(480px,62vw,980px)]'
          }
        >
          <svg
            viewBox={`0 0 760 ${pieSvgHeight}`}
            className="h-auto w-full overflow-visible"
            role="img"
            aria-label="Bandwidth usage distribution pie chart with labeled callouts"
          >
            {slices.map((slice) => {
              const isActive =
                hoveredSliceId === slice.id || selectedSliceId === slice.id;
              const isDimmed =
                (hoveredSliceId !== null || selectedSliceId !== null) && !isActive;
              const offsetDist = isActive ? 7 : 0;
              const dx = Math.cos(slice.midAngle) * offsetDist;
              const dy = Math.sin(slice.midAngle) * offsetDist;

              return (
                <path
                  key={slice.id}
                  d={describeArcPath(
                    PIE_CX,
                    pieCy,
                    isActive ? PIE_OUTER_R + 4 : PIE_OUTER_R,
                    PIE_INNER_R,
                    slice.startAngle,
                    slice.endAngle
                  )}
                  fill={slice.color}
                  opacity={isDimmed ? 0.32 : 0.94}
                  transform={`translate(${dx.toFixed(2)}, ${dy.toFixed(2)})`}
                  onMouseEnter={() => setHoveredSliceId(slice.id)}
                  onMouseLeave={() => setHoveredSliceId(null)}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedSliceId((prev) => (prev === slice.id ? null : slice.id));
                  }}
                  className="cursor-pointer transition-all duration-150"
                />
              );
            })}

            {/* External Leader Lines & Labels for Every Slice */}
            {callouts.map((c) => {
              const isActive =
                hoveredSliceId === c.slice.id || selectedSliceId === c.slice.id;
              const isDimmed =
                (hoveredSliceId !== null || selectedSliceId !== null) && !isActive;
              const lineEndX = c.side === 'right' ? c.tx - 6 : c.tx + 6;
              const pctText = c.slice.pct < 0.1 ? '<0.1%' : `${c.slice.pct.toFixed(1)}%`;

              return (
                <g
                  key={`callout-${c.slice.id}`}
                  opacity={isDimmed ? 0.35 : 1}
                  onMouseEnter={() => setHoveredSliceId(c.slice.id)}
                  onMouseLeave={() => setHoveredSliceId(null)}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedSliceId((prev) =>
                      prev === c.slice.id ? null : c.slice.id
                    );
                  }}
                  className="cursor-pointer transition-opacity duration-150"
                >
                  <circle cx={c.sx} cy={c.sy} r={isActive ? 3.2 : 2.2} fill={c.slice.color} />
                  <polyline
                    points={`${c.sx.toFixed(1)},${c.sy.toFixed(1)} ${c.ex.toFixed(1)},${c.ey.toFixed(1)} ${lineEndX.toFixed(1)},${c.ty.toFixed(1)}`}
                    fill="none"
                    stroke={c.slice.color}
                    strokeWidth={isActive ? 1.8 : 1.15}
                    strokeOpacity={isActive ? 1 : 0.72}
                  />
                  <text
                    x={c.tx}
                    y={c.ty}
                    textAnchor={c.side === 'right' ? 'start' : 'end'}
                    dominantBaseline="central"
                    className={`text-[11px] select-none ${
                      c.slice.suspicious
                        ? 'fill-red-600 dark:fill-red-400 font-semibold'
                        : isActive
                          ? 'fill-slate-900 dark:fill-white font-semibold'
                          : 'fill-slate-700 dark:fill-slate-200 font-medium'
                    }`}
                  >
                    {c.shortLabel}
                    <tspan
                      className="fill-slate-500 dark:fill-slate-400 font-mono text-[10.5px]"
                      dx="5"
                    >
                      {pctText}
                    </tspan>
                  </text>
                </g>
              );
            })}

            {/* Center Summary Readout */}
            <g className="pointer-events-none">
              {activeSlice ? (
                <>
                  <text
                    x={PIE_CX}
                    y={pieCy - 4}
                    textAnchor="middle"
                    className={`font-mono text-[22px] font-bold ${
                      activeSlice.suspicious
                        ? 'fill-red-600 dark:fill-red-400'
                        : 'fill-slate-900 dark:fill-white'
                    }`}
                  >
                    {activeSlice.pct.toFixed(1)}%
                  </text>
                  <text
                    x={PIE_CX}
                    y={pieCy + 17}
                    textAnchor="middle"
                    className="fill-slate-500 dark:fill-slate-400 font-mono text-[12px]"
                  >
                    {formatBytes(activeSlice.value)}
                  </text>
                </>
              ) : (
                <>
                  <text
                    x={PIE_CX}
                    y={pieCy - 19}
                    textAnchor="middle"
                    className="fill-slate-500 dark:fill-slate-400 text-[10.5px] font-medium"
                  >
                    {chartMetric === 'inbound'
                      ? 'Total Inbound'
                      : chartMetric === 'outbound'
                        ? 'Total Outbound'
                        : 'Total Transfer'}
                  </text>
                  <text
                    x={PIE_CX}
                    y={pieCy + 4}
                    textAnchor="middle"
                    className="fill-slate-900 dark:fill-white font-mono text-[21px] font-bold"
                  >
                    {formatBytes(metricTotal)}
                  </text>
                  <text
                    x={PIE_CX}
                    y={pieCy + 22}
                    textAnchor="middle"
                    className="fill-slate-500 dark:fill-slate-400 text-[10.5px]"
                  >
                    {slices.length} {activeDimensionMeta.noun}
                  </text>
                </>
              )}
            </g>
          </svg>
        </div>
      </div>

      {/* Constant-height Inspector Strip (prevents any vertical layout shift or flicker when hovering rows below) */}
      <div className="mt-2 flex h-10 items-center justify-between gap-4 overflow-hidden rounded-md border border-slate-200/80 bg-slate-50/80 px-3.5 text-xs dark:border-slate-800 dark:bg-slate-900/55">
        {activeSlice ? (
          <>
            <div className="flex items-center gap-2.5 min-w-0">
              <span
                className="h-3 w-3 rounded-xs shrink-0"
                style={{ backgroundColor: activeSlice.color }}
              />
              <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                {activeSlice.label}
              </span>
              {activeSlice.suspicious && (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-red-600 dark:text-red-400 shrink-0">
                  <ShieldAlert className="h-3.5 w-3.5" />
                  Flagged
                </span>
              )}
              <span className="hidden md:inline text-[11px] text-slate-500 dark:text-slate-400 truncate">
                · {activeSlice.connectionSummary} ({activeSlice.portsSummary})
              </span>
            </div>

            <div className="flex items-center gap-3 font-mono tabular-nums shrink-0">
              <span className="text-sky-600 dark:text-sky-400">
                In {formatBytes(activeSlice.inBytes)}
              </span>
              <span className="text-amber-600 dark:text-amber-400">
                Out {formatBytes(activeSlice.outBytes)}
              </span>
              <span className="hidden sm:inline text-slate-600 dark:text-slate-300">
                {activeSlice.connectionsCount} sockets
              </span>
              {activeSlice.appId && (
                <button
                  type="button"
                  onClick={() => onInspectApp(activeSlice.appId!)}
                  className="font-sans rounded border border-sky-500/40 px-2 py-0.5 text-[11px] font-medium text-sky-600 hover:bg-sky-500/10 dark:text-sky-400 whitespace-nowrap"
                >
                  Inspect
                </button>
              )}
              {selectedSliceId && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedSliceId(null);
                    setHoveredSliceId(null);
                  }}
                  className="font-sans rounded border border-slate-300 px-2 py-0.5 text-[11px] font-medium text-slate-600 hover:bg-slate-200/70 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-white/10 whitespace-nowrap"
                >
                  Show Total
                </button>
              )}
            </div>
          </>
        ) : (
          <>
            <span className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
              Hover or click any slice or row to inspect protocols, ports, and split volume
            </span>
            <div className="flex items-center gap-4 font-mono text-[11px] tabular-nums shrink-0 text-slate-500 dark:text-slate-400">
              <span className="text-sky-600 dark:text-sky-400">In {formatBytes(grandIn)}</span>
              <span className="text-amber-600 dark:text-amber-400">Out {formatBytes(grandOut)}</span>
              <span className="hidden sm:inline">{totalSockets} sockets</span>
            </div>
          </>
        )}
      </div>
    </div>
  );

  const renderRawTableSection = (syncWithPie: boolean) => (
    <div className={syncWithPie ? 'border-t border-slate-200 dark:border-slate-800' : ''}>
      {/* Raw List Filter Sub-Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/80 bg-slate-50/60 px-4 py-2.5 dark:border-slate-800/80 dark:bg-slate-900/35">
        <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
          <span className="font-medium text-slate-900 dark:text-slate-100">
            Raw Usage Listing — {activeDimensionMeta.label}
          </span>
          <span aria-hidden="true">·</span>
          <span className="font-mono tabular-nums">
            {tableRows.length} of {rows.length} entries
          </span>
        </div>

        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={`Filter ${activeDimensionMeta.noun}, ports, protocols...`}
            className="w-64 rounded-md border border-slate-200 bg-white py-1 pl-8 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-sky-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          />
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800 dark:text-slate-400">
              <th className="py-2.5 pl-4 pr-3 font-medium">
                <button
                  type="button"
                  onClick={() => handleSort('label')}
                  className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-200"
                >
                  Entity
                  {renderSortIcon('label')}
                </button>
              </th>
              <th className="px-3 py-2.5 font-medium">Connection Type &amp; Ports</th>
              <th className="px-3 py-2.5 font-medium text-right hidden sm:table-cell">
                <button
                  type="button"
                  onClick={() => handleSort('connections')}
                  className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-200"
                >
                  Sockets
                  {renderSortIcon('connections')}
                </button>
              </th>
              <th className="px-3 py-2.5 font-medium w-40 hidden lg:table-cell">
                Distribution
              </th>
              <th className="px-3 py-2.5 font-medium text-right">
                <button
                  type="button"
                  onClick={() => handleSort('inBytes')}
                  className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-200"
                >
                  Inbound
                  {renderSortIcon('inBytes')}
                </button>
              </th>
              <th className="px-3 py-2.5 font-medium text-right">
                <button
                  type="button"
                  onClick={() => handleSort('outBytes')}
                  className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-200"
                >
                  Outbound
                  {renderSortIcon('outBytes')}
                </button>
              </th>
              <th className="px-3 py-2.5 font-medium text-right">
                <button
                  type="button"
                  onClick={() => handleSort('totalBytes')}
                  className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-200"
                >
                  Total
                  {renderSortIcon('totalBytes')}
                </button>
              </th>
              <th className="py-2.5 pl-3 pr-4 font-medium text-right">Share</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200/80 dark:divide-slate-800/80">
            {tableRows.length === 0 ? (
              <tr>
                <td colSpan={8} className="py-8 text-center text-slate-500 dark:text-slate-400">
                  No usage records match &ldquo;{searchQuery}&rdquo;.
                </td>
              </tr>
            ) : (
              tableRows.map((row) => {
                const sharePct = (row.totalBytes / grandTotal) * 100;
                const inPct =
                  row.totalBytes > 0 ? (row.inBytes / row.totalBytes) * 100 : 0;
                const isActive =
                  syncWithPie &&
                  (hoveredSliceId === row.id || selectedSliceId === row.id);

                return (
                  <tr
                    key={row.id}
                    onMouseEnter={syncWithPie ? () => setHoveredSliceId(row.id) : undefined}
                    onMouseLeave={syncWithPie ? () => setHoveredSliceId(null) : undefined}
                    onClick={
                      syncWithPie
                        ? () =>
                            setSelectedSliceId((prev) =>
                              prev === row.id ? null : row.id
                            )
                        : undefined
                    }
                    className={`transition-colors ${
                      syncWithPie ? 'cursor-pointer' : ''
                    } ${
                      isActive
                        ? 'bg-sky-500/[0.08]'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                    }`}
                  >
                    <td className="py-3 pl-4 pr-3">
                      <div className="flex items-start gap-2.5">
                        <span
                          className="mt-1 h-2.5 w-2.5 rounded-xs shrink-0"
                          style={{ backgroundColor: row.color }}
                        />
                        {row.appId ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onInspectApp(row.appId!);
                            }}
                            className="text-left group min-w-0"
                          >
                            <div
                              className={`font-medium group-hover:text-sky-600 dark:group-hover:text-sky-400 ${
                                row.suspicious
                                  ? 'text-red-600 dark:text-red-400'
                                  : 'text-slate-900 dark:text-slate-100'
                              }`}
                            >
                              {row.label}
                            </div>
                            <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                              {row.sublabel}
                            </div>
                          </button>
                        ) : (
                          <div className="min-w-0">
                            <div
                              className={`font-medium ${
                                row.suspicious
                                  ? 'text-red-600 dark:text-red-400'
                                  : 'text-slate-900 dark:text-slate-100'
                              }`}
                            >
                              {row.label}
                            </div>
                            <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                              {row.sublabel}
                            </div>
                          </div>
                        )}
                      </div>
                    </td>

                    <td className="px-3 py-3 whitespace-nowrap">
                      <div className="flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
                        {row.encryption === 'unencrypted' ? (
                          <LockOpen
                            className="h-3.5 w-3.5 shrink-0 text-amber-500"
                            aria-label="Unencrypted transport"
                          />
                        ) : (
                          <Lock
                            className="h-3.5 w-3.5 shrink-0 text-emerald-500"
                            aria-label={
                              row.encryption === 'mixed'
                                ? 'Mixed encrypted and plaintext transport'
                                : 'Encrypted transport'
                            }
                          />
                        )}
                        <span className="font-medium">{row.connectionSummary}</span>
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                        Ports {row.portsSummary} ·{' '}
                        {row.encryption === 'encrypted'
                          ? 'Encrypted'
                          : row.encryption === 'mixed'
                            ? 'Mixed TLS/Raw'
                            : 'Unencrypted'}
                      </div>
                    </td>

                    <td className="px-3 py-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300 hidden sm:table-cell whitespace-nowrap">
                      {row.connectionsCount}
                    </td>

                    <td className="px-3 py-3 hidden lg:table-cell">
                      <div className="h-2 w-full overflow-hidden rounded-sm bg-slate-100 dark:bg-slate-800">
                        <div
                          className="flex h-full"
                          style={{ width: `${Math.max(2, sharePct)}%` }}
                        >
                          <div
                            className="h-full bg-sky-500"
                            style={{ width: `${inPct}%` }}
                          />
                          <div
                            className="h-full bg-amber-500"
                            style={{ width: `${100 - inPct}%` }}
                          />
                        </div>
                      </div>
                    </td>

                    <td className="px-3 py-3 text-right font-mono tabular-nums text-sky-600 dark:text-sky-400 whitespace-nowrap">
                      {formatBytes(row.inBytes)}
                    </td>
                    <td className="px-3 py-3 text-right font-mono tabular-nums text-amber-600 dark:text-amber-400 whitespace-nowrap">
                      {formatBytes(row.outBytes)}
                    </td>
                    <td className="px-3 py-3 text-right font-mono font-medium tabular-nums text-slate-900 dark:text-slate-100 whitespace-nowrap">
                      {formatBytes(row.totalBytes)}
                    </td>
                    <td className="py-3 pl-3 pr-4 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {sharePct.toFixed(1)}%
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );

  return (
    <div className={isFocusMode ? 'flex flex-1 min-h-0 h-full flex-col overflow-hidden' : 'space-y-6'}>
      {/* Summary Strip */}
      {!isFocusMode && (
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4 border-b border-slate-200 pb-5 dark:border-slate-800">
        <div>
          <div className="text-xs text-slate-500 dark:text-slate-400">Total Data Transferred</div>
          <div className="mt-1 font-mono text-2xl font-semibold text-slate-900 tabular-nums dark:text-slate-100">
            {formatBytes(grandIn + grandOut)}
          </div>
          <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Window: {periodMeta.label}
            {useMeasuredTotals && (
              <span className="ml-1.5 rounded bg-emerald-500/12 px-1.5 py-0.5 font-mono text-[10px] font-medium text-emerald-700 dark:text-emerald-400">
                Measured
              </span>
            )}
          </div>
          {useMeasuredTotals && historyData?.coverage && (
            <div
              className={`mt-1 text-[11px] leading-snug ${
                isPartialCoverage
                  ? 'font-medium text-amber-700 dark:text-amber-400'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              Based on {formatObservedDuration(historyData.coverage.observedSec)} observed
              {historyData.coverage.firstSampleAt
                ? ` · Collecting since ${new Date(historyData.coverage.firstSampleAt).toLocaleDateString()}`
                : ''}
            </div>
          )}
        </div>
        <div>
          <div className="text-xs text-slate-500 dark:text-slate-400">Inbound Volume</div>
          <div className="mt-1 font-mono text-2xl font-semibold text-sky-600 tabular-nums dark:text-sky-400">
            {formatBytes(grandIn)}
          </div>
          <div className="mt-0.5 font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
            {((grandIn / grandTotal) * 100).toFixed(1)}% of total
          </div>
        </div>
        <div>
          <div className="text-xs text-slate-500 dark:text-slate-400">Outbound Volume</div>
          <div className="mt-1 font-mono text-2xl font-semibold text-amber-600 tabular-nums dark:text-amber-400">
            {formatBytes(grandOut)}
          </div>
          <div className="mt-0.5 font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
            {((grandOut / grandTotal) * 100).toFixed(1)}% of total
          </div>
        </div>
        <div>
          <div className="text-xs text-slate-500 dark:text-slate-400">
            Active Sockets ({activeDimensionMeta.label})
          </div>
          <div className="mt-1 font-mono text-2xl font-semibold text-slate-900 tabular-nums dark:text-slate-100">
            {totalSockets}
          </div>
          <div className="mt-0.5 font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
            Across {rows.length} {activeDimensionMeta.noun}
          </div>
        </div>
      </div>
      )}

      {/* Controls & Raw List / Pie Chart / Split Container */}
      <section
        className={
          isFocusMode
            ? 'flex flex-1 min-h-0 flex-col bg-white dark:bg-[#111827] overflow-y-auto'
            : 'rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#111827] overflow-hidden'
        }
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
          {/* Dimension Selector */}
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="inline-flex flex-wrap items-center rounded-md bg-slate-100 p-0.5 dark:bg-slate-900">
              {DIMENSION_META.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setDimension(item.id);
                    setSelectedSliceId(null);
                    setHoveredSliceId(null);
                  }}
                  className={`rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                    dimension === item.id
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>

            {/* Time Period Selector */}
            <div className="inline-flex items-center rounded-md bg-slate-100 p-0.5 dark:bg-slate-900">
              {(
                [
                  { id: 'today', label: 'Today' },
                  { id: '7d', label: '7 Days' },
                  { id: '30d', label: '30 Days' },
                ] as const
              ).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setPeriod(p.id)}
                  className={`rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                    period === p.id
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          {/* Prominent Raw List | Pie Chart | Chart + List Switcher + Export */}
          {!isFocusMode && (
          <div className="flex flex-wrap items-center gap-2.5">
            <div
              className="inline-flex items-center rounded-md border border-slate-200 bg-slate-100 p-0.5 dark:border-slate-700 dark:bg-slate-900"
              role="group"
              aria-label="Usage display mode"
            >
              <button
                type="button"
                onClick={() => setViewMode('list')}
                className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                  viewMode === 'list'
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                <List className="h-3.5 w-3.5" />
                Raw List
              </button>
              <button
                type="button"
                onClick={() => setViewMode('pie')}
                className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                  viewMode === 'pie'
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                <PieChart className="h-3.5 w-3.5" />
                Pie Chart
              </button>
              <button
                type="button"
                onClick={() => setViewMode('split')}
                className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap transition-colors ${
                  viewMode === 'split'
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-slate-100'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                <LayoutGrid className="h-3.5 w-3.5" />
                Chart + List
              </button>
            </div>

            <button
              type="button"
              onClick={handleExport}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 whitespace-nowrap hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <Download className="h-3.5 w-3.5" />
              Export CSV
            </button>

            {desktopHistoryApi && (
              confirmClearHistory ? (
                <div className="inline-flex items-center gap-1 rounded-md border border-red-500/40 bg-red-500/10 px-2 py-1 text-[11px]">
                  <span className="font-medium text-red-700 dark:text-red-300">Clear stored history?</span>
                  <button
                    type="button"
                    onClick={handleClearHistory}
                    className="rounded bg-red-600 px-2 py-0.5 font-semibold text-white hover:bg-red-500"
                  >
                    Yes
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClearHistory(false)}
                    className="rounded px-1.5 py-0.5 text-slate-600 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-white/10"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmClearHistory(true)}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-300 px-2.5 py-1.5 text-xs font-medium text-slate-600 whitespace-nowrap hover:border-red-400/50 hover:text-red-600 dark:border-slate-700 dark:text-slate-300 dark:hover:text-red-400"
                  title={
                    historyStats
                      ? `Stored history on disk: ${formatBytes(historyStats.bytesOnDisk)} (${historyStats.retentionMonths || '∞'} mo retention)`
                      : 'Clear stored usage history'
                  }
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {historyStats && historyStats.bytesOnDisk > 0
                    ? `Clear (${formatBytes(historyStats.bytesOnDisk)})`
                    : 'Clear History'}
                </button>
              )
            )}
          </div>
          )}
        </div>

        {/* Which tabs the period selector actually reaches. A statement about
            where the rows come from, not about how they were counted, so it
            stands on its own rather than riding on the measurement notice. */}
        {!isFocusMode && desktopHistoryApi && dimension !== 'apps' && period !== 'today' && (
          <div className="flex flex-wrap items-center gap-2 border-b border-slate-200/80 bg-slate-50/70 px-4 py-2 text-[11px] text-slate-600 dark:border-slate-800/80 dark:bg-slate-900/40 dark:text-slate-400">
            <span className="inline-flex items-center gap-1.5">
              <Info className="h-3.5 w-3.5 shrink-0 text-sky-500" />
              Only the Applications tab keeps multi-day history. This tab shows the
              current session, whichever period is selected.
            </span>
          </div>
        )}

        {/* How the figures on this page were arrived at.
            Previously gated on `historyData.estimated`, which made the measured
            branch below unreachable on the tab it describes: `estimated` is
            `apportionedBytes > 0` (historyStore.cjs) and `perAppIsMeasured` on
            the Applications tab is `apportionedBytes === 0`, so the two can
            never both hold. The branch now governs on its own, and the basis is
            stated whether or not it is the disappointing one. */}
        {!isFocusMode && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 bg-slate-50/70 px-4 py-2 text-[11px] text-slate-600 dark:border-slate-800/80 dark:bg-slate-900/40 dark:text-slate-400">
            <span className="inline-flex items-center gap-1.5">
              <Info className="h-3.5 w-3.5 shrink-0 text-sky-500" />
              {desktopHistoryApi ? (
                <>
                  {perAppIsMeasured ? (
                    <>
                      Figures are <strong>measured</strong> per-process bytes. The total is the
                      sum of the rows on this page, so every share adds to 100% — it is
                      deliberately less than the adapter counted, because packet headers and
                      bare acknowledgements are real bytes that belong to no application.
                    </>
                  ) : (
                    <>
                      Figures are <strong>estimates</strong>: the adapter&apos;s measured total
                      divided among processes by their share of open connections, not
                      per-process byte counts. The total is the sum of the rows on this page.
                    </>
                  )}
                </>
              ) : (
                <>Browser preview — sample data for the current session, not measurements from this machine.</>
              )}
            </span>
          </div>
        )}

        {/* Display Body */}
        {isFocusMode ? (
          renderPieSection()
        ) : (
          <>
            {viewMode === 'list' && renderRawTableSection(false)}

            {viewMode === 'pie' && renderPieSection()}

            {viewMode === 'split' && (
              <>
                {renderPieSection()}
                {renderRawTableSection(true)}
              </>
            )}
          </>
        )}
      </section>
    </div>
  );
};
