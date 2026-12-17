import {
  CapturedFrame,
  DnsQueryRecord,
  NetworkApp,
  NetworkDevice,
  ProtocolType,
  RemoteHost,
  RiskLevel,
} from '../types/network';
import type {
  EeroSyncResult,
  WindowsBridgeNeighbor,
  WindowsNetworkSnapshot,
} from '../types/desktop';
import { lookupMacOui, normalizeMacAddress } from '../data/ouiVendors';

const APP_COLOR_PALETTE = [
  '#38BDF8',
  '#818CF8',
  '#34D399',
  '#F59E0B',
  '#F472B6',
  '#22D3EE',
  '#A78BFA',
  '#FB7185',
  '#2DD4BF',
  '#60A5FA',
];

const SUSPICIOUS_PORTS = new Set([4444, 5555, 6667, 6697, 3333, 14444, 9001, 9050, 31337]);
const VPN_PORTS = new Set([51820, 1194, 500, 4500, 1701, 1723]);

function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

function colorForKey(key: string): string {
  return APP_COLOR_PALETTE[hashString(key) % APP_COLOR_PALETTE.length];
}

function classifyPortProtocol(port: number, proto: 'TCP' | 'UDP'): ProtocolType {
  if (port === 443 || port === 8443) return 'HTTPS';
  if (port === 80 || port === 8080) return 'HTTP';
  if (port === 53 || port === 853) return 'DNS';
  if (port === 22) return 'SSH';
  if (port === 3478 || port === 19302 || (proto === 'UDP' && port >= 50000 && port <= 59999)) {
    return 'WebRTC';
  }
  if (port === 993 || port === 995 || port === 465 || port === 587) return 'TLS';
  return proto === 'UDP' ? 'UDP' : 'TCP';
}

function classifyAppCategory(name: string, exePath: string): NetworkApp['category'] {
  const lower = `${name} ${exePath}`.toLowerCase();
  if (
    lower.includes('chrome') ||
    lower.includes('msedge') ||
    lower.includes('firefox') ||
    lower.includes('brave') ||
    lower.includes('opera') ||
    lower.includes('arc')
  ) {
    return 'Browser';
  }
  if (
    lower.includes('code') ||
    lower.includes('node') ||
    lower.includes('git') ||
    lower.includes('docker') ||
    lower.includes('python') ||
    lower.includes('wsl') ||
    lower.includes('cursor') ||
    lower.includes('devenv') ||
    lower.includes('jetbrains')
  ) {
    return 'Development';
  }
  if (
    lower.includes('teams') ||
    lower.includes('slack') ||
    lower.includes('discord') ||
    lower.includes('zoom') ||
    lower.includes('outlook') ||
    lower.includes('telegram') ||
    lower.includes('whatsapp')
  ) {
    return 'Communication';
  }
  if (
    lower.includes('onedrive') ||
    lower.includes('dropbox') ||
    lower.includes('googledrive') ||
    lower.includes('icloud') ||
    lower.includes('syncthing')
  ) {
    return 'Cloud Sync';
  }
  if (
    lower.includes('spotify') ||
    lower.includes('vlc') ||
    lower.includes('steam') ||
    lower.includes('epicgames') ||
    lower.includes('obs')
  ) {
    return 'Media';
  }
  if (
    lower.includes('\\windows\\') ||
    lower.includes('svchost') ||
    lower.includes('system') ||
    lower.includes('msmpeng') ||
    lower.includes('searchhost')
  ) {
    return 'System';
  }
  return 'Unknown';
}

function isPrivateIp(ip: string): boolean {
  return (
    ip.startsWith('10.') ||
    ip.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(ip) ||
    ip.startsWith('169.254.') ||
    ip.startsWith('fe80:') ||
    ip.startsWith('fc') ||
    ip.startsWith('fd')
  );
}

function isRiskyExecutablePath(exePath: string): boolean {
  const lower = exePath.toLowerCase();
  return (
    lower.includes('\\appdata\\local\\temp\\') ||
    lower.includes('\\windows\\temp\\') ||
    lower.includes('\\users\\public\\') ||
    lower.includes('\\downloads\\')
  );
}

const PROTECTED_WINDOWS_SYSTEM_BINARIES = new Set([
  'msmpeng.exe',
  'svchost.exe',
  'system',
  'system.exe',
  'ntoskrnl.exe',
  'lsass.exe',
  'services.exe',
  'wininit.exe',
  'csrss.exe',
  'smss.exe',
  'searchhost.exe',
  'searchindexer.exe',
  'smartscreen.exe',
  'backgroundtaskhost.exe',
  'runtimebroker.exe',
  'sihost.exe',
  'tiworker.exe',
  'trustedinstaller.exe',
  'wuauclt.exe',
  'usocoreworker.exe',
  'mousocoreworker.exe',
  'spoolsv.exe',
  'dashost.exe',
  'dllhost.exe',
  'wmiprvse.exe',
]);

export function isWindowsCoreSystemBinary(binaryName: string, exePath?: string): boolean {
  const bin = String(binaryName || '').trim().toLowerCase();
  if (PROTECTED_WINDOWS_SYSTEM_BINARIES.has(bin)) return true;
  const p = String(exePath || '').trim().toLowerCase();
  return p.startsWith('c:\\windows\\') || p.includes('\\windows defender\\');
}

export function getWindowsAppKey(exePath: string | undefined, binaryName: string): string {
  const cleanedPath = String(exePath || '').trim();
  if (
    cleanedPath &&
    cleanedPath.includes('\\') &&
    !cleanedPath.toLowerCase().includes('(protected system process)')
  ) {
    return cleanedPath.toLowerCase();
  }
  const cleanBin = String(binaryName || 'unknown.exe').trim().toLowerCase();
  return cleanBin.endsWith('.exe') || cleanBin === 'system' ? cleanBin : `${cleanBin}.exe`;
}

// Normalizes versioned Squirrel/Electron install subfolders (e.g. ...\Perplexity\app-1.2.3\Perplexity.exe -> ...\perplexity\app-*\perplexity.exe)
// while keeping Temp/Downloads paths strictly exact for security.
export function getTrustedAppKey(exePath: string | undefined, binaryName: string): string {
  const key = getWindowsAppKey(exePath, binaryName);
  if (isRiskyExecutablePath(key)) return key;
  return key.replace(/\\app-\d+\.\d+(?:\.\d+)*\\/gi, '\\app-*\\');
}

export function buildWindowsRuleId(app: Pick<NetworkApp, 'binaryName' | 'path'>): string {
  const base = (app.binaryName || 'app').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 28);
  const canonical = getWindowsAppKey(app.path, app.binaryName);
  const hash = hashString(canonical).toString(36).slice(0, 8);
  return `${base}_${hash}`;
}

export interface LiveMergeResult {
  apps: NetworkApp[];
  devices: NetworkDevice[];
  dnsQueries: DnsQueryRecord[];
  frames: CapturedFrame[];
  totalInBps: number;
  totalOutBps: number;
  newApps: NetworkApp[];
  newDevices: NetworkDevice[];
  suspiciousNewApps: NetworkApp[];
  accounting: ByteAccounting;
}

/**
 * Where the adapter's bytes went, in the three-way split Gene chose on
 * 2026-12-07: measured, derived, leftover. Deliberately NOT a single
 * percentage — reconciliation is asymmetric, because a bare ACK raises no ETW
 * event, so received traffic reconciles at roughly 97% while sent traffic is
 * under 1%. One number would be honest and useless.
 *
 * App rows are expected to sum to LESS than the adapter total. That is the
 * consequence of keeping protocol cost on its own line instead of spreading it
 * across apps: an app's figure stays exactly what was measured for it.
 */
export interface ByteAccounting {
  /** 'measured' when ETW supplied the per-app bytes, 'estimated' when apportioned. */
  source: 'measured' | 'estimated';
  /** Why measurement is unavailable. `not_elevated` is the common, expected one. */
  reason?: string | null;

  /** Adapter counters: the ground truth both other rows are subtracted from. */
  totalInBps: number;
  totalOutBps: number;

  /** Row 1 — payload bytes with an owning process. Measured. */
  measuredInBps: number;
  measuredOutBps: number;

  /**
   * Row 2 — IP and transport headers, and pure ACKs. Real bytes with no owner
   * in ETW's view. DERIVED: a measured packet count times an assumed header
   * size, so it is arithmetic, not measurement.
   */
  protocolInBps: number;
  protocolOutBps: number;

  /**
   * Row 3 — "Residual": what is left after the other two. NOT clamped, and not
   * defined as any particular protocol. Likely causes are ICMP, ARP and IGMP,
   * which the helper does not capture at all, and processes that exited
   * mid-interval. A NEGATIVE value means the derived protocol cost overshot and
   * PROTOCOL_HEADER_BYTES_PER_PACKET needs revisiting — surface it, do not hide
   * it behind a Math.max.
   */
  residualInBps: number;
  residualOutBps: number;

  /**
   * ETW's own dropped-event counter. Non-zero means the measured row is LOW and
   * the UI must say so rather than present a shortfall as fact.
   */
  lost: number;
  /** Flow cardinality exceeded the helper's retention cap; measured row is low. */
  rowsTruncated: boolean;
}

export interface PersistedDeviceMeta {
  name?: string;
  trusted?: boolean;
  type?: NetworkDevice['type'];
  connectionType?: NetworkDevice['connectionType'];
}

export { normalizeMacAddress };

export function getDeviceMetaKey(mac?: string, ip?: string, id?: string): string {
  const normMac = normalizeMacAddress(mac || '');
  if (
    /^[0-9A-F]{2}(:[0-9A-F]{2}){5}$/.test(normMac) &&
    normMac !== '00:00:00:00:00:00' &&
    normMac !== 'FF:FF:FF:FF:FF:FF'
  ) {
    return `mac:${normMac}`;
  }
  if (id) return `id:${id}`;
  return `ip:${ip || 'unknown'}`;
}

export function lookupMacVendor(mac: string, fallback = 'Local Network Device'): string {
  return lookupMacOui(mac, fallback).vendor;
}

function cleanDiscoveredHostname(raw?: string): string {
  if (!raw) return '';
  return raw
    .trim()
    .replace(/\.(lan|local|home|arpa|internal)\.?$/i, '')
    .replace(/\.$/, '')
    .trim();
}

function inferDeviceTypeFromSignals(
  isGateway: boolean,
  ouiType: NetworkDevice['type'] | undefined,
  textHaystack: string,
  openServices: string[]
): NetworkDevice['type'] {
  if (isGateway) return 'Router';
  const svcStr = openServices.join(' ').toLowerCase();
  const hay = `${textHaystack} ${svcStr}`.toLowerCase();

  if (/(printer|ipp printer|brother|epson|canon|officejet|laserjet|deskjet)/.test(hay)) {
    return 'Printer';
  }
  if (/(synology|qnap|nas|truenas|plex-server)/.test(hay)) return 'NAS';
  if (/(apple ios|iphone|ipad|pixel|galaxy|android|phone|private wi-fi)/.test(hay)) return 'Phone';
  if (/(roku|sonos|chromecast|airplay|apple.?tv|firetv|fire.?tv|shield|playstation|xbox|nintendo|vizio|lg tv|samsung.?tv|bose|spotify)/.test(hay)) {
    return 'Media';
  }
  if (/(rtsp camera|wyze|ring|nest|echo|ecobee|hue|lutron|roomba|roborock|dyson|arlo|blink|eufy|reolink|espressif|tuya|meross|wemo|lifx|wiz|kasa|myq|homekit|matter|thermostat|cam|plug|iot|raspberry)/.test(hay)) {
    return 'IoT';
  }
  if (/(macbook|thinkpad|surface|laptop|xps|zenbook|airbook)/.test(hay)) return 'Laptop';
  if (/(windows rdp|windows wsd|smb share|desktop|workstation|nzxt|dell|lenovo|asus|gigabyte|msi|asrock)/.test(hay)) {
    return 'Workstation';
  }
  if (/(router|gateway|eero|ubiquiti|netgear|tp-link|linksys|orbi)/.test(hay)) return 'Router';
  return ouiType || 'Unknown';
}

function inferConnectionLink(params: {
  isGateway: boolean;
  savedConn?: NetworkDevice['connectionType'];
  prevConn?: NetworkDevice['connectionType'];
  prevConf?: NetworkDevice['connectionConfidence'];
  ouiWireless?: boolean;
  isRandomizedMac?: boolean;
  inferredType: NetworkDevice['type'];
  rttMs?: number;
  jitterMs?: number;
  iface?: string;
}): {
  connectionType: NetworkDevice['connectionType'];
  confidence: 'confirmed' | 'estimated' | 'manual';
} {
  if (params.savedConn) {
    return { connectionType: params.savedConn, confidence: 'manual' };
  }
  if (params.isGateway) {
    return { connectionType: 'Ethernet', confidence: 'confirmed' };
  }
  if (params.isRandomizedMac || params.ouiWireless) {
    return { connectionType: 'Wi-Fi', confidence: 'estimated' };
  }
  if (params.inferredType === 'Phone' || params.inferredType === 'IoT') {
    return { connectionType: 'Wi-Fi', confidence: 'estimated' };
  }
  if (typeof params.rttMs === 'number') {
    if (params.rttMs >= 3.5 || (typeof params.jitterMs === 'number' && params.jitterMs >= 1.5)) {
      return { connectionType: 'Wi-Fi', confidence: 'estimated' };
    }
    if (params.rttMs <= 1.5 && (params.inferredType === 'Workstation' || params.inferredType === 'NAS' || params.inferredType === 'Printer')) {
      return { connectionType: 'Ethernet', confidence: 'estimated' };
    }
  }
  if (params.prevConn && params.prevConf) {
    return { connectionType: params.prevConn, confidence: params.prevConf };
  }
  const ifaceLower = (params.iface || '').toLowerCase();
  if (ifaceLower.includes('wi-fi') || ifaceLower.includes('wireless')) {
    return { connectionType: 'Wi-Fi', confidence: 'estimated' };
  }
  return { connectionType: 'Wi-Fi', confidence: 'estimated' };
}

/**
 * Assumed per-packet protocol cost: IPv4 (20) + TCP (20), no options.
 *
 * Deliberately a LOWER bound. It excludes the 14-byte Ethernet header and 4-byte
 * FCS if the adapter counter includes them, the extra 20 bytes an IPv6 header
 * costs, and TCP options such as timestamps and SACK blocks, which can add up to
 * 40 more. Understating protocol cost makes Residual an UPPER bound on what is
 * genuinely unexplained — the conservative direction, since it never overstates
 * how much of the traffic GlassShark can account for.
 */
const PROTOCOL_HEADER_BYTES_PER_PACKET = 40;

interface EtwRate {
  inBps: number;
  outBps: number;
}

interface EtwIndex {
  available: boolean;
  reason: string | null;
  lost: number;
  rowsTruncated: boolean;
  byPid: Map<number, EtwRate>;
  byPidHost: Map<string, EtwRate>;
  measuredInBps: number;
  measuredOutBps: number;
}

const etwHostKey = (pid: number, ip: string, port: number) => `${pid}|${ip}|${port}`;

/**
 * Turn one measured bucket into per-process and per-flow rates.
 *
 * The helper reports BYTES PER BUCKET, not per second, so the bucket's own
 * reported duration is what converts them — using a fixed 1000 ms would inflate
 * the rate whenever a bucket ran long.
 */
function buildEtwIndex(etw: WindowsNetworkSnapshot['etw']): EtwIndex {
  const idx: EtwIndex = {
    available: false,
    reason: etw?.reason ?? 'unavailable',
    lost: etw?.lost ?? 0,
    rowsTruncated: false,
    byPid: new Map(),
    byPidHost: new Map(),
    measuredInBps: 0,
    measuredOutBps: 0,
  };
  if (!etw || !etw.available || !Array.isArray(etw.rows)) return idx;

  const durSec = Math.max(0.25, (etw.bucketDurationMs || etw.intervalMs || 1000) / 1000);
  let inBytes = 0;
  let outBytes = 0;

  for (const r of etw.rows) {
    const pid = Number(r.pid) || 0;
    const rowIn = Math.max(0, Number(r.in) || 0);
    const rowOut = Math.max(0, Number(r.out) || 0);
    inBytes += rowIn;
    outBytes += rowOut;

    const byPid = idx.byPid.get(pid);
    if (byPid) {
      byPid.inBps += rowIn;
      byPid.outBps += rowOut;
    } else {
      idx.byPid.set(pid, { inBps: rowIn, outBps: rowOut });
    }

    const hk = etwHostKey(pid, String(r.ra ?? ''), Number(r.rp) || 0);
    const byHost = idx.byPidHost.get(hk);
    if (byHost) {
      byHost.inBps += rowIn;
      byHost.outBps += rowOut;
    } else {
      idx.byPidHost.set(hk, { inBps: rowIn, outBps: rowOut });
    }
  }

  // Accumulate bytes first, divide once, so rounding happens per key rather
  // than per row.
  for (const v of idx.byPid.values()) {
    v.inBps = Math.round(v.inBps / durSec);
    v.outBps = Math.round(v.outBps / durSec);
  }
  for (const v of idx.byPidHost.values()) {
    v.inBps = Math.round(v.inBps / durSec);
    v.outBps = Math.round(v.outBps / durSec);
  }

  idx.available = true;
  idx.reason = null;
  idx.lost = etw.lost || 0;
  idx.rowsTruncated = Boolean(etw.rowsTruncated);
  idx.measuredInBps = Math.round(inBytes / durSec);
  idx.measuredOutBps = Math.round(outBytes / durSec);
  return idx;
}

export function mergeWindowsNetworkSnapshot(
  snapshot: WindowsNetworkSnapshot,
  prevApps: NetworkApp[],
  prevDevices: NetworkDevice[],
  prevDns: DnsQueryRecord[],
  frameCounterStart: number,
  trustedKeys?: ReadonlySet<string>,
  savedDeviceMeta?: Record<string, PersistedDeviceMeta>
): LiveMergeResult {
  const now = snapshot.timestamp || Date.now();
  const connections = snapshot.connections || [];
  const processes = snapshot.processes || [];
  const dnsCache = snapshot.dnsCache || [];
  const neighbors = snapshot.neighbors || [];
  const firewallRules = snapshot.firewallRules || [];

  const totalInBps = Math.max(0, snapshot.totalInBps || 0);
  const totalOutBps = Math.max(0, snapshot.totalOutBps || 0);

  const etwIndex = buildEtwIndex(snapshot.etw);

  // Build IP -> domain lookup from live Windows DNS client cache
  const ipToDomain = new Map<string, string>();
  for (const entry of dnsCache) {
    if (entry.data && entry.domain && !ipToDomain.has(entry.data)) {
      ipToDomain.set(entry.data, entry.domain);
    }
  }

  // Index active GlassShark_ Windows Firewall rules to sync blocked state
  const activeBlockedRuleNames = new Set(
    firewallRules
      .filter((r) => r.enabled && r.action.toLowerCase() === 'block')
      .map((r) => r.name.toLowerCase())
  );

  // Index previous apps by canonical executable key (handles protected system processes cleanly)
  const prevAppMap = new Map<string, NetworkApp>();
  for (const app of prevApps) {
    const key = getWindowsAppKey(app.path, app.binaryName);
    prevAppMap.set(key, app);
  }

  const procByPid = new Map<number, (typeof processes)[number]>();
  for (const p of processes) {
    procByPid.set(p.pid, p);
  }

  // Group live sockets by canonical process executable key
  const grouped = new Map<
    string,
    {
      proc: (typeof processes)[number];
      conns: typeof connections;
      // One app key can cover several pids (browsers are the obvious case), and
      // ETW attributes per pid, so the whole set is needed to total an app.
      pids: Set<number>;
    }
  >();

  for (const c of connections) {
    const proc = procByPid.get(c.pid) || {
      pid: c.pid,
      name: c.pid === 4 ? 'System' : `PID ${c.pid}`,
      path: c.pid === 4 ? 'C:\\Windows\\System32\\ntoskrnl.exe' : '',
      company: c.pid === 4 ? 'Microsoft Windows' : 'Unknown Publisher',
      description: c.pid === 4 ? 'NT Kernel & System' : '',
      signed: c.pid === 4,
      publisher: c.pid === 4 ? 'Microsoft Windows' : 'Unknown Publisher',
      cpuSec: 0,
      ramMB: 0,
    };
    const rawBin = proc.path
      ? proc.path.split('\\').pop() || `${proc.name}.exe`
      : proc.name.toLowerCase().endsWith('.exe')
        ? proc.name
        : `${proc.name}.exe`;
    const key = getWindowsAppKey(proc.path, rawBin);
    const existing = grouped.get(key);
    if (existing) {
      existing.conns.push(c);
      existing.pids.add(c.pid);
    } else {
      grouped.set(key, { proc, conns: [c], pids: new Set([c.pid]) });
    }
  }

  const totalSockets = Math.max(1, connections.length);
  const nextApps: NetworkApp[] = [];
  const seenKeys = new Set<string>();
  const newApps: NetworkApp[] = [];
  const suspiciousNewApps: NetworkApp[] = [];
  const frames: CapturedFrame[] = [];
  let frameNo = frameCounterStart;

  for (const [key, { proc, conns, pids }] of grouped.entries()) {
    seenKeys.add(key);
    const prev = prevAppMap.get(key);
    const binaryName = proc.path
      ? proc.path.split('\\').pop() || `${proc.name}.exe`
      : proc.name.toLowerCase().endsWith('.exe')
        ? proc.name
        : `${proc.name}.exe`;
    const displayName =
      proc.description && proc.description.length > 2 && proc.description.length < 44
        ? proc.description
        : proc.name;
    const isCoreSystem = isWindowsCoreSystemBinary(binaryName, proc.path);
    const isSelfApp = binaryName.toLowerCase() === 'glassshark.exe';
    const effectiveSigned = Boolean(proc.signed || isCoreSystem || isSelfApp);
    const ruleId = buildWindowsRuleId({ binaryName, path: proc.path });
    const blockedByWinFw =
      activeBlockedRuleNames.has(`glassshark_${ruleId}_app_out`.toLowerCase()) ||
      activeBlockedRuleNames.has(`glassshark_${ruleId}_app_in`.toLowerCase());

    const firewallState: NetworkApp['firewallState'] = blockedByWinFw
      ? 'blocked'
      : prev?.firewallState === 'blocked'
        ? 'blocked'
        : prev?.firewallState === 'pending'
          ? 'pending'
          : 'allowed';

    // Measured bytes per process when the ETW helper is running; otherwise the
    // old estimate, which distributed NIC throughput by share of open sockets.
    //
    // Note there is NO per-app fallback. When ETW is available, an app with
    // sockets open and no bytes this interval reads ZERO, because that is what
    // happened. Falling back per app would invent traffic for idle apps, which
    // is exactly the failure the apportionment had.
    let measuredInBps = 0;
    let measuredOutBps = 0;
    if (etwIndex.available) {
      for (const pid of pids) {
        const m = etwIndex.byPid.get(pid);
        if (m) {
          measuredInBps += m.inBps;
          measuredOutBps += m.outBps;
        }
      }
    }

    const bytesSource: 'measured' | 'estimated' = etwIndex.available ? 'measured' : 'estimated';
    const socketShare = conns.length / totalSockets;
    const appInBps =
      firewallState === 'blocked'
        ? 0
        : etwIndex.available
          ? measuredInBps
          : Math.round(totalInBps * socketShare);
    const appOutBps =
      firewallState === 'blocked'
        ? 0
        : etwIndex.available
          ? measuredOutBps
          : Math.round(totalOutBps * socketShare);

    // Group remote hosts by IP:Port
    const hostMap = new Map<string, RemoteHost>();
    let hasSuspiciousPort = false;

    for (const c of conns) {
      const hostKey = `${c.remoteAddress}:${c.remotePort}`;
      const isSuspiciousPort = SUSPICIOUS_PORTS.has(c.remotePort);
      if (isSuspiciousPort) hasSuspiciousPort = true;
      const protocol = classifyPortProtocol(c.remotePort, c.proto);
      const hostname = ipToDomain.get(c.remoteAddress) || c.remoteAddress;
      const prevHost = prev?.hosts.find((h) => h.ip === c.remoteAddress && h.port === c.remotePort);

      if (!hostMap.has(hostKey)) {
        // Per-flow measured bytes, keyed on the same remote endpoint the
        // connection table reports. A flow ETW did not see this interval reads
        // zero rather than an even slice of the app's total.
        //
        // The app total can legitimately EXCEED the sum of its hosts: ETW sees
        // short-lived and connectionless flows that the connection table never
        // lists. The app figure comes from byPid, so it stays complete.
        let hIn: number;
        let hOut: number;
        if (etwIndex.available) {
          const flow = etwIndex.byPidHost.get(etwHostKey(c.pid, c.remoteAddress, c.remotePort));
          hIn = firewallState === 'blocked' ? 0 : flow?.inBps ?? 0;
          hOut = firewallState === 'blocked' ? 0 : flow?.outBps ?? 0;
        } else {
          const share = 1 / Math.max(1, conns.length);
          hIn = Math.round(appInBps * share);
          hOut = Math.round(appOutBps * share);
        }
        const isPriv = isPrivateIp(c.remoteAddress);
        const geo = !isPriv ? c.geo : undefined;
        const resolvedCountry = isPriv
          ? 'Local Network'
          : geo?.country || prevHost?.country || 'Resolving...';
        const resolvedCode = isPriv
          ? 'LAN'
          : geo?.countryCode || (prevHost?.countryCode && prevHost.countryCode !== 'US' ? prevHost.countryCode : '');
        const resolvedCity = !isPriv ? geo?.city || prevHost?.city || '' : '';
        const resolvedLat = !isPriv ? (geo?.lat ?? prevHost?.lat ?? null) : null;
        const resolvedLon = !isPriv ? (geo?.lon ?? prevHost?.lon ?? null) : null;
        const resolvedAsn = isPriv
          ? 'Private LAN'
          : geo?.asn || prevHost?.asn || 'Live Windows Socket';
        const isVpnEndpoint =
          !isPriv && Boolean(geo?.isVpn || prevHost?.isVpn || VPN_PORTS.has(c.remotePort));

        const hostDtSec = prevHost?.lastActive
          ? Math.min(10, Math.max(0.25, (now - prevHost.lastActive) / 1000))
          : 1.2;

        const hostInBytes =
          (prevHost?.inBytes || 0) +
          (prevHost?.blocked ? 0 : Math.round(hIn * hostDtSec));
        const hostOutBytes =
          (prevHost?.outBytes || 0) +
          (prevHost?.blocked ? 0 : Math.round(hOut * hostDtSec));

        hostMap.set(hostKey, {
          id: prevHost?.id || `wh-${hashString(`${key}-${hostKey}`).toString(36)}`,
          ip: c.remoteAddress,
          hostname,
          country: resolvedCountry,
          countryCode: resolvedCode,
          city: resolvedCity || undefined,
          lat: resolvedLat,
          lon: resolvedLon,
          isVpn: isVpnEndpoint,
          asn: resolvedAsn,
          port: c.remotePort,
          protocol,
          inBps: prevHost?.blocked ? 0 : hIn,
          outBps: prevHost?.blocked ? 0 : hOut,
          // Each direction accumulated on its own, then totalBytes derived
          // from the two. Rounding the sum separately from the parts would
          // let totalBytes drift a byte away from inBytes + outBytes, and
          // the Usage page now states shares of exactly these numbers.
          inBytes: hostInBytes,
          outBytes: hostOutBytes,
          totalBytes: hostInBytes + hostOutBytes,
          suspicious: isSuspiciousPort,
          blocked: prevHost?.blocked || false,
          lastActive: now,
          bytesSource,
        });
      }
    }

    const hosts = Array.from(hostMap.values()).slice(0, 24);
    const riskyPath = proc.path ? isRiskyExecutablePath(proc.path) : false;
    const trustKey = getTrustedAppKey(proc.path, binaryName);
    const isUserTrusted = Boolean(
      trustedKeys && (trustedKeys.has(trustKey) || trustedKeys.has(key))
    );

    let riskLevel: RiskLevel = 'safe';
    let riskReason: string | undefined;
    if (hasSuspiciousPort) {
      riskLevel = 'suspicious';
      riskReason =
        'Connected to a high-risk remote port commonly associated with C2 or mining relays.';
    } else if (isUserTrusted) {
      riskLevel = 'safe';
      riskReason = undefined;
    } else if (!effectiveSigned && riskyPath) {
      riskLevel = 'suspicious';
      riskReason =
        'Unsigned executable running from a temporary or Downloads folder opened an active socket.';
    } else if (!effectiveSigned && proc.path && !isCoreSystem && !isSelfApp) {
      riskLevel = 'elevated';
      riskReason = 'Executable is not Authenticode-signed by a verified publisher.';
    }

    const appId = prev?.id || `win-${ruleId}`;
    const mergedApp: NetworkApp = {
      id: appId,
      name: displayName,
      binaryName,
      path: proc.path || `${binaryName} (Protected System Process)`,
      publisher:
        proc.publisher ||
        proc.company ||
        (isCoreSystem
          ? 'Microsoft Windows'
          : isSelfApp
            ? 'GlassShark Local Build'
            : 'Unknown Publisher'),
      signed: effectiveSigned,
      userTrusted: isUserTrusted,
      sha256: prev?.sha256 || '',
      category: classifyAppCategory(displayName, proc.path),
      pid: proc.pid,
      firewallState,
      riskLevel,
      riskReason,
      inBps: appInBps,
      outBps: appOutBps,
      totalInBytes:
        (prev?.totalInBytes || 0) +
        Math.round(
          appInBps *
            (prev?.lastSeen ? Math.min(10, Math.max(0.25, (now - prev.lastSeen) / 1000)) : 1.2)
        ),
      totalOutBytes:
        (prev?.totalOutBytes || 0) +
        Math.round(
          appOutBps *
            (prev?.lastSeen ? Math.min(10, Math.max(0.25, (now - prev.lastSeen) / 1000)) : 1.2)
        ),
      baselineInBps: Math.max(1024, appInBps),
      baselineOutBps: Math.max(512, appOutBps),
      activeConnections: firewallState === 'blocked' ? 0 : conns.length,
      hosts,
      firstSeen: prev?.firstSeen || now,
      lastSeen: now,
      color: prev?.color || colorForKey(key),
      bytesSource,
    };

    nextApps.push(mergedApp);

    if (!prev) {
      newApps.push(mergedApp);
      if (riskLevel === 'suspicious') {
        suspiciousNewApps.push(mergedApp);
      }
    }

    // Emit live captured frame sample for the Packet Inspector
    const leadHost = hosts[0];
    if (leadHost && frames.length < 6) {
      frames.push({
        id: `win-fr-${now}-${frameNo}`,
        frameNo: frameNo++,
        timestamp: now,
        appId: mergedApp.id,
        appName: mergedApp.name,
        binaryName: mergedApp.binaryName,
        srcIp: conns[0]?.localAddress || '127.0.0.1',
        srcPort: conns[0]?.localPort || 0,
        dstIp: leadHost.ip,
        dstHost: leadHost.hostname,
        dstPort: leadHost.port,
        country: leadHost.country,
        countryCode: leadHost.countryCode,
        asn: leadHost.asn,
        protocol: leadHost.protocol,
        direction: appOutBps > appInBps ? 'outbound' : 'inbound',
        lengthBytes: Math.max(64, Math.min(65535, Math.round((appInBps + appOutBps) / 8) || 128)),
        riskLevel: mergedApp.riskLevel,
        dropped: firewallState === 'blocked' || Boolean(leadHost.blocked),
        encrypted: leadHost.protocol === 'HTTPS' || leadHost.protocol === 'TLS' || leadHost.protocol === 'SSH',
        tlsSni: leadHost.protocol === 'HTTPS' ? leadHost.hostname : undefined,
        tcpFlags: conns[0]?.state === 'Established' ? 'ACK, PSH' : conns[0]?.state || 'ACK',
        info: `${leadHost.protocol} ${conns[0]?.state || 'ESTABLISHED'} → ${leadHost.hostname}:${leadHost.port}`,
      });
    }
  }

  // Keep recently seen or blocked apps visible with 0 live rate so users can still unblock/inspect them
  for (const prev of prevApps) {
    const key = getWindowsAppKey(prev.path, prev.binaryName);
    if (!seenKeys.has(key)) {
      if (prev.firewallState === 'blocked' || now - prev.lastSeen < 10 * 60_000) {
        nextApps.push({
          ...prev,
          inBps: 0,
          outBps: 0,
          activeConnections: 0,
          hosts: prev.hosts.map((h) => ({ ...h, inBps: 0, outBps: 0 })),
        });
      }
    }
  }

  nextApps.sort((a, b) => b.inBps + b.outBps - (a.inBps + a.outBps));

  // Merge live Windows DNS client cache records and emit DNS frames for the Packet Inspector
  const existingDnsKeys = new Set(prevDns.map((d) => `${d.domain}:${d.resolvedIp}`));
  const nextDns: DnsQueryRecord[] = [...prevDns];
  let dnsFramesAdded = 0;
  for (const entry of dnsCache) {
    const k = `${entry.domain}:${entry.data}`;
    if (existingDnsKeys.has(k)) continue;
    existingDnsKeys.add(k);
    const qType: DnsQueryRecord['queryType'] =
      entry.type === 28 ? 'AAAA' : entry.type === 65 ? 'HTTPS' : 'A';
    const isPriv = isPrivateIp(entry.data);
    nextDns.unshift({
      id: `wdns-${now}-${hashString(k).toString(36)}`,
      timestamp: now,
      appId: nextApps[0]?.id || 'windows-dns',
      appName: 'Windows DNS Client',
      domain: entry.domain,
      queryType: qType,
      resolvedIp: entry.data,
      resolver: 'Windows DNS Cache',
      status: entry.status === 0 ? 'NOERROR' : 'NXDOMAIN',
      latencyMs: 8,
      country: isPriv ? 'Local Network' : 'Internet',
      countryCode: isPriv ? 'LAN' : 'DNS',
      riskLevel: 'safe',
    });

    if (dnsFramesAdded < 4) {
      dnsFramesAdded += 1;
      frames.push({
        id: `win-dns-${now}-${frameNo}`,
        frameNo: frameNo++,
        timestamp: now,
        appId: nextApps[0]?.id || 'windows-dns',
        appName: 'Windows DNS Client',
        binaryName: 'svchost.exe',
        srcIp: snapshot.localIp || '127.0.0.1',
        srcPort: 53000 + (hashString(k) % 10000),
        dstIp: entry.data,
        dstHost: entry.domain,
        dstPort: 53,
        country: isPriv ? 'Local Network' : 'Internet',
        countryCode: isPriv ? 'LAN' : 'DNS',
        asn: 'Windows DNS Client Cache',
        protocol: 'DNS',
        direction: 'outbound',
        lengthBytes: 74 + Math.min(180, entry.domain.length),
        riskLevel: 'safe',
        dropped: false,
        encrypted: false,
        info: `DNS ${qType} ${entry.domain} → ${entry.data} (${entry.status === 0 ? 'NOERROR' : 'NXDOMAIN'})`,
      });
    }
  }

  // Build live external destinations list for This PC from active Windows sockets
  const localDestinations = nextApps
    .flatMap((app) =>
      app.hosts
        .filter((h) => !isPrivateIp(h.ip) && h.ip !== '127.0.0.1')
        .map((h) => ({
          id: `${app.id}-${h.id}`,
          domain: h.hostname !== h.ip ? h.hostname : `${app.name} (${h.ip})`,
          ip: h.ip,
          country: h.country || 'Internet',
          countryCode: h.countryCode || 'US',
          category: (
            app.category === 'Media'
              ? 'Streaming'
              : app.category === 'Cloud Sync'
                ? 'Cloud Backup'
                : app.category === 'System'
                  ? 'Telemetry'
                  : 'Web & API'
          ) as NetworkDevice['activeDestinations'][number]['category'],
          port: h.port,
          protocol: h.protocol,
          inBps: h.inBps,
          outBps: h.outBps,
          baselineInBps: h.inBps,
          baselineOutBps: h.outBps,
          totalBytes: h.totalBytes,
          suspicious: Boolean(h.suspicious || app.riskLevel === 'suspicious'),
          blocked: Boolean(h.blocked || app.firewallState === 'blocked'),
        }))
    )
    .sort((a, b) => b.inBps + b.outBps - (a.inBps + a.outBps))
    .slice(0, 18);

  const { devices, newDevices } = mergeWindowsLanNeighbors(
    neighbors,
    prevDevices,
    snapshot.hostname || 'This Windows PC',
    totalInBps,
    totalOutBps,
    now,
    savedDeviceMeta,
    {
      localIp: snapshot.localIp,
      localMac: snapshot.localMac,
      localDestinations,
    }
  );

  return {
    apps: nextApps,
    devices,
    dnsQueries: nextDns.slice(0, 120),
    frames,
    totalInBps,
    totalOutBps,
    newApps,
    newDevices,
    suspiciousNewApps,
    accounting: buildAccounting(snapshot, etwIndex, totalInBps, totalOutBps),
  };
}

/**
 * The three-row split. See ByteAccounting for why this is not one percentage.
 *
 * Protocol cost comes from the ADAPTER's packet counters, not from ETW event
 * counts. Receive Segment Coalescing means one ETW event can cover several wire
 * packets — measured 2026-12-07, received events averaged 8,349 bytes against a
 * 1500-byte MTU — so deriving header bytes from event counts understates them by
 * roughly 5.6x.
 */
function buildAccounting(
  snapshot: WindowsNetworkSnapshot,
  etwIndex: EtwIndex,
  totalInBps: number,
  totalOutBps: number
): ByteAccounting {
  const packetsIn = Math.max(0, snapshot.packetsInPerSec || 0);
  const packetsOut = Math.max(0, snapshot.packetsOutPerSec || 0);
  const protocolInBps = packetsIn * PROTOCOL_HEADER_BYTES_PER_PACKET;
  const protocolOutBps = packetsOut * PROTOCOL_HEADER_BYTES_PER_PACKET;

  if (!etwIndex.available) {
    // Without measurement there is nothing to reconcile: the app rows ARE the
    // adapter total, redistributed. Reporting a protocol or residual row here
    // would imply an accounting that did not happen.
    return {
      source: 'estimated',
      reason: etwIndex.reason,
      totalInBps,
      totalOutBps,
      measuredInBps: 0,
      measuredOutBps: 0,
      protocolInBps: 0,
      protocolOutBps: 0,
      residualInBps: 0,
      residualOutBps: 0,
      lost: etwIndex.lost,
      rowsTruncated: etwIndex.rowsTruncated,
    };
  }

  return {
    source: 'measured',
    reason: null,
    totalInBps,
    totalOutBps,
    measuredInBps: etwIndex.measuredInBps,
    measuredOutBps: etwIndex.measuredOutBps,
    protocolInBps,
    protocolOutBps,
    // Unclamped on purpose. Negative means the assumed header size overshot,
    // which is information, not something to hide behind Math.max.
    residualInBps: totalInBps - etwIndex.measuredInBps - protocolInBps,
    residualOutBps: totalOutBps - etwIndex.measuredOutBps - protocolOutBps,
    lost: etwIndex.lost,
    rowsTruncated: etwIndex.rowsTruncated,
  };
}

export function mergeWindowsLanNeighbors(
  neighbors: WindowsBridgeNeighbor[],
  prevDevices: NetworkDevice[],
  localHostname: string,
  localInBps: number,
  localOutBps: number,
  now: number,
  savedDeviceMeta?: Record<string, PersistedDeviceMeta>,
  localOverrides?: {
    localIp?: string;
    localMac?: string;
    localDestinations?: NetworkDevice['activeDestinations'];
  }
): { devices: NetworkDevice[]; newDevices: NetworkDevice[] } {
  const prevByIp = new Map<string, NetworkDevice>();
  const prevByMac = new Map<string, NetworkDevice>();
  for (const d of prevDevices) {
    prevByIp.set(d.ip, d);
    const normMac = normalizeMacAddress(d.mac);
    if (normMac && normMac !== '00:00:00:00:00:00' && normMac !== 'LOCAL-HOST') {
      prevByMac.set(normMac, d);
    }
  }

  const nextDevices: NetworkDevice[] = [];
  const newDevices: NetworkDevice[] = [];
  const seenIps = new Set<string>();
  const seenMacs = new Set<string>();
  const seenIds = new Set<string>(['win-local-host']);

  // Detect local PC LAN metadata if reported by deep LAN sweep or os.networkInterfaces()
  const localMetaCarrier = neighbors.find((n) => n.localIp || n.localLinkType);
  const detectedLocalIp = localMetaCarrier?.localIp || localOverrides?.localIp;
  const rawLocalMac = localMetaCarrier?.localMac || localOverrides?.localMac;
  const detectedLocalMac = rawLocalMac ? normalizeMacAddress(rawLocalMac) : undefined;
  const detectedLocalLink: NetworkDevice['connectionType'] =
    localMetaCarrier?.localLinkType === 'Wi-Fi 6E' ||
    localMetaCarrier?.localLinkType === 'Wi-Fi 6' ||
    localMetaCarrier?.localLinkType === 'Wi-Fi 5' ||
    localMetaCarrier?.localLinkType === 'Wi-Fi'
      ? localMetaCarrier.localLinkType
      : 'Ethernet';

  // Always represent this Windows 11 host cleanly
  const selfPrev = prevDevices.find((d) => d.id === 'win-local-host');
  const prevSelfIpValid = selfPrev?.ip && selfPrev.ip !== '127.0.0.1' ? selfPrev.ip : undefined;
  const prevSelfMacValid =
    selfPrev?.mac && selfPrev.mac !== 'LOCAL-HOST' && selfPrev.mac !== '00:00:00:00:00:00'
      ? selfPrev.mac
      : undefined;
  const selfIp = detectedLocalIp || prevSelfIpValid || '127.0.0.1';
  const selfMac = detectedLocalMac || prevSelfMacValid || 'LOCAL-HOST';
  const selfMeta =
    savedDeviceMeta?.[getDeviceMetaKey(selfMac, selfIp, 'win-local-host')] ||
    savedDeviceMeta?.['id:win-local-host'];
  seenIps.add(selfIp);
  if (selfMac && selfMac !== 'LOCAL-HOST' && selfMac !== '00:00:00:00:00:00') {
    seenMacs.add(normalizeMacAddress(selfMac));
  }

  nextDevices.push({
    id: 'win-local-host',
    name: selfMeta?.name || selfPrev?.name || `${localHostname} (This PC)`,
    ip: selfIp,
    mac: selfMac,
    vendor: localMetaCarrier?.localWifiSsid
      ? `Windows 11 · ${localMetaCarrier.localWifiSsid}`
      : selfPrev?.vendor && selfPrev.vendor !== 'Microsoft Windows 11'
        ? selfPrev.vendor
        : 'Microsoft Windows 11',
    type: selfMeta?.type || selfPrev?.type || 'Workstation',
    connectionType: selfMeta?.connectionType || selfPrev?.connectionType || detectedLocalLink,
    connectionConfidence: selfMeta?.connectionType ? 'manual' : 'confirmed',
    signalDbm: localMetaCarrier?.localWifiSignalDbm ?? selfPrev?.signalDbm,
    online: true,
    trusted: true,
    blocked: false,
    firstSeen: selfPrev?.firstSeen || now,
    lastSeen: now,
    latencyMs: 0,
    inBps: localInBps,
    outBps: localOutBps,
    baselineInBps: Math.max(1024, localInBps),
    baselineOutBps: Math.max(512, localOutBps),
    totalInBytes: (selfPrev?.totalInBytes || 0) + localInBps * 2,
    totalOutBytes: (selfPrev?.totalOutBytes || 0) + localOutBps * 2,
    historyBps: [
      ...(selfPrev?.historyBps || Array(29).fill(0)).slice(-29),
      localInBps + localOutBps,
    ],
    activeDestinations: localOverrides?.localDestinations ?? selfPrev?.activeDestinations ?? [],
    discoveredName: selfPrev?.discoveredName || localHostname,
    discoverySources: selfPrev?.discoverySources?.includes('eero Cloud')
      ? selfPrev.discoverySources
      : ['Windows NIC'],
    isCustomNamed: Boolean(selfMeta?.name),
    eeroNodeName: selfPrev?.eeroNodeName,
    wifiBand: selfPrev?.wifiBand,
    eeroSource: selfPrev?.eeroSource,
    isGuest: selfPrev?.isGuest,
    eeroPaused: selfPrev?.eeroPaused,
    scoreBars: selfPrev?.scoreBars,
    rxBitrate: selfPrev?.rxBitrate,
    txBitrate: selfPrev?.txBitrate,
    channelWidth: selfPrev?.channelWidth,
    eeroProfileName: selfPrev?.eeroProfileName,
    eeroLastActive: selfPrev?.eeroLastActive,
    isPrivateMac: selfPrev?.isPrivateMac,
  });

  for (const n of neighbors) {
    if (!n.ip || seenIps.has(n.ip)) continue;
    const mac = normalizeMacAddress(n.mac || '00-00-00-00-00-00');
    if (mac && mac !== '00:00:00:00:00:00' && seenMacs.has(mac)) continue;
    seenIps.add(n.ip);
    if (mac && mac !== '00:00:00:00:00:00') seenMacs.add(mac);
    const prev = prevByMac.get(mac) || prevByIp.get(n.ip);
    const isLikelyGateway = Boolean(n.isGateway) || n.ip.endsWith('.1') || n.ip.endsWith('.254');
    const id = prev?.id || `lan-${n.ip.replace(/[^0-9a-z]/gi, '-')}`;
    const metaKey = getDeviceMetaKey(mac, n.ip, id);
    const savedMeta = savedDeviceMeta?.[metaKey] || savedDeviceMeta?.[`ip:${n.ip}`];

    const oui = lookupMacOui(
      mac,
      isLikelyGateway ? 'Local Router / Gateway' : 'Unidentified Hardware'
    );
    const openServices =
      n.openServices && n.openServices.length > 0
        ? n.openServices
        : prev?.openServices || [];
    const discoverySources =
      n.discoverySources && n.discoverySources.length > 0
        ? n.discoverySources
        : prev?.discoverySources || ['ARP'];

    const resolvedVendor =
      n.ssdpManufacturer ||
      (oui.vendor !== 'Unidentified Hardware' ? oui.vendor : prev?.vendor || oui.vendor);

    const ssdpName = (n.ssdpFriendlyName || '').trim();
    const mdnsName = (n.mdnsName || '').trim();
    const netbiosName = (n.netbiosName || '').trim();
    const dnsHost = cleanDiscoveredHostname(n.hostname);
    const discoveredName =
      ssdpName || mdnsName || netbiosName || dnsHost || prev?.discoveredName || '';
    const modelName = (n.ssdpModel || prev?.modelName || '').trim() || undefined;

    const inferredType = inferDeviceTypeFromSignals(
      isLikelyGateway,
      oui.likelyType,
      `${discoveredName} ${resolvedVendor} ${modelName || ''}`,
      openServices
    );

    const lastOctet = n.ip.split('.').pop() || n.ip;
    const defaultName =
      discoveredName ||
      (isLikelyGateway
        ? resolvedVendor && !resolvedVendor.startsWith('Local Router')
          ? `${resolvedVendor} Router`
          : `Router (${n.ip})`
        : oui.isRandomizedMac
          ? `Mobile Device · .${lastOctet}`
          : resolvedVendor !== 'Unidentified Hardware' && !resolvedVendor.startsWith('ARP ')
            ? `${resolvedVendor} · .${lastOctet}`
            : `Host .${lastOctet}`);

    // Prefer a newly discovered real name over an older generic placeholder name like "Network Device (192.168...)"
    const prevWasGeneric =
      !prev?.name ||
      /^(Network Device|LAN Device|Host \.|Private \/ Random|Mobile Device ·)/i.test(prev.name);
    const computedName = savedMeta?.name
      ? savedMeta.name
      : discoveredName
        ? discoveredName
        : prev && !prevWasGeneric
          ? prev.name
          : defaultName;

    const { connectionType, confidence } = inferConnectionLink({
      isGateway: isLikelyGateway,
      savedConn: savedMeta?.connectionType,
      prevConn: prev?.connectionType,
      prevConf: prev?.connectionConfidence,
      ouiWireless: oui.likelyWireless,
      isRandomizedMac: oui.isRandomizedMac,
      inferredType: savedMeta?.type || inferredType,
      rttMs: n.rttMs,
      jitterMs: n.jitterMs,
      iface: n.iface,
    });

    const device: NetworkDevice = {
      id,
      name: computedName,
      ip: n.ip,
      mac,
      vendor: resolvedVendor,
      type: savedMeta?.type || (prev?.type && prev.type !== 'Unknown' ? prev.type : inferredType),
      connectionType,
      connectionConfidence: confidence,
      online: n.state === 'Reachable' || n.state === 'Permanent' || n.state === 'Delay',
      trusted:
        typeof savedMeta?.trusted === 'boolean'
          ? savedMeta.trusted
          : prev
            ? prev.trusted
            : isLikelyGateway,
      blocked: prev?.blocked || false,
      firstSeen: prev?.firstSeen || now,
      lastSeen: now,
      latencyMs:
        typeof n.rttMs === 'number'
          ? Math.max(1, Math.round(n.rttMs))
          : prev?.latencyMs || (isLikelyGateway ? 2 : 6),
      inBps: prev?.inBps || 0,
      outBps: prev?.outBps || 0,
      baselineInBps: 0,
      baselineOutBps: 0,
      totalInBytes: prev?.totalInBytes || 0,
      totalOutBytes: prev?.totalOutBytes || 0,
      historyBps: prev?.historyBps || Array(30).fill(0),
      activeDestinations: prev?.activeDestinations || [],
      discoveredName: discoveredName || undefined,
      modelName,
      openServices: openServices.length > 0 ? openServices : undefined,
      discoverySources,
      isCustomNamed: Boolean(savedMeta?.name),
      signalDbm: prev?.signalDbm,
      eeroNodeName: prev?.eeroNodeName,
      wifiBand: prev?.wifiBand,
      eeroSource: prev?.eeroSource,
      isGuest: prev?.isGuest,
      eeroPaused: prev?.eeroPaused,
      scoreBars: prev?.scoreBars,
      rxBitrate: prev?.rxBitrate,
      txBitrate: prev?.txBitrate,
      channelWidth: prev?.channelWidth,
      eeroProfileName: prev?.eeroProfileName,
      eeroLastActive: prev?.eeroLastActive,
      isPrivateMac: prev?.isPrivateMac,
    };
    seenIds.add(device.id);
    nextDevices.push(device);
    if (!prev && !isLikelyGateway) {
      newDevices.push(device);
    }
  }

  // Keep recently discovered devices from a full LAN scan visible for up to 30 minutes
  for (const prev of prevDevices) {
    const prevNormMac = normalizeMacAddress(prev.mac || '');
    if (
      seenIds.has(prev.id) ||
      seenIps.has(prev.ip) ||
      (prevNormMac && prevNormMac !== '00:00:00:00:00:00' && seenMacs.has(prevNormMac))
    ) {
      continue;
    }
    if (now - prev.lastSeen < 30 * 60_000) {
      const metaKey = getDeviceMetaKey(prev.mac, prev.ip, prev.id);
      const savedMeta = savedDeviceMeta?.[metaKey];
      nextDevices.push({
        ...prev,
        name: savedMeta?.name || prev.name,
        type: savedMeta?.type || prev.type,
        connectionType: savedMeta?.connectionType || prev.connectionType,
        connectionConfidence: savedMeta?.connectionType ? 'manual' : prev.connectionConfidence,
        trusted: typeof savedMeta?.trusted === 'boolean' ? savedMeta.trusted : prev.trusted,
        isCustomNamed: Boolean(savedMeta?.name) || prev.isCustomNamed,
        online: false,
        inBps: 0,
        outBps: 0,
      });
    }
  }

  return { devices: nextDevices, newDevices };
}

export function mergeEeroDevicesIntoLan(
  prevDevices: NetworkDevice[],
  eeroResult: EeroSyncResult | null,
  savedDeviceMeta?: Record<string, PersistedDeviceMeta>,
  now = Date.now()
): NetworkDevice[] {
  if (!eeroResult?.ok || !Array.isArray(eeroResult.devices)) {
    return prevDevices;
  }

  const eeroByMac = new Map<string, NonNullable<EeroSyncResult['devices']>[number]>();
  const eeroByIp = new Map<string, NonNullable<EeroSyncResult['devices']>[number]>();
  for (const ed of eeroResult.devices) {
    const mac = normalizeMacAddress(ed.mac || '');
    if (mac && mac !== '00:00:00:00:00:00') {
      eeroByMac.set(mac, ed);
    }
    if (ed.ip) {
      eeroByIp.set(ed.ip, ed);
    }
  }

  const gatewayNode = (eeroResult.eeroNodes || []).find((n) => n.isGateway) || eeroResult.eeroNodes?.[0];
  const matchedEeroKeys = new Set<string>();
  const updated: NetworkDevice[] = [];

  for (const dev of prevDevices) {
    const normMac = normalizeMacAddress(dev.mac);
    const isLocalHost = dev.id === 'win-local-host';
    let ed = eeroByMac.get(normMac) || eeroByIp.get(dev.ip);

    // Fallback match for This PC if its local IP hadn't resolved yet before eero synced
    if (!ed && isLocalHost) {
      const localHostBase = (dev.discoveredName || dev.name.replace(/\s*\(This PC\)\s*$/i, ''))
        .trim()
        .toLowerCase();
      if (localHostBase && localHostBase !== 'this windows pc') {
        ed = eeroResult.devices.find((cand) => {
          const h = (cand.hostname || cand.displayName || cand.nickname || '').trim().toLowerCase();
          return h === localHostBase;
        });
      }
    }

    // Enrich gateway router node with eero network / model details
    if (dev.type === 'Router' && gatewayNode && (!ed || dev.ip === gatewayNode.ip)) {
      const metaKey = getDeviceMetaKey(dev.mac, dev.ip, dev.id);
      const savedMeta = savedDeviceMeta?.[metaKey];
      const sources = Array.from(new Set([...(dev.discoverySources || ['ARP']), 'eero Cloud']));
      updated.push({
        ...dev,
        name:
          savedMeta?.name ||
          (gatewayNode.location ? `${gatewayNode.location} (${gatewayNode.model})` : dev.name),
        vendor: 'eero (Amazon)',
        modelName: gatewayNode.model || dev.modelName,
        eeroNodeName: gatewayNode.location || 'Gateway',
        eeroSource: true,
        discoverySources: sources,
      });
      continue;
    }

    if (!ed) {
      updated.push(dev);
      continue;
    }

    const matchKey = ed.mac || ed.ip;
    if (matchKey) matchedEeroKeys.add(matchKey);

    const metaKey = getDeviceMetaKey(normMac || ed.mac, dev.ip || ed.ip, dev.id);
    const savedMeta = savedDeviceMeta?.[metaKey] || savedDeviceMeta?.[`ip:${dev.ip}`];

    const eeroName = (ed.nickname || ed.displayName || ed.hostname || '').trim();
    const nextName = savedMeta?.name
      ? savedMeta.name
      : isLocalHost
        ? dev.name
        : eeroName || dev.name;

    const nextType: NetworkDevice['type'] =
      savedMeta?.type ||
      (isLocalHost
        ? dev.type
        : ed.deviceType && ed.deviceType !== 'Unknown'
          ? ed.deviceType
          : dev.type);

    const nextConn: NetworkDevice['connectionType'] =
      savedMeta?.connectionType || ed.connectionType || dev.connectionType;

    const eeroInBps =
      typeof ed.downMbps === 'number' ? Math.round(ed.downMbps * 125_000) : undefined;
    const eeroOutBps =
      typeof ed.upMbps === 'number' ? Math.round(ed.upMbps * 125_000) : undefined;

    const nextInBps = isLocalHost ? dev.inBps : (eeroInBps ?? dev.inBps);
    const nextOutBps = isLocalHost ? dev.outBps : (eeroOutBps ?? dev.outBps);
    const nextHistory =
      !isLocalHost && (eeroInBps !== undefined || eeroOutBps !== undefined)
        ? [...dev.historyBps.slice(-29), nextInBps + nextOutBps]
        : dev.historyBps;

    const sources = Array.from(new Set([...(dev.discoverySources || ['ARP']), 'eero Cloud']));
    const resolvedIp =
      dev.ip && dev.ip !== '127.0.0.1' ? dev.ip : ed.ip || dev.ip;
    const resolvedMac =
      normMac && normMac !== '00:00:00:00:00:00' && normMac !== 'LOCAL-HOST'
        ? normMac
        : ed.mac || dev.mac;

    updated.push({
      ...dev,
      name: nextName,
      ip: resolvedIp,
      mac: resolvedMac,
      vendor: ed.manufacturer || dev.vendor,
      type: nextType,
      connectionType: nextConn,
      connectionConfidence: savedMeta?.connectionType ? 'manual' : 'confirmed',
      signalDbm: ed.signalDbm ?? dev.signalDbm,
      scoreBars: ed.scoreBars ?? dev.scoreBars,
      rxBitrate: ed.rxBitrate || dev.rxBitrate,
      txBitrate: ed.txBitrate || dev.txBitrate,
      channelWidth: ed.channelWidth || dev.channelWidth,
      eeroProfileName: ed.profileName || dev.eeroProfileName,
      eeroLastActive: ed.lastActive || dev.eeroLastActive,
      isPrivateMac: typeof ed.isPrivate === 'boolean' ? ed.isPrivate : dev.isPrivateMac,
      online: isLocalHost ? true : ed.connected,
      inBps: nextInBps,
      outBps: nextOutBps,
      totalInBytes: !isLocalHost && eeroInBps ? dev.totalInBytes + eeroInBps * 2 : dev.totalInBytes,
      totalOutBytes:
        !isLocalHost && eeroOutBps ? dev.totalOutBytes + eeroOutBps * 2 : dev.totalOutBytes,
      historyBps: nextHistory,
      discoveredName: eeroName || dev.discoveredName,
      discoverySources: sources,
      eeroNodeName: ed.eeroNodeName || dev.eeroNodeName,
      wifiBand: nextConn === 'Ethernet' ? undefined : ed.wifiBand || dev.wifiBand,
      eeroSource: true,
      isGuest: ed.isGuest,
      eeroPaused: ed.paused,
      lastSeen: ed.connected ? now : dev.lastSeen,
    });
  }

  // Deduplicate if a pre-existing LAN row matches win-local-host's newly resolved IP/MAC
  const localEntry = updated.find((d) => d.id === 'win-local-host');
  const localIpSet =
    localEntry && localEntry.ip && localEntry.ip !== '127.0.0.1' ? localEntry.ip : null;
  const localMacSet =
    localEntry && localEntry.mac && localEntry.mac !== 'LOCAL-HOST'
      ? normalizeMacAddress(localEntry.mac)
      : null;

  const deduped = updated.filter((d) => {
    if (d.id === 'win-local-host') return true;
    if (localIpSet && d.ip === localIpSet) return false;
    if (localMacSet && normalizeMacAddress(d.mac) === localMacSet) return false;
    return true;
  });

  // Add connected eero devices not currently visible in Windows' local ARP cache
  const existingIps = new Set(deduped.map((d) => d.ip));
  const existingMacs = new Set(deduped.map((d) => normalizeMacAddress(d.mac)));

  for (const ed of eeroResult.devices) {
    if (!ed.connected) continue;
    const normMac = normalizeMacAddress(ed.mac || '');
    const key = ed.mac || ed.ip;
    if ((key && matchedEeroKeys.has(key)) || (normMac && existingMacs.has(normMac)) || (ed.ip && existingIps.has(ed.ip))) {
      continue;
    }
    if (!ed.ip && !normMac) continue;

    const id = `eero-${(normMac || ed.ip).replace(/[^0-9a-z]/gi, '-').toLowerCase()}`;
    const metaKey = getDeviceMetaKey(normMac, ed.ip, id);
    const savedMeta = savedDeviceMeta?.[metaKey] || (ed.ip ? savedDeviceMeta?.[`ip:${ed.ip}`] : undefined);
    const oui = lookupMacOui(normMac, 'eero Connected Device');
    const inBps = typeof ed.downMbps === 'number' ? Math.round(ed.downMbps * 125_000) : 0;
    const outBps = typeof ed.upMbps === 'number' ? Math.round(ed.upMbps * 125_000) : 0;

    deduped.push({
      id,
      name:
        savedMeta?.name ||
        ed.nickname ||
        ed.displayName ||
        ed.hostname ||
        (ed.manufacturer ? `${ed.manufacturer} Device` : `eero Host (${ed.ip || normMac.slice(-5)})`),
      ip: ed.ip || 'DHCP Pending',
      mac: normMac || '00:00:00:00:00:00',
      vendor: ed.manufacturer || oui.vendor,
      type: savedMeta?.type || (ed.deviceType !== 'Unknown' ? ed.deviceType : oui.likelyType || 'Unknown'),
      connectionType: savedMeta?.connectionType || ed.connectionType,
      connectionConfidence: savedMeta?.connectionType ? 'manual' : 'confirmed',
      signalDbm: ed.signalDbm,
      scoreBars: ed.scoreBars,
      rxBitrate: ed.rxBitrate,
      txBitrate: ed.txBitrate,
      channelWidth: ed.channelWidth,
      eeroProfileName: ed.profileName,
      eeroLastActive: ed.lastActive,
      isPrivateMac: ed.isPrivate,
      online: true,
      trusted: typeof savedMeta?.trusted === 'boolean' ? savedMeta.trusted : true,
      blocked: false,
      firstSeen: now,
      lastSeen: now,
      latencyMs: ed.wireless ? 8 : 2,
      inBps,
      outBps,
      baselineInBps: inBps,
      baselineOutBps: outBps,
      totalInBytes: 0,
      totalOutBytes: 0,
      historyBps: [...Array(29).fill(0), inBps + outBps],
      activeDestinations: [],
      discoveredName: ed.nickname || ed.displayName || ed.hostname || undefined,
      discoverySources: ['eero Cloud'],
      isCustomNamed: Boolean(savedMeta?.name),
      eeroNodeName: ed.eeroNodeName,
      wifiBand: ed.connectionType === 'Ethernet' ? undefined : ed.wifiBand,
      eeroSource: true,
      isGuest: ed.isGuest,
      eeroPaused: ed.paused,
    });
  }

  return deduped;
}
