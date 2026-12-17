import { useCallback, useEffect, useRef, useState } from 'react';
import {
  createInitialAlerts,
  createInitialApps,
  createInitialCustomRules,
  createInitialDevices,
} from '../data/initialNetworkData';
import {
  CapturedFrame,
  CustomFirewallRule,
  DnsQueryRecord,
  FirewallMode,
  NetworkApp,
  NetworkDevice,
  RemoteHost,
  SecurityAlert,
  ThreatIntervention,
  ThreatProtectionPolicy,
  ThreatTier,
  TrafficEventMarker,
  TrafficPoint,
} from '../types/network';
import type { EeroNodeInfo, EeroStatus, EeroSyncResult, WindowsVpnStatus } from '../types/desktop';
import type { ByteAccounting } from './windowsLiveAdapter';
import {
  buildWindowsRuleId,
  getDeviceMetaKey,
  getTrustedAppKey,
  getWindowsAppKey,
  isWindowsCoreSystemBinary,
  mergeEeroDevicesIntoLan,
  mergeWindowsLanNeighbors,
  mergeWindowsNetworkSnapshot,
  PersistedDeviceMeta,
} from './windowsLiveAdapter';

const STORAGE_KEY = 'prismwire_firewall_state_v1';
const ALERTS_STORAGE_KEY = 'glassshark_alerts_v1';
const ALERT_RETENTION_KEY = 'glassshark_alert_retention_days';
const SNOOZE_STORAGE_KEY = 'glassshark_snooze_until_v1';
const THREAT_POLICY_KEY = 'glassshark_threat_policy_v1';
const SEEN_WIN_APPS_KEY = 'glassshark_seen_win_apps_v1';
const TRUSTED_APPS_KEY = 'glassshark_trusted_apps_v1';
const DEVICE_META_KEY = 'glassshark_device_meta_v1';
const HISTORY_FULL_RES_MS = 15 * 60 * 1000; // 15 minutes at full native poll rate
const HISTORY_MID_RES_MS = 60 * 60 * 1000; // 15m–1h compacted to 10s buckets
const HISTORY_MAX_AGE_MS = 24 * 60 * 60 * 1000; // 1h–24h compacted to 2m buckets

function aggregateTrafficBucket(bucketPts: TrafficPoint[], bucketTs: number): TrafficPoint {
  if (bucketPts.length === 1) return bucketPts[0];
  let sumIn = 0;
  let sumOut = 0;
  const perAppInSum: Record<string, number> = {};
  const perAppOutSum: Record<string, number> = {};
  const markers: TrafficEventMarker[] = [];

  for (const pt of bucketPts) {
    sumIn += pt.totalInBps;
    sumOut += pt.totalOutBps;
    for (const [id, val] of Object.entries(pt.perAppIn)) {
      perAppInSum[id] = (perAppInSum[id] ?? 0) + val;
    }
    for (const [id, val] of Object.entries(pt.perAppOut)) {
      perAppOutSum[id] = (perAppOutSum[id] ?? 0) + val;
    }
    if (pt.markers.length > 0) {
      markers.push(...pt.markers);
    }
  }

  const count = bucketPts.length;
  const perAppIn: Record<string, number> = {};
  const perAppOut: Record<string, number> = {};
  for (const [id, val] of Object.entries(perAppInSum)) {
    const avg = Math.round(val / count);
    if (avg > 0) perAppIn[id] = avg;
  }
  for (const [id, val] of Object.entries(perAppOutSum)) {
    const avg = Math.round(val / count);
    if (avg > 0) perAppOut[id] = avg;
  }

  return {
    timestamp: bucketTs,
    totalInBps: Math.round(sumIn / count),
    totalOutBps: Math.round(sumOut / count),
    perAppIn,
    perAppOut,
    markers,
  };
}

function compactTrafficHistory(points: TrafficPoint[], now: number): TrafficPoint[] {
  if (points.length === 0) return points;
  const minTs = now - HISTORY_MAX_AGE_MS;
  const fullCutoff = now - HISTORY_FULL_RES_MS;
  const midCutoff = now - HISTORY_MID_RES_MS;

  // Fast path: if all points are within the 15-minute full-resolution window, no bucketing needed
  if (points[0].timestamp >= fullCutoff && points.length <= 1200) {
    return points;
  }

  const oldBuckets = new Map<number, TrafficPoint[]>();
  const midBuckets = new Map<number, TrafficPoint[]>();
  const recent: TrafficPoint[] = [];

  for (const pt of points) {
    if (pt.timestamp < minTs) continue;
    if (pt.timestamp >= fullCutoff) {
      recent.push(pt);
    } else if (pt.timestamp >= midCutoff) {
      const key = Math.floor(pt.timestamp / 10_000) * 10_000;
      let list = midBuckets.get(key);
      if (!list) {
        list = [];
        midBuckets.set(key, list);
      }
      list.push(pt);
    } else {
      const key = Math.floor(pt.timestamp / 120_000) * 120_000;
      let list = oldBuckets.get(key);
      if (!list) {
        list = [];
        oldBuckets.set(key, list);
      }
      list.push(pt);
    }
  }

  const result: TrafficPoint[] = [];
  const sortedOldKeys = Array.from(oldBuckets.keys()).sort((a, b) => a - b);
  for (const k of sortedOldKeys) {
    result.push(aggregateTrafficBucket(oldBuckets.get(k)!, k + 60_000));
  }
  const sortedMidKeys = Array.from(midBuckets.keys()).sort((a, b) => a - b);
  for (const k of sortedMidKeys) {
    result.push(aggregateTrafficBucket(midBuckets.get(k)!, k + 5_000));
  }
  result.push(...recent);
  return result;
}
const MAX_CAPTURED_FRAMES = 140;
const MAX_DNS_RECORDS = 80;
export type AlertRetentionDays = 7 | 30 | 90;

const DEFAULT_THREAT_POLICY: ThreatProtectionPolicy = {
  autoBlockHighConfidence: true,
  behaviorAnomalyAction: 'alert-only',
  showThreatPopups: true,
};

function loadThreatPolicy(): ThreatProtectionPolicy {
  try {
    const raw = localStorage.getItem(THREAT_POLICY_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ThreatProtectionPolicy>;
      return {
        autoBlockHighConfidence:
          typeof parsed.autoBlockHighConfidence === 'boolean'
            ? parsed.autoBlockHighConfidence
            : DEFAULT_THREAT_POLICY.autoBlockHighConfidence,
        behaviorAnomalyAction: 'alert-only',
        showThreatPopups:
          typeof parsed.showThreatPopups === 'boolean'
            ? parsed.showThreatPopups
            : DEFAULT_THREAT_POLICY.showThreatPopups,
      };
    }
  } catch {
    // ignore
  }
  return DEFAULT_THREAT_POLICY;
}

const MS_PER_DAY = 86_400_000;

function loadRetentionDays(): AlertRetentionDays {
  try {
    const raw = localStorage.getItem(ALERT_RETENTION_KEY);
    if (raw === '7' || raw === '30' || raw === '90') {
      return Number(raw) as AlertRetentionDays;
    }
  } catch {
    // ignore storage errors
  }
  return 30;
}

function pruneAlertsByRetention(
  list: SecurityAlert[],
  retentionDays: AlertRetentionDays
): SecurityAlert[] {
  const cutoff = Date.now() - retentionDays * MS_PER_DAY;
  return list.filter((a) => a.timestamp >= cutoff);
}

function deduplicateRoutineAlerts(list: SecurityAlert[]): SecurityAlert[] {
  const seenFirstActivity = new Set<string>();
  return list.filter((alert) => {
    if (alert.type !== 'First Network Activity') return true;
    const key = (alert.appId || alert.title || '').toLowerCase();
    if (!key) return true;
    if (seenFirstActivity.has(key)) return false;
    seenFirstActivity.add(key);
    return true;
  });
}

function loadSeenWindowsApps(): Set<string> {
  try {
    const raw = localStorage.getItem(SEEN_WIN_APPS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return new Set(parsed.filter((item): item is string => typeof item === 'string'));
      }
    }
  } catch {
    // ignore
  }
  return new Set<string>();
}

function persistSeenWindowsApps(set: Set<string>): void {
  try {
    const capped = Array.from(set).slice(-600);
    localStorage.setItem(SEEN_WIN_APPS_KEY, JSON.stringify(capped));
  } catch {
    // ignore
  }
}

function loadTrustedApps(): Set<string> {
  try {
    const raw = localStorage.getItem(TRUSTED_APPS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return new Set(parsed.filter((item): item is string => typeof item === 'string'));
      }
    }
  } catch {
    // ignore
  }
  return new Set<string>();
}

function persistTrustedApps(set: Set<string>): void {
  try {
    localStorage.setItem(TRUSTED_APPS_KEY, JSON.stringify(Array.from(set).slice(-500)));
  } catch {
    // ignore
  }
}

function loadDeviceMeta(): Record<string, PersistedDeviceMeta> {
  try {
    const raw = localStorage.getItem(DEVICE_META_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, PersistedDeviceMeta>;
      }
    }
  } catch {
    // ignore
  }
  return {};
}

function persistDeviceMeta(meta: Record<string, PersistedDeviceMeta>): void {
  try {
    localStorage.setItem(DEVICE_META_KEY, JSON.stringify(meta));
  } catch {
    // ignore
  }
}

function loadPersistedAlerts(
  retentionDays: AlertRetentionDays,
  isWindowsDesktop: boolean
): SecurityAlert[] {
  try {
    const raw = localStorage.getItem(ALERTS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as SecurityAlert[];
      if (Array.isArray(parsed)) {
        return deduplicateRoutineAlerts(pruneAlertsByRetention(parsed, retentionDays));
      }
    }
  } catch {
    // ignore corrupted storage
  }
  // Never seed demo alerts on the real Windows desktop app; start empty on first launch only
  return isWindowsDesktop ? [] : pruneAlertsByRetention(createInitialAlerts(), retentionDays);
}

function loadPersistedSnooze(): number | null {
  try {
    const raw = localStorage.getItem(SNOOZE_STORAGE_KEY);
    if (!raw) return null;
    const val = Number(raw);
    if (val === -1) return -1;
    if (Number.isFinite(val) && val > Date.now()) return val;
  } catch {
    // ignore
  }
  return null;
}

interface PersistedFirewallState {
  firewallMode: FirewallMode;
  blockedAppIds: string[];
  customRules: CustomFirewallRule[];
}

function loadPersistedState(): PersistedFirewallState | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as PersistedFirewallState;
  } catch {
    return null;
  }
}

interface ThreatScenario {
  id: string;
  tier: ThreatTier;
  signed: boolean;
  category: NetworkApp['category'];
  name: string;
  binaryName: string;
  path: string;
  publisher: string;
  remoteIp: string;
  remoteHost: string;
  country: string;
  countryCode: string;
  asn: string;
  port: number;
  protocol: 'TCP' | 'UDP' | 'HTTPS';
  inBps: number;
  outBps: number;
  alertType: SecurityAlert['type'];
  alertTitle: string;
  alertDescription: string;
  riskReason: string;
  tierRationale: string;
}

const THREAT_SCENARIOS: ThreatScenario[] = [
  {
    id: 'threat-ps-exfil',
    tier: 'high-confidence',
    signed: false,
    category: 'Unknown',
    name: 'Encoded PowerShell Relay',
    binaryName: 'powershell_enc.exe',
    path: 'C:\\Users\\analyst\\AppData\\Local\\Temp\\ps_stage\\powershell_enc.exe',
    publisher: 'Unknown (Unsigned)',
    remoteIp: '91.214.124.88',
    remoteHost: 'c2-relay-88.bulletproof-net.ru',
    country: 'Russia',
    countryCode: 'RU',
    asn: 'AS49869 Stark Industries Solutions',
    port: 4444,
    protocol: 'TCP',
    inBps: 24_000,
    outBps: 940_000,
    alertType: 'Data Exfiltration Spike',
    alertTitle: 'Abnormal outbound upload burst from unsigned PowerShell host',
    alertDescription:
      'Detected sustained 940 KB/s outbound raw TCP stream to known command-and-control infrastructure on port 4444.',
    riskReason: 'High-volume outbound data exfiltration to blacklisted C2 ASN',
    tierRationale:
      'Tier 1 high-confidence threat: unsigned executable running from Temp transmitting raw TCP to a known C2 host on port 4444.',
  },
  {
    id: 'threat-backup-anomaly',
    tier: 'behavioral',
    signed: true,
    category: 'Cloud Sync',
    name: 'CloudVault Backup Helper',
    binaryName: 'cloudvault_sync.exe',
    path: 'C:\\Program Files\\CloudVault\\bin\\cloudvault_sync.exe',
    publisher: 'CloudVault Storage GmbH',
    remoteIp: '138.201.94.210',
    remoteHost: 'eu-central-ingest.cloudvault.io',
    country: 'Germany',
    countryCode: 'DE',
    asn: 'AS24940 Hetzner Online GmbH',
    port: 443,
    protocol: 'HTTPS',
    inBps: 18_000,
    outBps: 420_000,
    alertType: 'First Network Activity',
    alertTitle: 'New signed backup utility initiated large encrypted upload',
    alertDescription:
      'cloudvault_sync.exe accessed the network for the first time with a 420 KB/s encrypted HTTPS upload to Germany.',
    riskReason: 'First-time process initiating a sudden outbound upload burst (behavioral anomaly)',
    tierRationale:
      'Tier 2 behavioral anomaly: signed process on standard HTTPS:443. GlassShark alerts you instead of auto-blocking so legitimate backups or updates are not broken.',
  },
  {
    id: 'threat-miner',
    tier: 'high-confidence',
    signed: false,
    category: 'Unknown',
    name: 'Stratum Crypto Worker',
    binaryName: 'sys_perf_worker.bin',
    path: 'C:\\ProgramData\\Microsoft\\Cache\\sys_perf_worker.bin',
    publisher: 'Unknown (Unsigned)',
    remoteIp: '198.51.100.77',
    remoteHost: 'pool-eu.minexmr-proxy.org',
    country: 'Netherlands',
    countryCode: 'NL',
    asn: 'AS202425 IP Volume inc',
    port: 3333,
    protocol: 'TCP',
    inBps: 62_000,
    outBps: 410_000,
    alertType: 'Known Malicious Host',
    alertTitle: 'Unauthorized Stratum mining protocol traffic detected',
    alertDescription:
      'Hidden background worker established a Stratum JSON-RPC connection on port 3333.',
    riskReason: 'Unsigned binary connecting to known cryptojacking pool on port 3333',
    tierRationale:
      'Tier 1 high-confidence threat: unsigned background worker contacting a known cryptojacking Stratum pool on port 3333.',
  },
  {
    id: 'threat-updater-anomaly',
    tier: 'behavioral',
    signed: false,
    category: 'Unknown',
    name: 'Peripheral Driver Updater',
    binaryName: 'dev_fw_check.exe',
    path: 'C:\\ProgramData\\PeripheralTools\\dev_fw_check.exe',
    publisher: 'Unverified Publisher',
    remoteIp: '45.142.212.90',
    remoteHost: 'fw-mirror-02.offshore-cdn.net',
    country: 'Moldova',
    countryCode: 'MD',
    asn: 'AS49505 Selectel Network',
    port: 8443,
    protocol: 'HTTPS',
    inBps: 36_000,
    outBps: 92_000,
    alertType: 'Suspicious Connection',
    alertTitle: 'Unverified driver updater connected to unfamiliar host on port 8443',
    alertDescription:
      'dev_fw_check.exe opened an encrypted connection to an unverified mirror in Moldova. Review before blocking if you recently installed hardware software.',
    riskReason: 'Unverified publisher connecting on non-standard port 8443',
    tierRationale:
      'Tier 2 behavioral anomaly: unverified updater without a confirmed malware signature—surfaced for your decision rather than silently blocked.',
  },
  {
    id: 'threat-scanner',
    tier: 'high-confidence',
    signed: false,
    category: 'Unknown',
    name: 'NetProbe Recon Agent',
    binaryName: 'netprobe_svc.exe',
    path: 'C:\\Users\\Public\\Downloads\\netprobe_svc.exe',
    publisher: 'Unknown (Unsigned)',
    remoteIp: '45.155.205.233',
    remoteHost: 'scanner-233.aeza-host.net',
    country: 'Bulgaria',
    countryCode: 'BG',
    asn: 'AS210644 Aeza Group Ltd',
    port: 8080,
    protocol: 'TCP',
    inBps: 148_000,
    outBps: 620_000,
    alertType: 'Port Scan Detected',
    alertTitle: 'Rapid SYN probe sweep targeting local LAN & remote port 8080',
    alertDescription:
      'Unverified executable launched 42 sequential port probes within 3 seconds while relaying results externally.',
    riskReason: 'Active port reconnaissance combined with external relay socket',
    tierRationale:
      'Tier 1 high-confidence threat: executable in Public Downloads conducting active SYN port sweeps while relaying externally.',
  },
];

function buildFrameFromHost(
  frameNo: number,
  ts: number,
  app: NetworkApp,
  host: RemoteHost,
  dropped: boolean
): CapturedFrame {
  const isOut = host.outBps >= host.inBps || app.riskLevel !== 'safe';
  const encrypted =
    host.protocol === 'HTTPS' ||
    host.protocol === 'TLS' ||
    host.port === 443 ||
    host.port === 853;
  const ephemeralPort = 49200 + ((frameNo * 137 + app.pid) % 14000);
  const lengthBytes = dropped
    ? 60
    : Math.max(
        64,
        Math.min(
          1514,
          Math.round((isOut ? host.outBps : host.inBps) / 140) + (frameNo % 380)
        )
      );

  let info = '';
  let tcpFlags: string | undefined = 'PSH, ACK';

  if (dropped) {
    tcpFlags = 'SYN';
    info = `FIREWALL DROP — Outbound ${host.protocol} to ${host.hostname}:${host.port} blocked`;
  } else if (host.protocol === 'DNS') {
    tcpFlags = undefined;
    info = `DoT Query 0x${((frameNo * 41) & 0xffff).toString(16).padStart(4, '0')} A/HTTPS ${host.hostname}`;
  } else if (host.protocol === 'WebRTC') {
    tcpFlags = undefined;
    info = `DTLS-SRTP Media Stream (${isOut ? 'Upstream Video' : 'Downstream Audio/Video'}) Len=${lengthBytes}`;
  } else if (encrypted) {
    info = `TLSv1.3 Application Data [SNI: ${host.hostname}] Len=${lengthBytes}`;
  } else if (host.port === 4444) {
    tcpFlags = 'PSH, ACK';
    info = `[UNENCRYPTED RAW TCP] Outbound C2 payload Len=${lengthBytes} Seq=${frameNo * 1460}`;
  } else if (host.port === 3333) {
    info = `Stratum JSON-RPC mining.submit Len=${lengthBytes} [Plaintext]`;
  } else {
    info = `TCP [${tcpFlags}] Seq=${frameNo * 720} Ack=${frameNo * 310} Len=${lengthBytes} [Unencrypted]`;
  }

  return {
    id: `frm-${frameNo}-${ts}`,
    frameNo,
    timestamp: ts,
    appId: app.id,
    appName: app.name,
    binaryName: app.binaryName,
    srcIp: isOut ? '192.168.1.104' : host.ip,
    srcPort: isOut ? ephemeralPort : host.port,
    dstIp: isOut ? host.ip : '192.168.1.104',
    dstHost: host.hostname,
    dstPort: isOut ? host.port : ephemeralPort,
    country: host.country,
    countryCode: host.countryCode,
    asn: host.asn,
    protocol: host.protocol,
    direction: isOut ? 'outbound' : 'inbound',
    lengthBytes,
    riskLevel: host.suspicious ? 'suspicious' : app.riskLevel,
    dropped,
    encrypted,
    tlsSni: encrypted ? host.hostname : undefined,
    tcpFlags,
    info,
  };
}

function buildDnsFromHost(
  idx: number,
  ts: number,
  app: NetworkApp,
  host: RemoteHost,
  blocked: boolean
): DnsQueryRecord {
  const queryTypes: DnsQueryRecord['queryType'][] = ['A', 'HTTPS', 'AAAA', 'A'];
  const queryType = queryTypes[idx % queryTypes.length];
  const isSuspicious = Boolean(host.suspicious) || app.riskLevel === 'suspicious';
  const isElevated = app.riskLevel === 'elevated';

  let riskNote: string | undefined;
  if (isSuspicious) {
    riskNote = `Domain "${host.hostname}" resolves to a flagged endpoint (${host.ip}, ${host.asn}) linked to unauthorized remote shells or relay nodes.`;
  } else if (isElevated) {
    riskNote = `Unverified offshore VPS host (${host.country}) queried repeatedly by unsigned binary ${app.binaryName}.`;
  }

  return {
    id: `dns-${idx}-${ts}`,
    timestamp: ts,
    appId: app.id,
    appName: app.name,
    domain: host.hostname,
    queryType,
    resolvedIp: blocked ? '0.0.0.0' : host.ip,
    resolver: '1.1.1.1:853 (DoT)',
    status: blocked ? 'BLOCKED' : 'NOERROR',
    latencyMs: 9 + ((idx * 7) % 34),
    country: host.country,
    countryCode: host.countryCode,
    riskLevel: isSuspicious ? 'suspicious' : isElevated ? 'elevated' : 'safe',
    riskNote,
  };
}

function buildInitialFrames(apps: NetworkApp[]): { frames: CapturedFrame[]; nextNo: number } {
  const now = Date.now();
  const frames: CapturedFrame[] = [];
  let frameNo = 1001;
  const pairs: { app: NetworkApp; host: RemoteHost }[] = [];
  apps.forEach((app) => {
    app.hosts.forEach((host) => pairs.push({ app, host }));
  });

  for (let i = 0; i < 36; i++) {
    const pair = pairs[i % pairs.length];
    const ts = now - (36 - i) * 750;
    const dropped = pair.app.firewallState === 'blocked' || Boolean(pair.host.blocked);
    frames.push(buildFrameFromHost(frameNo++, ts, pair.app, pair.host, dropped));
  }
  return { frames: frames.reverse(), nextNo: frameNo };
}

function buildInitialDns(apps: NetworkApp[]): DnsQueryRecord[] {
  const now = Date.now();
  const records: DnsQueryRecord[] = [];
  let idx = 1;
  apps.forEach((app) => {
    app.hosts.forEach((host) => {
      const ts = now - idx * 4_200;
      const blocked = app.firewallState === 'blocked' || Boolean(host.blocked);
      records.push(buildDnsFromHost(idx++, ts, app, host, blocked));
    });
  });
  return records.sort((a, b) => b.timestamp - a.timestamp);
}

function buildInitialHistory(apps: NetworkApp[], alerts: SecurityAlert[]): TrafficPoint[] {
  const now = Date.now();
  const points: TrafficPoint[] = [];
  const count = 150; // 2.5 minutes of initial live history

  for (let i = count; i >= 1; i--) {
    const ts = now - i * 1000;
    const phase = (count - i) * 0.14;
    const perAppIn: Record<string, number> = {};
    const perAppOut: Record<string, number> = {};
    let totalIn = 0;
    let totalOut = 0;

    apps.forEach((app, idx) => {
      if (app.firewallState !== 'allowed') {
        perAppIn[app.id] = 0;
        perAppOut[app.id] = 0;
        return;
      }
      const wave = 0.72 + 0.34 * Math.sin(phase + idx * 1.1) + 0.16 * Math.cos(phase * 2.3 + idx);
      const spike = (count - i + idx * 17) % 43 === 0 ? 1.75 : 1;
      const inVal = Math.max(0, Math.round(app.baselineInBps * wave * spike));
      const outVal = Math.max(
        0,
        Math.round(
          app.baselineOutBps *
            (0.78 + 0.28 * Math.cos(phase * 0.9 + idx)) *
            (app.riskLevel === 'suspicious' && i < 30 ? 1.45 : 1)
        )
      );
      perAppIn[app.id] = inVal;
      perAppOut[app.id] = outVal;
      totalIn += inVal;
      totalOut += outVal;
    });

    const markers: TrafficEventMarker[] = [];
    if (i === 115) {
      const warn = alerts.find((a) => a.appId === 'app-telemetry-relay') ?? alerts[1];
      markers.push({
        id: 'mk-init-1',
        timestamp: ts,
        title: 'telemetry_relay.exe first network access',
        severity: 'warning',
        alertId: warn?.id,
        appId: 'app-telemetry-relay',
        appName: 'Telemetry Relay Agent',
      });
    }
    if (i === 35) {
      const crit = alerts.find((a) => a.appId === 'app-svchost-fake') ?? alerts[0];
      if (crit) {
        markers.push({
          id: 'mk-init-2',
          timestamp: ts,
          title: 'svchost_upd.exe → 185.220.101.44:4444',
          severity: 'critical',
          alertId: crit.id,
          appId: 'app-svchost-fake',
          appName: 'Updater Service Helper',
        });
      }
    }

    points.push({
      timestamp: ts,
      totalInBps: totalIn,
      totalOutBps: totalOut,
      perAppIn,
      perAppOut,
      markers,
    });
  }

  return points;
}

export function useNetworkMonitor() {
  const desktopApi =
    typeof window !== 'undefined' && window.glasssharkDesktop?.isWindows
      ? window.glasssharkDesktop
      : null;
  const isWindowsDesktop = Boolean(desktopApi);

  const persisted = useRef<PersistedFirewallState | null>(loadPersistedState());

  const [isAdmin, setIsAdmin] = useState<boolean>(!isWindowsDesktop);
  const [desktopError, setDesktopError] = useState<string | null>(null);
  const [vpnStatus, setVpnStatus] = useState<WindowsVpnStatus>({
    active: false,
    adapterName: '',
    provider: '',
    interfaceIp: '',
  });

  /**
   * Where the adapter's bytes went, from the live merge. Null until the first
   * Windows poll, and null forever in the browser build, which has no bridge —
   * so a consumer must treat null as "no accounting to show", not as zeros.
   */
  const [byteAccounting, setByteAccounting] = useState<ByteAccounting | null>(null);

  /**
   * Adapter packet counters, measured in the bridge and passed straight through.
   *
   * The Hardware page used to derive these from bytes with assumed packet sizes
   * (inBps / 920) and to invent drops at random, while the bridge was already
   * deltaing the real unicast and discard counters for the byte-accounting
   * path. Nothing needed measuring that was not measured already -- it only
   * needed carrying to the page that displays it.
   */
  const [packetCounters, setPacketCounters] = useState<{
    packetsInPerSec: number;
    packetsOutPerSec: number;
    packetDrops: number;
  } | null>(null);

  const [firewallMode, setFirewallModeState] = useState<FirewallMode>(
    persisted.current?.firewallMode === 'block-all' ? 'block-all' : 'click-to-block'
  );
  const [isPaused, setIsPausedState] = useState(false);
  const [pausedAt, setPausedAt] = useState<number | null>(null);
  const [pausedHistorySnapshot, setPausedHistorySnapshot] = useState<TrafficPoint[] | null>(null);
  const [pausedFramesSnapshot, setPausedFramesSnapshot] = useState<CapturedFrame[] | null>(null);
  const [snoozeUntil, setSnoozeUntil] = useState<number | null>(() => loadPersistedSnooze());
  const [snoozeRemainingSec, setSnoozeRemainingSec] = useState<number | null>(() => {
    const initial = loadPersistedSnooze();
    if (initial === null || initial === -1) return null;
    return Math.max(0, Math.ceil((initial - Date.now()) / 1000));
  });
  const [isScanningLan, setIsScanningLan] = useState(false);
  const [eeroStatus, setEeroStatus] = useState<EeroStatus | null>(null);
  const [eeroNodes, setEeroNodes] = useState<EeroNodeInfo[]>([]);
  const [eeroSyncing, setEeroSyncing] = useState(false);
  const [eeroError, setEeroError] = useState<string | null>(null);
  const eeroResultRef = useRef<EeroSyncResult | null>(null);
  const [threatScenarioIdx, setThreatScenarioIdx] = useState(0);
  const [alertRetentionDays, setAlertRetentionDaysState] = useState<AlertRetentionDays>(() =>
    loadRetentionDays()
  );
  const [threatPolicy, setThreatPolicyState] = useState<ThreatProtectionPolicy>(() =>
    loadThreatPolicy()
  );
  const [threatPopups, setThreatPopups] = useState<ThreatIntervention[]>([]);

  const isSnoozed = snoozeUntil !== null;
  const threatPolicyRef = useRef(threatPolicy);
  const isSnoozedRef = useRef(isSnoozed);

  useEffect(() => {
    if (!desktopApi) return;
    let active = true;
    desktopApi
      .checkAdmin()
      .then((elevated) => {
        if (active) setIsAdmin(Boolean(elevated));
      })
      .catch(() => {
        if (active) setIsAdmin(false);
      });
    return () => {
      active = false;
    };
  }, [desktopApi]);

  const applyEeroSyncResult = useCallback((res: EeroSyncResult) => {
    if (res.status) {
      setEeroStatus(res.status);
    }
    if (res.ok) {
      eeroResultRef.current = res;
      setEeroNodes(Array.isArray(res.eeroNodes) ? res.eeroNodes : []);
      setEeroError(null);
      setDevices((prev) =>
        mergeEeroDevicesIntoLan(prev, res, deviceMetaRef.current, res.syncedAt || Date.now())
      );
    } else if (res.sessionExpired) {
      eeroResultRef.current = null;
      setEeroNodes([]);
      setEeroError(res.error || 'eero session expired. Sign in again.');
    } else if (res.error) {
      setEeroError(res.error);
    }
  }, []);

  const syncEeroNow = useCallback(async (): Promise<EeroSyncResult> => {
    if (!desktopApi) {
      return { ok: false, error: 'eero sync is available in the Windows desktop app.' };
    }
    setEeroSyncing(true);
    try {
      const res = await desktopApi.eeroSyncDevices();
      applyEeroSyncResult(res);
      return res;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to sync with eero Cloud.';
      setEeroError(msg);
      return { ok: false, error: msg };
    } finally {
      setEeroSyncing(false);
    }
  }, [desktopApi, applyEeroSyncResult]);

  const startEeroLogin = useCallback(
    async (identifier: string): Promise<EeroSyncResult> => {
      if (!desktopApi) {
        return { ok: false, error: 'eero sync is available in the Windows desktop app.' };
      }
      setEeroError(null);
      const res = await desktopApi.eeroStartLogin(identifier);
      if (res.status) setEeroStatus(res.status);
      if (!res.ok && res.error) setEeroError(res.error);
      return res;
    },
    [desktopApi]
  );

  const verifyEeroLogin = useCallback(
    async (code: string): Promise<EeroSyncResult> => {
      if (!desktopApi) {
        return { ok: false, error: 'eero sync is available in the Windows desktop app.' };
      }
      setEeroSyncing(true);
      setEeroError(null);
      try {
        const res = await desktopApi.eeroVerifyLogin(code);
        applyEeroSyncResult(res);
        return res;
      } finally {
        setEeroSyncing(false);
      }
    },
    [desktopApi, applyEeroSyncResult]
  );

  const disconnectEero = useCallback(async () => {
    if (!desktopApi) return;
    const res = await desktopApi.eeroDisconnect();
    eeroResultRef.current = null;
    setEeroNodes([]);
    setEeroError(null);
    if (res.status) {
      setEeroStatus(res.status);
    }
  }, [desktopApi]);

  const clearEeroError = useCallback(() => {
    setEeroError(null);
  }, []);

  // Load saved eero DPAPI status on startup and refresh every 45s while connected
  useEffect(() => {
    if (!desktopApi) return;
    let active = true;
    desktopApi
      .eeroGetStatus()
      .then((status) => {
        if (!active) return;
        setEeroStatus(status);
        if (status.connected) {
          syncEeroNow();
        }
      })
      .catch(() => {});

    const interval = window.setInterval(() => {
      if (!active || isSnoozedRef.current) return;
      if (eeroResultRef.current?.ok) {
        syncEeroNow();
      }
    }, 45_000);

    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [desktopApi, syncEeroNow]);

  useEffect(() => {
    threatPolicyRef.current = threatPolicy;
    try {
      localStorage.setItem(THREAT_POLICY_KEY, JSON.stringify(threatPolicy));
    } catch {
      // ignore
    }
  }, [threatPolicy]);

  useEffect(() => {
    isSnoozedRef.current = isSnoozed;
  }, [isSnoozed]);

  const trustedAppsRef = useRef<Set<string>>(loadTrustedApps());
  const deviceMetaRef = useRef<Record<string, PersistedDeviceMeta>>(loadDeviceMeta());

  const [apps, setApps] = useState<NetworkApp[]>(() => {
    if (isWindowsDesktop) return [];
    const initial = createInitialApps();
    const blockedSet = new Set(persisted.current?.blockedAppIds ?? []);
    const trustedSet = trustedAppsRef.current;
    return initial.map((app) => {
      const isTrusted =
        trustedSet.has(app.id) ||
        trustedSet.has(getTrustedAppKey(app.path, app.binaryName));
      let next = app;
      if (isTrusted) {
        next = {
          ...next,
          userTrusted: true,
          riskLevel: 'safe',
          riskReason: undefined,
        };
      }
      if (blockedSet.has(app.id)) {
        next = { ...next, firewallState: 'blocked', inBps: 0, outBps: 0, activeConnections: 0 };
      }
      return next;
    });
  });

  const [alerts, setAlerts] = useState<SecurityAlert[]>(() =>
    loadPersistedAlerts(alertRetentionDays, isWindowsDesktop)
  );
  const [devices, setDevices] = useState<NetworkDevice[]>(() => {
    if (isWindowsDesktop) return [];
    const saved = deviceMetaRef.current;
    return createInitialDevices().map((dev) => {
      const meta = saved[getDeviceMetaKey(dev.mac, dev.ip, dev.id)];
      if (!meta) return dev;
      return {
        ...dev,
        name: meta.name || dev.name,
        type: meta.type || dev.type,
        connectionType: meta.connectionType || dev.connectionType,
        connectionConfidence: meta.connectionType ? 'manual' : dev.connectionConfidence,
        trusted: typeof meta.trusted === 'boolean' ? meta.trusted : dev.trusted,
        isCustomNamed: Boolean(meta.name) || dev.isCustomNamed,
      };
    });
  });
  const [customRules, setCustomRules] = useState<CustomFirewallRule[]>(() =>
    isWindowsDesktop
      ? persisted.current?.customRules ?? []
      : persisted.current?.customRules ?? createInitialCustomRules()
  );

  const [history, setHistory] = useState<TrafficPoint[]>(() =>
    isWindowsDesktop ? [] : buildInitialHistory(apps, alerts)
  );

  const initialFrameBundle = useRef(
    isWindowsDesktop ? { frames: [] as CapturedFrame[], nextNo: 1 } : buildInitialFrames(apps)
  );
  const frameCounterRef = useRef(initialFrameBundle.current.nextNo);
  const dnsCounterRef = useRef(50);

  const [capturedFrames, setCapturedFrames] = useState<CapturedFrame[]>(
    () => initialFrameBundle.current.frames
  );
  const [dnsQueries, setDnsQueries] = useState<DnsQueryRecord[]>(() =>
    isWindowsDesktop ? [] : buildInitialDns(apps)
  );

  const pendingMarkersRef = useRef<TrafficEventMarker[]>([]);
  const firewallModeRef = useRef(firewallMode);
  const customRulesRef = useRef(customRules);
  const tickCountRef = useRef(0);
  const historyRef = useRef(history);
  const capturedFramesRef = useRef(capturedFrames);
  const appsRef = useRef(apps);
  const devicesRef = useRef(devices);
  const dnsRef = useRef(dnsQueries);
  const winPollBusyRef = useRef(false);
  const winFirstPollDoneRef = useRef(false);
  const seenWinAppsRef = useRef<Set<string>>(loadSeenWindowsApps());

  useEffect(() => {
    appsRef.current = apps;
  }, [apps]);

  useEffect(() => {
    devicesRef.current = devices;
  }, [devices]);

  useEffect(() => {
    dnsRef.current = dnsQueries;
  }, [dnsQueries]);

  useEffect(() => {
    historyRef.current = history;
  }, [history]);

  useEffect(() => {
    capturedFramesRef.current = capturedFrames;
  }, [capturedFrames]);

  const setIsPaused = useCallback(
    (updater: boolean | ((prev: boolean) => boolean)) => {
      setIsPausedState((prev) => {
        const next = typeof updater === 'function' ? updater(prev) : updater;
        if (next === prev) return prev;
        if (next) {
          setPausedAt(Date.now());
          setPausedHistorySnapshot([...historyRef.current]);
          setPausedFramesSnapshot([...capturedFramesRef.current]);
        } else {
          setPausedAt(null);
          setPausedHistorySnapshot(null);
          setPausedFramesSnapshot(null);
        }
        return next;
      });
    },
    []
  );

  useEffect(() => {
    firewallModeRef.current = firewallMode;
  }, [firewallMode]);

  useEffect(() => {
    customRulesRef.current = customRules;
  }, [customRules]);

  // Persist firewall settings
  useEffect(() => {
    try {
      const blockedAppIds = apps
        .filter((a) => a.firewallState === 'blocked')
        .map((a) => a.id);
      const state: PersistedFirewallState = {
        firewallMode,
        blockedAppIds,
        customRules,
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Ignore storage quota errors
    }
  }, [firewallMode, apps, customRules]);

  // Persist alert log & retention window
  useEffect(() => {
    try {
      localStorage.setItem(ALERTS_STORAGE_KEY, JSON.stringify(alerts));
    } catch {
      // Ignore storage quota errors
    }
  }, [alerts]);

  useEffect(() => {
    try {
      localStorage.setItem(ALERT_RETENTION_KEY, String(alertRetentionDays));
    } catch {
      // Ignore
    }
  }, [alertRetentionDays]);

  // Persist snooze state & run countdown timer for timed snoozes
  useEffect(() => {
    try {
      if (snoozeUntil === null) {
        localStorage.removeItem(SNOOZE_STORAGE_KEY);
      } else {
        localStorage.setItem(SNOOZE_STORAGE_KEY, String(snoozeUntil));
      }
    } catch {
      // Ignore
    }

    if (snoozeUntil === null || snoozeUntil === -1) {
      setSnoozeRemainingSec(null);
      return;
    }

    const updateRemaining = () => {
      const rem = Math.ceil((snoozeUntil - Date.now()) / 1000);
      if (rem <= 0) {
        setSnoozeUntil(null);
        setSnoozeRemainingSec(null);
      } else {
        setSnoozeRemainingSec(rem);
      }
    };

    updateRemaining();
    const id = window.setInterval(updateRemaining, 1000);
    return () => window.clearInterval(id);
  }, [snoozeUntil]);

  // Live Windows 11 Electron telemetry polling loop (uses built-in PowerShell/netsh bridge)
  useEffect(() => {
    if (!desktopApi || isSnoozed) return;
    let cancelled = false;

    const runPoll = async () => {
      if (winPollBusyRef.current || cancelled) return;
      winPollBusyRef.current = true;
      try {
        const snapshot = await desktopApi.pollNetworkSnapshot();
        if (cancelled || !snapshot?.supported) return;
        if (snapshot.vpnStatus) {
          setVpnStatus((prev) =>
            prev.active === snapshot.vpnStatus!.active &&
            prev.provider === snapshot.vpnStatus!.provider &&
            prev.adapterName === snapshot.vpnStatus!.adapterName
              ? prev
              : snapshot.vpnStatus!
          );
        }
        const now = snapshot.timestamp || Date.now();
        const merged = mergeWindowsNetworkSnapshot(
          snapshot,
          appsRef.current,
          devicesRef.current,
          dnsRef.current,
          frameCounterRef.current,
          trustedAppsRef.current,
          deviceMetaRef.current
        );
        frameCounterRef.current += merged.frames.length;

        // Replace only when something a reader would notice has changed, so a
        // steady state does not re-render the breakdown every second.
        setByteAccounting((prev) =>
          prev &&
          prev.source === merged.accounting.source &&
          prev.measuredInBps === merged.accounting.measuredInBps &&
          prev.measuredOutBps === merged.accounting.measuredOutBps &&
          prev.protocolInBps === merged.accounting.protocolInBps &&
          prev.protocolOutBps === merged.accounting.protocolOutBps &&
          prev.totalInBps === merged.accounting.totalInBps &&
          prev.totalOutBps === merged.accounting.totalOutBps &&
          prev.lost === merged.accounting.lost &&
          prev.rowsTruncated === merged.accounting.rowsTruncated &&
          prev.reason === merged.accounting.reason
            ? prev
            : merged.accounting
        );

        setPacketCounters((prev) => {
          const next = {
            packetsInPerSec: Math.max(0, Number(snapshot.packetsInPerSec) || 0),
            packetsOutPerSec: Math.max(0, Number(snapshot.packetsOutPerSec) || 0),
            packetDrops: Math.max(0, Number(snapshot.packetDrops) || 0),
          };
          return prev &&
            prev.packetsInPerSec === next.packetsInPerSec &&
            prev.packetsOutPerSec === next.packetsOutPerSec &&
            prev.packetDrops === next.packetDrops
            ? prev
            : next;
        });

        const perAppIn: Record<string, number> = {};
        const perAppOut: Record<string, number> = {};
        for (const a of merged.apps) {
          perAppIn[a.id] = a.inBps;
          perAppOut[a.id] = a.outBps;
        }

        // Seed seen-apps set on first poll so baseline processes do not fire "first network activity"
        const tickKeys: string[] = [];
        for (const app of merged.apps) {
          tickKeys.push(getWindowsAppKey(app.path, app.binaryName));
          tickKeys.push(getTrustedAppKey(app.path, app.binaryName));
        }

        if (!winFirstPollDoneRef.current) {
          for (const k of tickKeys) {
            seenWinAppsRef.current.add(k);
          }
          if (desktopApi.seenAppsTouch) {
            desktopApi.seenAppsTouch(tickKeys, now, true).catch(() => {});
          } else {
            persistSeenWindowsApps(seenWinAppsRef.current);
          }
          winFirstPollDoneRef.current = true;
        } else {
          const policy = threatPolicyRef.current;
          // Use main-process seenAppsTouch().added as the cross-window authority for "genuinely new"
          // so multiple renderers (main + Focus widgets) never independently alert on the same app.
          let addedByMain: Set<string> | null = null;
          if (desktopApi.seenAppsTouch && tickKeys.length > 0) {
            try {
              const touchRes = await desktopApi.seenAppsTouch(tickKeys, now, false);
              if (cancelled) return;
              addedByMain = new Set(Array.isArray(touchRes?.added) ? touchRes.added : []);
            } catch {
              addedByMain = null;
            }
          }

          let fallbackChanged = false;
          const genuinelyNewApps = merged.newApps.filter((app) => {
            const key = getWindowsAppKey(app.path, app.binaryName);
            const trustKey = getTrustedAppKey(app.path, app.binaryName);
            const alreadySeenLocal =
              seenWinAppsRef.current.has(key) || seenWinAppsRef.current.has(trustKey);

            // Always keep per-window ref warm as a fast-path cache
            seenWinAppsRef.current.add(key);
            seenWinAppsRef.current.add(trustKey);

            let isGenuinelyNew: boolean;
            if (addedByMain !== null) {
              // Authoritative main-process check: both exact key and normalized trustKey must be newly added
              isGenuinelyNew = !alreadySeenLocal && addedByMain.has(key) && addedByMain.has(trustKey);
            } else {
              if (!alreadySeenLocal) fallbackChanged = true;
              isGenuinelyNew = !alreadySeenLocal;
            }

            if (!isGenuinelyNew) return false;
            // Never alert on GlassShark's own binary
            if (app.binaryName.toLowerCase() === 'glassshark.exe') return false;
            // Suppress routine "first network activity" alerts for user-trusted or built-in Windows core apps unless suspicious
            if (
              app.riskLevel !== 'suspicious' &&
              (app.userTrusted ||
                trustedAppsRef.current.has(trustKey) ||
                trustedAppsRef.current.has(key) ||
                isWindowsCoreSystemBinary(app.binaryName, app.path))
            ) {
              return false;
            }
            return true;
          });

          if (addedByMain === null && fallbackChanged) {
            persistSeenWindowsApps(seenWinAppsRef.current);
          }

          for (const app of genuinelyNewApps.slice(0, 3)) {
            const leadHost = app.hosts[0];
            const isTier1 = app.riskLevel === 'suspicious';
            const alertId = `win-al-${now}-${app.id}`;
            let autoBlocked = false;

            if (isTier1 && policy.autoBlockHighConfidence && app.path && !app.path.includes('(Protected')) {
              const ruleId = buildWindowsRuleId(app);
              desktopApi
                .blockApp(ruleId, app.path)
                .then((r) => {
                  if (!r.ok && r.error) setDesktopError(r.error);
                })
                .catch(() => {});
              app.firewallState = 'blocked';
              app.inBps = 0;
              app.outBps = 0;
              autoBlocked = true;
            }

            pendingMarkersRef.current.push({
              id: `win-mk-${now}-${app.id}`,
              timestamp: now,
              title: autoBlocked
                ? `Auto-Blocked: ${app.binaryName}`
                : `${app.binaryName} first network activity`,
              severity: isTier1 ? 'critical' : 'info',
              alertId,
              appId: app.id,
              appName: app.name,
            });

            const newAlert: SecurityAlert = {
              id: alertId,
              timestamp: now,
              severity: isTier1 ? 'critical' : app.riskLevel === 'elevated' ? 'warning' : 'info',
              type: isTier1 ? 'Suspicious Connection' : 'First Network Activity',
              title: isTier1
                ? `${autoBlocked ? '[Auto-Blocked] ' : ''}Suspicious outbound socket from ${app.binaryName}`
                : `${app.name} (${app.binaryName}) connected for the first time`,
              description:
                app.riskReason ||
                `Live Windows 11 socket opened to ${leadHost?.hostname || leadHost?.ip || 'remote endpoint'}:${leadHost?.port || 443}.`,
              appId: app.id,
              appName: app.name,
              processPath: app.path,
              processSnapshot: {
                binaryName: app.binaryName,
                path: app.path,
                publisher: app.publisher,
                signed: Boolean(app.signed),
                pid: app.pid,
                category: app.category,
                riskLevel: app.riskLevel,
                firewallState: app.firewallState,
                capturedAt: now,
              },
              remoteIp: leadHost?.ip,
              remoteHost: leadHost?.hostname,
              remotePort: leadHost?.port,
              country: leadHost?.country,
              protocol: leadHost?.protocol,
              acknowledged: false,
            };
            setAlerts((prev) => deduplicateRoutineAlerts([newAlert, ...prev]).slice(0, 200));

            if (isTier1 && policy.showThreatPopups && !isSnoozedRef.current) {
              setThreatPopups((prev) =>
                [
                  {
                    id: `win-pop-${now}-${app.id}`,
                    timestamp: now,
                    tier: 'high-confidence' as const,
                    actionTaken: autoBlocked ? ('auto-blocked' as const) : ('alerted-allowed' as const),
                    alertId,
                    appId: app.id,
                    appName: app.name,
                    binaryName: app.binaryName,
                    processPath: app.path,
                    remoteIp: leadHost?.ip || 'Unknown',
                    remoteHost: leadHost?.hostname || leadHost?.ip || 'Unknown',
                    remotePort: leadHost?.port || 0,
                    country: leadHost?.country || 'Internet',
                    protocol: leadHost?.protocol || 'TCP',
                    alertType: 'Suspicious Connection' as const,
                    title: newAlert.title,
                    reason: newAlert.description,
                    tierRationale:
                      'Tier 1 protection detected an unsigned executable in a temporary folder or a high-risk remote port.',
                  },
                  ...prev,
                ].slice(0, 5)
              );
            }
          }

          for (const dev of merged.newDevices.slice(0, 2)) {
            const alertId = `win-lan-${now}-${dev.id}`;
            pendingMarkersRef.current.push({
              id: `win-mklan-${now}-${dev.id}`,
              timestamp: now,
              title: `New LAN device: ${dev.ip}`,
              severity: 'warning',
              alertId,
            });
            setAlerts((prev) =>
              [
                {
                  id: alertId,
                  timestamp: now,
                  severity: 'warning' as const,
                  type: 'New LAN Device' as const,
                  title: `New local network device detected (${dev.ip})`,
                  description: `Windows ARP table detected ${dev.mac} on your local subnet.`,
                  remoteIp: dev.ip,
                  acknowledged: false,
                },
                ...prev,
              ].slice(0, 200)
            );
          }
        }

        const markers = pendingMarkersRef.current.splice(0, pendingMarkersRef.current.length);
        setApps(merged.apps);
        setDevices(
          eeroResultRef.current?.ok
            ? mergeEeroDevicesIntoLan(
                merged.devices,
                eeroResultRef.current,
                deviceMetaRef.current,
                now
              )
            : merged.devices
        );
        setDnsQueries(merged.dnsQueries);
        if (merged.frames.length > 0) {
          setCapturedFrames((prev) =>
            [...merged.frames, ...prev].slice(0, MAX_CAPTURED_FRAMES)
          );
        }
        setHistory((prev) => {
          const nextPt: TrafficPoint = {
            timestamp: now,
            totalInBps: merged.totalInBps,
            totalOutBps: merged.totalOutBps,
            perAppIn,
            perAppOut,
            markers,
          };
          return compactTrafficHistory([...prev, nextPt], now);
        });
      } catch (err) {
        if (!cancelled) {
          setDesktopError(
            err instanceof Error ? err.message : 'Unable to read Windows network telemetry.'
          );
        }
      } finally {
        winPollBusyRef.current = false;
      }
    };

    let timer: number | null = null;
    const initSeenAppsAndStart = async () => {
      // Load persisted main-process seen-apps store + run one-time localStorage migration BEFORE first poll
      if (desktopApi.seenAppsLoad) {
        try {
          const loaded = await desktopApi.seenAppsLoad();
          if (cancelled) return;
          if (loaded && Array.isArray(loaded.keys)) {
            for (const k of loaded.keys) {
              seenWinAppsRef.current.add(k);
            }
          }
          // One-time migration from legacy localStorage array -> main-process seen-apps.json
          try {
            const legacyRaw = localStorage.getItem(SEEN_WIN_APPS_KEY);
            if (legacyRaw) {
              const parsed = JSON.parse(legacyRaw);
              if (Array.isArray(parsed) && parsed.length > 0) {
                const validKeys = parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0);
                for (const k of validKeys) seenWinAppsRef.current.add(k);
                if (validKeys.length > 0 && desktopApi.seenAppsTouch) {
                  await desktopApi.seenAppsTouch(validKeys, Date.now(), true);
                }
              }
              localStorage.removeItem(SEEN_WIN_APPS_KEY);
            }
          } catch {
            // ignore migration storage errors
          }
        } catch {
          // ignore IPC load error
        }
      }
      if (cancelled) return;
      runPoll();
      timer = window.setInterval(runPoll, 1200);
    };

    initSeenAppsAndStart();
    return () => {
      cancelled = true;
      if (timer !== null) window.clearInterval(timer);
    };
  }, [desktopApi, isSnoozed]);

  // Real-time 1-second web-preview telemetry loop (disabled when running on Windows 11 Electron)
  useEffect(() => {
    if (isWindowsDesktop || isSnoozed) return;

    const timer = window.setInterval(() => {
      tickCountRef.current += 1;
      const t = tickCountRef.current;
      const now = Date.now();
      const mode = firewallModeRef.current;
      const activeRules = customRulesRef.current;

      setApps((prevApps) => {
        const perAppIn: Record<string, number> = {};
        const perAppOut: Record<string, number> = {};
        let totalInBps = 0;
        let totalOutBps = 0;
        const ruleHitIncrements: Record<string, number> = {};
        const tickFrames: CapturedFrame[] = [];
        const tickDns: DnsQueryRecord[] = [];

        const updatedApps = prevApps.map((app, idx) => {
          const isAppBlocked = mode === 'block-all' || app.firewallState !== 'allowed';

          if (isAppBlocked) {
            perAppIn[app.id] = 0;
            perAppOut[app.id] = 0;
            // Occasionally log a dropped retry frame for blocked suspicious apps
            if (app.hosts[0] && (t + idx) % 4 === 0) {
              tickFrames.push(
                buildFrameFromHost(frameCounterRef.current++, now, app, app.hosts[0], true)
              );
            }
            return {
              ...app,
              inBps: 0,
              outBps: 0,
              activeConnections: 0,
              hosts: app.hosts.map((h) => ({ ...h, inBps: 0, outBps: 0 })),
            };
          }

          const oscillation =
            0.7 +
            0.35 * Math.sin(t * 0.25 + idx * 1.4) +
            (Math.random() - 0.5) * 0.36;
          const burst =
            Math.random() <
            (app.category === 'Browser' || app.category === 'Development' ? 0.1 : 0.04)
              ? 1.7 + Math.random() * 0.9
              : 1;

          let appIn = 0;
          let appOut = 0;
          let activeHostCount = 0;

          const updatedHosts = app.hosts.map((host) => {
            // Check custom firewall block rules
            const matchedBlockRule = activeRules.find((r) => {
              if (r.action !== 'block') return false;
              const target = r.target.trim().toLowerCase();
              if (r.targetType === 'ip') {
                return (
                  host.ip.toLowerCase() === target ||
                  host.ip.startsWith(target.replace(/\/\d+$/, '').replace(/\.0$/, '.'))
                );
              }
              if (r.targetType === 'domain') {
                return host.hostname.toLowerCase().includes(target);
              }
              if (r.targetType === 'port') {
                return String(host.port) === target;
              }
              return false;
            });

            if (host.blocked || matchedBlockRule) {
              if (matchedBlockRule) {
                ruleHitIncrements[matchedBlockRule.id] =
                  (ruleHitIncrements[matchedBlockRule.id] ?? 0) + 1;
              }
              if ((t + idx) % 3 === 0) {
                tickFrames.push(
                  buildFrameFromHost(frameCounterRef.current++, now, app, host, true)
                );
              }
              return { ...host, inBps: 0, outBps: 0 };
            }

            activeHostCount += 1;
            const share = 1 / Math.max(1, app.hosts.length);
            const hIn = Math.max(
              0,
              Math.round(app.baselineInBps * share * Math.max(0.15, oscillation) * burst)
            );
            const hOut = Math.max(
              0,
              Math.round(
                app.baselineOutBps *
                  share *
                  Math.max(0.15, 0.8 + (Math.random() - 0.5) * 0.45) *
                  (app.riskLevel === 'suspicious' ? 1.15 : 1)
              )
            );

            appIn += hIn;
            appOut += hOut;
            return {
              ...host,
              inBps: hIn,
              outBps: hOut,
              inBytes: host.inBytes + hIn,
              outBytes: host.outBytes + hOut,
              totalBytes: host.totalBytes + hIn + hOut,
              lastActive: now,
            };
          });

          perAppIn[app.id] = appIn;
          perAppOut[app.id] = appOut;
          totalInBps += appIn;
          totalOutBps += appOut;

          // Emit 2-3 realistic frames per tick across active apps
          const activeHost = updatedHosts.find((h) => !h.blocked && h.inBps + h.outBps > 0);
          if (activeHost && ((t + idx) % 3 === 0 || app.riskLevel !== 'safe')) {
            tickFrames.push(
              buildFrameFromHost(frameCounterRef.current++, now, app, activeHost, false)
            );
          }
          if (activeHost && (t + idx * 3) % 7 === 0) {
            tickDns.push(
              buildDnsFromHost(dnsCounterRef.current++, now, app, activeHost, false)
            );
          }

          return {
            ...app,
            inBps: appIn,
            outBps: appOut,
            totalInBytes: app.totalInBytes + appIn,
            totalOutBytes: app.totalOutBytes + appOut,
            activeConnections:
              activeHostCount === 0
                ? 0
                : Math.max(activeHostCount, Math.round(activeHostCount * 2 + Math.random() * 2)),
            lastSeen: now,
            hosts: updatedHosts,
          };
        });

        const markers = pendingMarkersRef.current.splice(0, pendingMarkersRef.current.length);
        const point: TrafficPoint = {
          timestamp: now,
          totalInBps,
          totalOutBps,
          perAppIn,
          perAppOut,
          markers,
        };

        setHistory((prev) => compactTrafficHistory([...prev, point], now));

        if (tickFrames.length > 0) {
          setCapturedFrames((prev) => {
            const next = [...tickFrames.reverse(), ...prev];
            return next.length > MAX_CAPTURED_FRAMES
              ? next.slice(0, MAX_CAPTURED_FRAMES)
              : next;
          });
        }

        if (tickDns.length > 0) {
          setDnsQueries((prev) => {
            const next = [...tickDns.reverse(), ...prev];
            return next.length > MAX_DNS_RECORDS ? next.slice(0, MAX_DNS_RECORDS) : next;
          });
        }

        // Update LAN devices live bandwidth & destinations every tick
        setDevices((prevDevices) =>
          prevDevices.map((dev, dIdx) => {
            if (dev.blocked || !dev.online) {
              const nextHistory = [...dev.historyBps.slice(1), 0];
              return {
                ...dev,
                inBps: 0,
                outBps: 0,
                historyBps: nextHistory,
                activeDestinations: dev.activeDestinations.map((dst) => ({
                  ...dst,
                  inBps: 0,
                  outBps: 0,
                })),
              };
            }

            // Mirror real host telemetry onto Workstation-Alpha (This Host)
            if (dev.type === 'Workstation') {
              const hostDestinations = updatedApps
                .filter((a) => a.firewallState === 'allowed' && a.hosts.length > 0)
                .slice(0, 6)
                .map((a) => {
                  const h = a.hosts[0];
                  return {
                    id: `ld-host-${h.id}`,
                    domain: h.hostname,
                    ip: h.ip,
                    country: h.country,
                    countryCode: h.countryCode,
                    category: (a.riskLevel !== 'safe'
                      ? 'Unknown'
                      : a.category === 'Media'
                        ? 'Streaming'
                        : a.category === 'Cloud Sync'
                          ? 'Cloud Backup'
                          : 'Web & API') as NetworkDevice['activeDestinations'][number]['category'],
                    port: h.port,
                    protocol: h.protocol,
                    inBps: h.inBps,
                    outBps: h.outBps,
                    baselineInBps: a.baselineInBps,
                    baselineOutBps: a.baselineOutBps,
                    totalBytes: h.totalBytes,
                    suspicious: h.suspicious || a.riskLevel !== 'safe',
                    blocked: h.blocked,
                  };
                });

              const totalHostBps = totalInBps + totalOutBps;
              return {
                ...dev,
                inBps: totalInBps,
                outBps: totalOutBps,
                totalInBytes: dev.totalInBytes + totalInBps,
                totalOutBytes: dev.totalOutBytes + totalOutBps,
                lastSeen: now,
                historyBps: [...dev.historyBps.slice(1), totalHostBps],
                activeDestinations: hostDestinations,
              };
            }

            let devIn = 0;
            let devOut = 0;
            const wave =
              0.74 +
              0.32 * Math.sin(t * 0.22 + dIdx * 1.9) +
              (Math.random() - 0.5) * 0.28;
            const spike =
              dev.type === 'Media' && (t + dIdx) % 9 === 0
                ? 1.55
                : (t + dIdx) % 14 === 0
                  ? 1.35
                  : 1;

            const updatedDestinations = dev.activeDestinations.map((dst) => {
              const matchedRule = activeRules.find((r) => {
                if (r.action !== 'block') return false;
                const tgt = r.target.trim().toLowerCase();
                if (r.targetType === 'ip') return dst.ip.toLowerCase() === tgt;
                if (r.targetType === 'domain') return dst.domain.toLowerCase().includes(tgt);
                return false;
              });

              if (dst.blocked || matchedRule) {
                return { ...dst, inBps: 0, outBps: 0 };
              }
              const dIn = Math.max(
                0,
                Math.round(dst.baselineInBps * Math.max(0.2, wave) * spike)
              );
              const dOut = Math.max(
                0,
                Math.round(
                  dst.baselineOutBps *
                    Math.max(0.2, 0.8 + 0.26 * Math.cos(t * 0.19 + dIdx))
                )
              );
              devIn += dIn;
              devOut += dOut;
              return {
                ...dst,
                inBps: dIn,
                outBps: dOut,
                totalBytes: dst.totalBytes + dIn + dOut,
              };
            });

            return {
              ...dev,
              inBps: devIn,
              outBps: devOut,
              totalInBytes: dev.totalInBytes + devIn,
              totalOutBytes: dev.totalOutBytes + devOut,
              lastSeen: now,
              historyBps: [...dev.historyBps.slice(1), devIn + devOut],
              activeDestinations: updatedDestinations,
            };
          })
        );

        if (Object.keys(ruleHitIncrements).length > 0) {
          setCustomRules((prevRules) =>
            prevRules.map((r) =>
              ruleHitIncrements[r.id]
                ? { ...r, hits: r.hits + ruleHitIncrements[r.id] }
                : r
            )
          );
        }

        return updatedApps;
      });
    }, 1000);

    return () => window.clearInterval(timer);
  }, [isWindowsDesktop, isSnoozed]);

  const snoozeMonitoring = useCallback((minutes: number | null) => {
    if (minutes === null) {
      setSnoozeUntil(-1);
      setSnoozeRemainingSec(null);
    } else {
      const target = Date.now() + minutes * 60_000;
      setSnoozeUntil(target);
      setSnoozeRemainingSec(minutes * 60);
    }
  }, []);

  const resumeFromSnooze = useCallback(() => {
    setSnoozeUntil(null);
    setSnoozeRemainingSec(null);
  }, []);

  const setAlertRetentionDays = useCallback((days: AlertRetentionDays) => {
    setAlertRetentionDaysState(days);
    setAlerts((prev) => pruneAlertsByRetention(prev, days));
  }, []);

  const setFirewallMode = useCallback((mode: FirewallMode) => {
    setFirewallModeState(mode);
    const now = Date.now();
    const modeLabel =
      mode === 'block-all'
        ? 'Internet paused — outbound PC traffic on hold'
        : 'Click to Block mode active';

    pendingMarkersRef.current.push({
      id: `mk-mode-${now}`,
      timestamp: now,
      title: modeLabel,
      severity: mode === 'block-all' ? 'warning' : 'info',
    });

    if (desktopApi) {
      desktopApi
        .setLockdownMode(mode === 'block-all')
        .then((res) => {
          if (!res.ok && res.error) setDesktopError(res.error);
          else setDesktopError(null);
        })
        .catch((err) => {
          setDesktopError(
            err instanceof Error
              ? err.message
              : 'Administrator privileges are required to pause or resume Windows Defender Firewall internet access.'
          );
        });
    }

    if (mode === 'block-all') {
      setApps((prev) =>
        prev.map((a) => ({
          ...a,
          inBps: 0,
          outBps: 0,
          activeConnections: 0,
          hosts: a.hosts.map((h) => ({ ...h, inBps: 0, outBps: 0 })),
        }))
      );
    }
  }, [desktopApi]);

  const setAppFirewallState = useCallback(
    (appId: string, nextState: 'allowed' | 'blocked') => {
      const now = Date.now();
      let targetApp: NetworkApp | undefined;

      setApps((prev) =>
        prev.map((app) => {
          if (app.id !== appId) return app;
          targetApp = app;
          if (nextState === 'blocked') {
            return {
              ...app,
              firewallState: 'blocked',
              inBps: 0,
              outBps: 0,
              activeConnections: 0,
              hosts: app.hosts.map((h) => ({ ...h, inBps: 0, outBps: 0 })),
            };
          }
          return {
            ...app,
            firewallState: 'allowed',
          };
        })
      );

      if (targetApp) {
        if (desktopApi) {
          const ruleId = buildWindowsRuleId(targetApp);
          const fwOp =
            nextState === 'blocked'
              ? desktopApi.blockApp(ruleId, targetApp.path)
              : desktopApi.unblockApp(ruleId);
          fwOp
            .then((res) => {
              if (!res.ok && res.error) setDesktopError(res.error);
              else setDesktopError(null);
            })
            .catch((err) => {
              setDesktopError(
                err instanceof Error
                  ? err.message
                  : 'Run GlassShark as Administrator to enforce Windows Defender Firewall rules.'
              );
            });
        }

        const appName = targetApp.name;
        const appPath = targetApp.path;
        const primaryHost = targetApp.hosts[0];
        pendingMarkersRef.current.push({
          id: `mk-fw-${now}-${appId}`,
          timestamp: now,
          title: nextState === 'blocked' ? `Blocked ${appName}` : `Allowed ${appName}`,
          severity: 'info',
          appId,
          appName,
        });

        if (nextState === 'blocked') {
          setAlerts((prev) => [
            {
              id: `al-fw-${now}`,
              timestamp: now,
              severity: 'info',
              type: 'Firewall Blocked',
              title: `Firewall blocked all network traffic for ${appName}`,
              description: `All active sockets for ${targetApp!.binaryName} were terminated and outbound/inbound traffic is now dropped.`,
              appId,
              appName,
              processPath: appPath,
              remoteIp: primaryHost?.ip,
              remoteHost: primaryHost?.hostname,
              remotePort: primaryHost?.port,
              country: primaryHost?.country,
              protocol: primaryHost?.protocol,
              acknowledged: true,
            },
            ...prev,
          ]);
        }
      }
    },
    [desktopApi]
  );

  const toggleAppBlock = useCallback(
    (appId: string) => {
      const app = apps.find((a) => a.id === appId);
      if (!app) return;
      const next = app.firewallState === 'blocked' ? 'allowed' : 'blocked';
      setAppFirewallState(appId, next);
    },
    [apps, setAppFirewallState]
  );

  const toggleHostBlock = useCallback((appId: string, hostId: string) => {
    const now = Date.now();
    let blockedHostInfo: {
      ip: string;
      hostname: string;
      appName: string;
      nowBlocked: boolean;
    } | null = null;

    setApps((prev) =>
      prev.map((app) => {
        if (app.id !== appId) return app;
        return {
          ...app,
          hosts: app.hosts.map((h) => {
            if (h.id !== hostId) return h;
            const nowBlocked = !h.blocked;
            blockedHostInfo = {
              ip: h.ip,
              hostname: h.hostname,
              appName: app.name,
              nowBlocked,
            };
            return {
              ...h,
              blocked: nowBlocked,
              inBps: nowBlocked ? 0 : h.inBps,
              outBps: nowBlocked ? 0 : h.outBps,
            };
          }),
        };
      })
    );

    if (blockedHostInfo) {
      const info = blockedHostInfo as {
        ip: string;
        hostname: string;
        appName: string;
        nowBlocked: boolean;
      };
      if (desktopApi) {
        const hostRuleId = `host_${info.ip.replace(/[^0-9a-z]/gi, '_')}`;
        const op = info.nowBlocked
          ? desktopApi.addCustomRule(hostRuleId, info.ip, 'ip', 'both')
          : desktopApi.removeCustomRule(hostRuleId);
        op.then((res) => {
          if (!res.ok && res.error) setDesktopError(res.error);
          else setDesktopError(null);
        }).catch((err) => {
          setDesktopError(
            err instanceof Error
              ? err.message
              : 'Administrator privileges are required to block remote IPs in Windows Firewall.'
          );
        });
      }
      pendingMarkersRef.current.push({
        id: `mk-host-${now}`,
        timestamp: now,
        title: info.nowBlocked
          ? `Blocked endpoint ${info.ip}`
          : `Unblocked endpoint ${info.ip}`,
        severity: 'info',
        appId,
        appName: info.appName,
      });
    }
  }, [desktopApi]);

  const toggleLanDestinationBlock = useCallback(
    (deviceId: string, destinationId: string) => {
      setDevices((prev) =>
        prev.map((dev) => {
          if (dev.id !== deviceId) return dev;
          return {
            ...dev,
            activeDestinations: dev.activeDestinations.map((dst) =>
              dst.id === destinationId
                ? {
                    ...dst,
                    blocked: !dst.blocked,
                    inBps: !dst.blocked ? 0 : dst.inBps,
                    outBps: !dst.blocked ? 0 : dst.outBps,
                  }
                : dst
            ),
          };
        })
      );
    },
    []
  );

  const blockAllSuspicious = useCallback(() => {
    const now = Date.now();
    const suspiciousIds: string[] = [];
    const suspiciousTargets: NetworkApp[] = [];
    setApps((prev) =>
      prev.map((app) => {
        if (
          (app.riskLevel === 'suspicious' || app.riskLevel === 'elevated') &&
          app.firewallState !== 'blocked'
        ) {
          suspiciousIds.push(app.id);
          suspiciousTargets.push(app);
          return {
            ...app,
            firewallState: 'blocked',
            inBps: 0,
            outBps: 0,
            activeConnections: 0,
            hosts: app.hosts.map((h) => ({ ...h, inBps: 0, outBps: 0 })),
          };
        }
        return app;
      })
    );

    if (desktopApi) {
      for (const app of suspiciousTargets) {
        if (app.path && !app.path.includes('(Protected')) {
          desktopApi.blockApp(buildWindowsRuleId(app), app.path).catch(() => {});
        }
      }
    }

    if (suspiciousIds.length > 0) {
      pendingMarkersRef.current.push({
        id: `mk-bulk-${now}`,
        timestamp: now,
        title: `Blocked ${suspiciousIds.length} suspicious process${suspiciousIds.length > 1 ? 'es' : ''}`,
        severity: 'info',
      });
      setAlerts((prev) => [
        {
          id: `al-bulk-${now}`,
          timestamp: now,
          severity: 'info',
          type: 'Firewall Blocked',
          title: `Quarantined ${suspiciousIds.length} elevated or suspicious processes`,
          description:
            'All flagged unsigned executables have been blocked by the GlassShark host firewall.',
          acknowledged: true,
        },
        ...prev,
      ]);
    }
  }, [desktopApi]);

  const updateThreatPolicy = useCallback((patch: Partial<ThreatProtectionPolicy>) => {
    setThreatPolicyState((prev) => ({ ...prev, ...patch }));
  }, []);

  const dismissThreatPopup = useCallback((popupId: string) => {
    setThreatPopups((prev) => prev.filter((p) => p.id !== popupId));
  }, []);

  const confirmThreatBlock = useCallback((popupId: string, alertId: string) => {
    setAlerts((prev) =>
      prev.map((a) => (a.id === alertId ? { ...a, acknowledged: true } : a))
    );
    setThreatPopups((prev) => prev.filter((p) => p.id !== popupId));
  }, []);

  const overrideAutoBlock = useCallback((popupId: string, appId: string, alertId: string) => {
    const now = Date.now();
    let appLabel = 'Process';
    let targetAppRef: NetworkApp | null = null;
    setApps((prev) =>
      prev.map((app) => {
        if (app.id !== appId) return app;
        appLabel = app.name;
        targetAppRef = app;
        return {
          ...app,
          firewallState: 'allowed',
          inBps: app.baselineInBps,
          outBps: app.baselineOutBps,
          activeConnections: Math.max(1, app.hosts.length),
        };
      })
    );
    if (desktopApi && targetAppRef) {
      desktopApi.unblockApp(buildWindowsRuleId(targetAppRef)).catch(() => {});
    }
    setAlerts((prev) =>
      prev.map((a) =>
        a.id === alertId
          ? {
              ...a,
              acknowledged: true,
              description: `${a.description} Override applied: user manually allowed ${appLabel}.`,
            }
          : a
      )
    );
    pendingMarkersRef.current.push({
      id: `mk-override-${now}`,
      timestamp: now,
      title: `Override: Allowed ${appLabel}`,
      severity: 'info',
      appId,
      appName: appLabel,
    });
    setThreatPopups((prev) => prev.filter((p) => p.id !== popupId));
  }, [desktopApi]);

  const simulateThreat = useCallback(
    (preferredTier?: ThreatTier) => {
      const now = Date.now();
      const pool = preferredTier
        ? THREAT_SCENARIOS.filter((s) => s.tier === preferredTier)
        : THREAT_SCENARIOS;
      const scenario = pool[threatScenarioIdx % pool.length];
      setThreatScenarioIdx((prev) => prev + 1);

      const uniqueId = `${scenario.id}-${now.toString().slice(-4)}`;
      const mode = firewallModeRef.current;
      const policy = threatPolicyRef.current;

      // Tiered #8 decision engine:
      // - Block All mode always drops everything.
      // - Tier 1 (high-confidence) auto-blocks if policy.autoBlockHighConfidence is enabled.
      // - Tier 2 (behavioral) NEVER silently auto-blocks; either alerts while allowing or holds pending if configured/Ask-to-Connect.
      let initialState: NetworkApp['firewallState'] = 'allowed';
      let actionTaken: ThreatIntervention['actionTaken'] = 'alerted-allowed';

      if (mode === 'block-all') {
        initialState = 'blocked';
        actionTaken = 'auto-blocked';
      } else if (scenario.tier === 'high-confidence' && policy.autoBlockHighConfidence) {
        initialState = 'blocked';
        actionTaken = 'auto-blocked';
      } else {
        initialState = 'allowed';
        actionTaken = 'alerted-allowed';
      }

      const threatInBytes = Math.round(
        scenario.outBps * 3 * (scenario.inBps / Math.max(1, scenario.inBps + scenario.outBps))
      );
      const threatHost: RemoteHost = {
        id: `h-${uniqueId}`,
        ip: scenario.remoteIp,
        hostname: scenario.remoteHost,
        country: scenario.country,
        countryCode: scenario.countryCode,
        asn: scenario.asn,
        port: scenario.port,
        protocol: scenario.protocol,
        inBps: initialState === 'allowed' ? scenario.inBps : 0,
        outBps: initialState === 'allowed' ? scenario.outBps : 0,
        // Split by this scenario's own rates, so the two columns stay
        // consistent with the traffic it claims to be making.
        inBytes: initialState === 'allowed' ? threatInBytes : 0,
        outBytes: initialState === 'allowed' ? scenario.outBps * 3 - threatInBytes : 0,
        totalBytes: initialState === 'allowed' ? scenario.outBps * 3 : 0,
        suspicious: scenario.tier === 'high-confidence',
        lastActive: now,
      };

      const newApp: NetworkApp = {
        id: uniqueId,
        name: scenario.name,
        binaryName: scenario.binaryName,
        path: scenario.path,
        publisher: scenario.publisher,
        signed: scenario.signed,
        sha256: `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852${now.toString().slice(-4)}`,
        category: scenario.category,
        pid: 15000 + Math.floor(Math.random() * 9000),
        firewallState: initialState,
        riskLevel: scenario.tier === 'high-confidence' ? 'suspicious' : 'elevated',
        riskReason: scenario.riskReason,
        inBps: initialState === 'allowed' ? scenario.inBps : 0,
        outBps: initialState === 'allowed' ? scenario.outBps : 0,
        totalInBytes: initialState === 'allowed' ? scenario.inBps * 2 : 0,
        totalOutBytes: initialState === 'allowed' ? scenario.outBps * 3 : 0,
        baselineInBps: scenario.inBps,
        baselineOutBps: scenario.outBps,
        activeConnections: initialState === 'allowed' ? 4 : 0,
        firstSeen: now,
        lastSeen: now,
        color: scenario.tier === 'high-confidence' ? '#EF4444' : '#F59E0B',
        hosts: [threatHost],
      };

      const alertId = `al-threat-${now}`;
      const severity: SecurityAlert['severity'] =
        scenario.tier === 'high-confidence' ? 'critical' : 'warning';

      setApps((prev) => [newApp, ...prev]);
      setCapturedFrames((prev) => [
        buildFrameFromHost(
          frameCounterRef.current++,
          now,
          newApp,
          threatHost,
          initialState !== 'allowed'
        ),
        ...prev.slice(0, MAX_CAPTURED_FRAMES - 1),
      ]);
      setDnsQueries((prev) => [
        buildDnsFromHost(
          dnsCounterRef.current++,
          now,
          newApp,
          threatHost,
          initialState === 'blocked'
        ),
        ...prev.slice(0, MAX_DNS_RECORDS - 1),
      ]);

      pendingMarkersRef.current.push({
        id: `mk-threat-${now}`,
        timestamp: now,
        title:
          actionTaken === 'auto-blocked'
            ? `Auto-Blocked: ${scenario.binaryName} → ${scenario.remoteIp}:${scenario.port}`
            : `${scenario.binaryName} → ${scenario.remoteIp}:${scenario.port}`,
        severity,
        alertId,
        appId: uniqueId,
        appName: scenario.name,
      });

      const outcomeSuffix =
        actionTaken === 'auto-blocked'
          ? ' Automatically blocked by Tier 1 protection (one-click Allow override available).'
          : ' Allowed while flagged (Tier 2 behavioral anomaly—review before blocking).';

      setAlerts((prev) => [
        {
          id: alertId,
          timestamp: now,
          severity,
          type: scenario.alertType,
          title:
            actionTaken === 'auto-blocked'
              ? `[Auto-Blocked] ${scenario.alertTitle}`
              : scenario.alertTitle,
          description: `${scenario.alertDescription}${outcomeSuffix}`,
          appId: uniqueId,
          appName: scenario.name,
          processPath: scenario.path,
          remoteIp: scenario.remoteIp,
          remoteHost: scenario.remoteHost,
          remotePort: scenario.port,
          country: scenario.country,
          protocol: scenario.protocol,
          acknowledged: false,
        },
        ...prev,
      ]);

      if (policy.showThreatPopups && !isSnoozedRef.current) {
        const popup: ThreatIntervention = {
          id: `pop-${now}`,
          timestamp: now,
          tier: scenario.tier,
          actionTaken,
          alertId,
          appId: uniqueId,
          appName: scenario.name,
          binaryName: scenario.binaryName,
          processPath: scenario.path,
          remoteIp: scenario.remoteIp,
          remoteHost: scenario.remoteHost,
          remotePort: scenario.port,
          country: scenario.country,
          protocol: scenario.protocol,
          alertType: scenario.alertType,
          title: scenario.alertTitle,
          reason: scenario.alertDescription,
          tierRationale: scenario.tierRationale,
        };
        setThreatPopups((prev) => [popup, ...prev].slice(0, 5));
      }

      return newApp;
    },
    [threatScenarioIdx]
  );

  const addCustomRule = useCallback(
    (rule: Omit<CustomFirewallRule, 'id' | 'createdAt' | 'hits'>) => {
      const now = Date.now();
      const newRule: CustomFirewallRule = {
        ...rule,
        id: `rule-${now}`,
        createdAt: now,
        hits: 0,
      };
      setCustomRules((prev) => [newRule, ...prev]);
      if (desktopApi && rule.action === 'block') {
        desktopApi
          .addCustomRule(newRule.id, rule.target, rule.targetType, rule.direction)
          .then((res) => {
            if (!res.ok && res.error) setDesktopError(res.error);
            else setDesktopError(null);
          })
          .catch((err) => {
            setDesktopError(
              err instanceof Error
                ? err.message
                : 'Administrator privileges are required to add Windows Defender Firewall rules.'
            );
          });
      }
      pendingMarkersRef.current.push({
        id: `mk-rule-${now}`,
        timestamp: now,
        title: `Rule added: ${rule.action.toUpperCase()} ${rule.target}`,
        severity: 'info',
      });
    },
    [desktopApi]
  );

  const removeCustomRule = useCallback(
    (ruleId: string) => {
      setCustomRules((prev) => prev.filter((r) => r.id !== ruleId));
      if (desktopApi) {
        desktopApi
          .removeCustomRule(ruleId)
          .then((res) => {
            if (!res.ok && res.error) setDesktopError(res.error);
            else setDesktopError(null);
          })
          .catch((err) => {
            setDesktopError(
              err instanceof Error
                ? err.message
                : 'Unable to remove Windows Defender Firewall rule.'
            );
          });
      }
    },
    [desktopApi]
  );

  const acknowledgeAlert = useCallback((alertId: string) => {
    setAlerts((prev) =>
      prev.map((a) => (a.id === alertId ? { ...a, acknowledged: true } : a))
    );
  }, []);

  const acknowledgeAllAlerts = useCallback(() => {
    setAlerts((prev) => prev.map((a) => ({ ...a, acknowledged: true })));
  }, []);

  const dismissAlert = useCallback((alertId: string) => {
    setAlerts((prev) => prev.filter((a) => a.id !== alertId));
  }, []);

  const scanNetwork = useCallback(() => {
    if (isScanningLan) return;
    setIsScanningLan(true);

    if (desktopApi) {
      desktopApi
        .scanLanNeighbors()
        .then((neighbors) => {
          const now = Date.now();
          const { devices: mergedDevices } = mergeWindowsLanNeighbors(
            neighbors,
            devicesRef.current,
            'This Windows PC',
            appsRef.current.reduce((s, a) => s + a.inBps, 0),
            appsRef.current.reduce((s, a) => s + a.outBps, 0),
            now,
            deviceMetaRef.current
          );
          setDevices(
            eeroResultRef.current?.ok
              ? mergeEeroDevicesIntoLan(
                  mergedDevices,
                  eeroResultRef.current,
                  deviceMetaRef.current,
                  now
                )
              : mergedDevices
          );
          setDesktopError(null);
        })
        .catch((err) => {
          setDesktopError(
            err instanceof Error ? err.message : 'LAN neighbor scan failed on Windows.'
          );
        })
        .finally(() => {
          setIsScanningLan(false);
        });
      return;
    }

    window.setTimeout(() => {
      const now = Date.now();
      setDevices((prev) => {
        const refreshed = prev.map((d) => ({
          ...d,
          lastSeen: now,
          latencyMs:
            d.type === 'Workstation'
              ? 0
              : Math.max(1, d.latencyMs + Math.round((Math.random() - 0.5) * 3)),
        }));
        const hasGuestCam = refreshed.some((d) => d.ip === '192.168.1.163');
        if (!hasGuestCam) {
          const discovered: NetworkDevice = {
            id: `dev-scan-${now}`,
            name: 'Unidentified IP Camera',
            ip: '192.168.1.163',
            mac: '3C:61:05:7D:22:9F',
            vendor: 'Shenzhen Bilian Electronic',
            type: 'IoT',
            connectionType: 'Wi-Fi 5',
            signalDbm: -68,
            online: true,
            trusted: false,
            blocked: false,
            firstSeen: now,
            lastSeen: now,
            latencyMs: 24,
            inBps: 22_000,
            outBps: 480_000,
            baselineInBps: 24_000,
            baselineOutBps: 510_000,
            totalInBytes: 12_400_000,
            totalOutBytes: 392_000_000,
            historyBps: Array.from({ length: 30 }, (_, i) =>
              Math.round(520_000 * (0.8 + 0.25 * Math.sin(i * 0.4)))
            ),
            activeDestinations: [
              {
                id: `ld-cam-${now}`,
                domain: 'p2p-stream-04.smartcam-cloud.cn',
                ip: '119.29.42.188',
                country: 'China',
                countryCode: 'CN',
                category: 'IoT Cloud',
                port: 554,
                protocol: 'TCP',
                inBps: 22_000,
                outBps: 480_000,
                baselineInBps: 24_000,
                baselineOutBps: 510_000,
                totalBytes: 392_000_000,
                suspicious: true,
              },
            ],
          };
          pendingMarkersRef.current.push({
            id: `mk-lan-${now}`,
            timestamp: now,
            title: 'New untrusted LAN device: 192.168.1.163',
            severity: 'warning',
          });
          setAlerts((alPrev) => [
            {
              id: `al-lan-${now}`,
              timestamp: now,
              severity: 'warning',
              type: 'New LAN Device',
              title: 'Network scan discovered untrusted IoT endpoint (192.168.1.163)',
              description:
                'ARP sweep identified 3C:61:05:7D:22:9F (Shenzhen Bilian Electronic) streaming outbound video on local subnet 192.168.1.0/24.',
              remoteIp: '192.168.1.163',
              acknowledged: false,
            },
            ...alPrev,
          ]);
          return [discovered, ...refreshed];
        }
        return refreshed;
      });
      setIsScanningLan(false);
    }, 950);
  }, [desktopApi, isScanningLan]);

  const relaunchAsAdmin = useCallback(() => {
    if (!desktopApi) return;
    desktopApi.relaunchAsAdmin().catch((err) => {
      setDesktopError(
        err instanceof Error
          ? err.message
          : 'Could not open Windows elevation prompt.'
      );
    });
  }, [desktopApi]);

  const clearDesktopError = useCallback(() => {
    setDesktopError(null);
  }, []);

  const toggleDeviceTrust = useCallback((deviceId: string) => {
    setDevices((prev) =>
      prev.map((d) => {
        if (d.id !== deviceId) return d;
        const nextTrusted = !d.trusted;
        const key = getDeviceMetaKey(d.mac, d.ip, d.id);
        deviceMetaRef.current = {
          ...deviceMetaRef.current,
          [key]: { ...deviceMetaRef.current[key], trusted: nextTrusted },
        };
        persistDeviceMeta(deviceMetaRef.current);
        return { ...d, trusted: nextTrusted };
      })
    );
  }, []);

  const toggleDeviceBlock = useCallback((deviceId: string) => {
    setDevices((prev) =>
      prev.map((d) =>
        d.id === deviceId
          ? {
              ...d,
              blocked: !d.blocked,
              inBps: !d.blocked ? 0 : d.inBps,
              outBps: !d.blocked ? 0 : d.outBps,
            }
          : d
      )
    );
  }, []);

  const renameDevice = useCallback((deviceId: string, name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setDevices((prev) =>
      prev.map((d) => {
        if (d.id !== deviceId) return d;
        const key = getDeviceMetaKey(d.mac, d.ip, d.id);
        deviceMetaRef.current = {
          ...deviceMetaRef.current,
          [key]: { ...deviceMetaRef.current[key], name: trimmed },
        };
        persistDeviceMeta(deviceMetaRef.current);
        return { ...d, name: trimmed, isCustomNamed: true };
      })
    );
  }, []);

  const setDeviceType = useCallback((deviceId: string, nextType: NetworkDevice['type']) => {
    setDevices((prev) =>
      prev.map((d) => {
        if (d.id !== deviceId) return d;
        const key = getDeviceMetaKey(d.mac, d.ip, d.id);
        deviceMetaRef.current = {
          ...deviceMetaRef.current,
          [key]: { ...deviceMetaRef.current[key], type: nextType },
        };
        persistDeviceMeta(deviceMetaRef.current);
        return { ...d, type: nextType };
      })
    );
  }, []);

  const setDeviceConnectionType = useCallback(
    (deviceId: string, nextConn: NetworkDevice['connectionType']) => {
      setDevices((prev) =>
        prev.map((d) => {
          if (d.id !== deviceId) return d;
          const key = getDeviceMetaKey(d.mac, d.ip, d.id);
          deviceMetaRef.current = {
            ...deviceMetaRef.current,
            [key]: { ...deviceMetaRef.current[key], connectionType: nextConn },
          };
          persistDeviceMeta(deviceMetaRef.current);
          return { ...d, connectionType: nextConn, connectionConfidence: 'manual' };
        })
      );
    },
    []
  );

  const trustAllDevices = useCallback(() => {
    setDevices((prev) => {
      const nextMeta = { ...deviceMetaRef.current };
      const updated = prev.map((d) => {
        const key = getDeviceMetaKey(d.mac, d.ip, d.id);
        nextMeta[key] = { ...nextMeta[key], trusted: true };
        return { ...d, trusted: true };
      });
      deviceMetaRef.current = nextMeta;
      persistDeviceMeta(nextMeta);
      return updated;
    });
  }, []);

  const trustApp = useCallback(
    (appId: string) => {
      const target = appsRef.current.find((a) => a.id === appId);
      if (!target) return;

      const canonicalKey = getWindowsAppKey(target.path, target.binaryName);
      const trustKey = getTrustedAppKey(target.path, target.binaryName);

      trustedAppsRef.current.add(trustKey);
      trustedAppsRef.current.add(canonicalKey);
      if (!isWindowsDesktop) {
        trustedAppsRef.current.add(target.id);
      }
      persistTrustedApps(trustedAppsRef.current);

      seenWinAppsRef.current.add(canonicalKey);
      seenWinAppsRef.current.add(trustKey);
      persistSeenWindowsApps(seenWinAppsRef.current);

      if (desktopApi && target.firewallState === 'blocked') {
        const ruleId = buildWindowsRuleId(target);
        desktopApi.unblockApp(ruleId).catch(() => {});
      }

      setApps((prev) =>
        prev.map((a) =>
          a.id === appId ||
          getTrustedAppKey(a.path, a.binaryName) === trustKey
            ? {
                ...a,
                userTrusted: true,
                riskLevel: 'safe',
                riskReason: undefined,
                firewallState: a.firewallState === 'pending' ? 'allowed' : a.firewallState,
              }
            : a
        )
      );

      setAlerts((prev) =>
        prev.map((al) => (al.appId === appId ? { ...al, acknowledged: true } : al))
      );
      setThreatPopups((prev) => prev.filter((p) => p.appId !== appId));
    },
    [desktopApi, isWindowsDesktop]
  );

  const untrustApp = useCallback((appId: string) => {
    const target = appsRef.current.find((a) => a.id === appId);
    if (!target) return;

    const canonicalKey = getWindowsAppKey(target.path, target.binaryName);
    const trustKey = getTrustedAppKey(target.path, target.binaryName);
    trustedAppsRef.current.delete(trustKey);
    trustedAppsRef.current.delete(canonicalKey);
    trustedAppsRef.current.delete(target.id);
    persistTrustedApps(trustedAppsRef.current);

    setApps((prev) =>
      prev.map((a) => {
        if (a.id !== appId) return a;
        const restoredRisk = !a.signed ? 'elevated' : 'safe';
        return {
          ...a,
          userTrusted: false,
          riskLevel: restoredRisk,
          riskReason:
            restoredRisk === 'elevated'
              ? 'Executable is not Authenticode-signed by a verified publisher.'
              : undefined,
        };
      })
    );
  }, []);

  const clearHistory = useCallback(() => {
    setHistory([]);
  }, []);

  const clearCapturedFrames = useCallback(() => {
    setCapturedFrames([]);
  }, []);

  const currentInBps = apps.reduce((sum, a) => sum + a.inBps, 0);
  const currentOutBps = apps.reduce((sum, a) => sum + a.outBps, 0);
  const totalInBytes = apps.reduce((sum, a) => sum + a.totalInBytes, 0);
  const totalOutBytes = apps.reduce((sum, a) => sum + a.totalOutBytes, 0);
  const activeConnections = apps.reduce((sum, a) => sum + a.activeConnections, 0);
  const blockedCount = apps.filter((a) => a.firewallState === 'blocked').length;
  const pendingApps = apps.filter((a) => a.firewallState === 'pending');
  const activeThreatCount = apps.filter(
    (a) =>
      (a.riskLevel === 'suspicious' || a.riskLevel === 'elevated') &&
      a.firewallState === 'allowed'
  ).length;
  const unreadAlertsCount = alerts.filter((a) => !a.acknowledged).length;

  const displayHistory =
    isPaused && pausedHistorySnapshot ? pausedHistorySnapshot : history;
  const displayCapturedFrames =
    isPaused && pausedFramesSnapshot ? pausedFramesSnapshot : capturedFrames;
  const latestHistoryTs = history[history.length - 1]?.timestamp ?? pausedAt ?? 0;
  const pausedBufferedSec =
    isPaused && pausedAt ? Math.max(0, Math.round((latestHistoryTs - pausedAt) / 1000)) : 0;
  const pausedMissedAlerts =
    isPaused && pausedAt ? alerts.filter((a) => a.timestamp > pausedAt).length : 0;

  return {
    apps,
    alerts,
    devices,
    customRules,
    history,
    displayHistory,
    capturedFrames,
    displayCapturedFrames,
    dnsQueries,
    firewallMode,
    isPaused,
    pausedBufferedSec,
    pausedMissedAlerts,
    isSnoozed,
    snoozeUntil,
    snoozeRemainingSec,
    alertRetentionDays,
    threatPolicy,
    threatPopups,
    isScanningLan,
    currentInBps,
    currentOutBps,
    totalInBytes,
    totalOutBytes,
    activeConnections,
    blockedCount,
    pendingApps,
    activeThreatCount,
    unreadAlertsCount,
    setFirewallMode,
    setIsPaused,
    snoozeMonitoring,
    resumeFromSnooze,
    setAlertRetentionDays,
    updateThreatPolicy,
    dismissThreatPopup,
    confirmThreatBlock,
    overrideAutoBlock,
    setAppFirewallState,
    toggleAppBlock,
    trustApp,
    untrustApp,
    toggleHostBlock,
    toggleLanDestinationBlock,
    blockAllSuspicious,
    simulateThreat,
    addCustomRule,
    removeCustomRule,
    acknowledgeAlert,
    acknowledgeAllAlerts,
    dismissAlert,
    scanNetwork,
    toggleDeviceTrust,
    toggleDeviceBlock,
    renameDevice,
    setDeviceType,
    setDeviceConnectionType,
    trustAllDevices,
    clearHistory,
    clearCapturedFrames,
    isWindowsDesktop,
    isAdmin,
    vpnStatus,
    byteAccounting,
    packetCounters,
    desktopError,
    relaunchAsAdmin,
    clearDesktopError,
    eeroStatus,
    eeroNodes,
    eeroSyncing,
    eeroError,
    startEeroLogin,
    verifyEeroLogin,
    syncEeroNow,
    disconnectEero,
    clearEeroError,
  };
}
