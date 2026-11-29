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
  WindowsBridgeNeighbor,
  WindowsNetworkSnapshot,
} from '../types/desktop';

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
}

export interface PersistedDeviceMeta {
  name?: string;
  trusted?: boolean;
  type?: NetworkDevice['type'];
}

export function normalizeMacAddress(mac: string): string {
  return String(mac || '')
    .trim()
    .replace(/-/g, ':')
    .toUpperCase();
}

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

const OUI_VENDOR_MAP: Record<string, string> = {
  '00:03:93': 'Apple',
  '00:1C:B3': 'Apple',
  '00:25:00': 'Apple',
  '28:CF:DA': 'Apple',
  '3C:07:54': 'Apple',
  '60:03:08': 'Apple',
  '7C:D1:C3': 'Apple',
  '88:66:A5': 'Apple',
  'A4:83:E7': 'Apple',
  'AC:BC:32': 'Apple',
  'D0:81:7A': 'Apple',
  'F0:18:98': 'Apple',
  'F4:5C:89': 'Apple',
  '00:16:32': 'Samsung',
  '10:1D:C0': 'Samsung',
  '34:23:BA': 'Samsung',
  '50:CC:F8': 'Samsung',
  '78:47:1D': 'Samsung',
  '94:35:0A': 'Samsung',
  'A0:82:1F': 'Samsung',
  'CC:07:AB': 'Samsung',
  '00:1A:11': 'Google',
  '1C:F2:9A': 'Google Nest',
  '30:FD:38': 'Google',
  '54:60:09': 'Google',
  'F4:F5:D8': 'Google',
  'F4:F5:E8': 'Google',
  '00:FC:8B': 'Amazon',
  '18:74:2E': 'Amazon',
  '34:D2:70': 'Amazon',
  '44:65:0D': 'Amazon',
  '68:54:FD': 'Amazon',
  '74:C2:46': 'Amazon',
  'A0:02:DC': 'Amazon',
  'FC:65:DE': 'Amazon',
  '00:1B:21': 'Intel',
  '3C:97:0E': 'Intel / Lenovo',
  '5C:E0:C5': 'Intel',
  '80:86:F2': 'Intel',
  'A4:4C:C8': 'Dell',
  'D4:BE:D9': 'Dell',
  'F8:B1:56': 'Dell',
  '00:17:A4': 'HP',
  '3C:D9:2B': 'HP',
  'B4:B5:2F': 'HP',
  '00:0D:3A': 'Microsoft',
  '28:18:78': 'Microsoft',
  '7C:1E:52': 'Microsoft',
  '04:D4:C4': 'ASUS',
  '1C:87:2C': 'ASUS',
  '2C:FD:A1': 'ASUS',
  '50:46:5D': 'ASUS',
  '14:CC:20': 'TP-Link',
  '50:C7:BF': 'TP-Link',
  '98:DA:C4': 'TP-Link',
  'B0:BE:76': 'TP-Link',
  'C0:25:E9': 'TP-Link',
  '00:14:6C': 'NETGEAR',
  '20:E5:2A': 'NETGEAR',
  'A4:2B:8C': 'NETGEAR',
  'C0:3F:0E': 'NETGEAR',
  '00:15:6D': 'Ubiquiti',
  '24:5A:4C': 'Ubiquiti',
  '44:D9:E7': 'Ubiquiti',
  '74:83:C2': 'Ubiquiti',
  '80:2A:A8': 'Ubiquiti',
  'F0:9F:C2': 'Ubiquiti',
  '4C:01:43': 'eero',
  '70:B3:D5': 'eero',
  '00:0E:58': 'Sonos',
  '5C:AA:FD': 'Sonos',
  '78:28:CA': 'Sonos',
  'B8:E9:37': 'Sonos',
  '08:05:81': 'Roku',
  'AC:3A:7A': 'Roku',
  'B0:A7:37': 'Roku',
  'D8:31:34': 'Roku',
  '00:1E:75': 'LG Electronics',
  '34:4D:F7': 'LG Electronics',
  'A8:23:FE': 'LG Electronics',
  '00:04:1F': 'Sony',
  'AC:9B:0A': 'Sony',
  'FC:0F:E6': 'Sony',
  '00:1F:32': 'Nintendo',
  '98:B6:E9': 'Nintendo',
  'B8:27:EB': 'Raspberry Pi',
  'DC:A6:32': 'Raspberry Pi',
  'E4:5F:01': 'Raspberry Pi',
  '24:0A:C4': 'Espressif IoT',
  '30:AE:A4': 'Espressif IoT',
  '7C:9E:BD': 'Espressif IoT',
  '84:CC:A8': 'Espressif IoT',
  '00:17:88': 'Philips Hue',
  'EC:B5:FA': 'Philips Hue',
  '00:11:32': 'Synology',
  '24:5E:BE': 'QNAP',
  '00:1B:A9': 'Brother',
  '00:26:AB': 'Epson',
  '18:0C:AC': 'Canon',
  '2C:AA:8E': 'Wyze',
  '34:3E:A4': 'Ring',
  '48:B0:2D': 'NVIDIA',
};

export function lookupMacVendor(mac: string, fallback = 'Local Network Device'): string {
  const norm = normalizeMacAddress(mac);
  if (!/^[0-9A-F]{2}(:[0-9A-F]{2}){5}$/.test(norm)) return fallback;
  const prefix = norm.slice(0, 8);
  if (OUI_VENDOR_MAP[prefix]) return OUI_VENDOR_MAP[prefix];
  const firstOctet = parseInt(norm.slice(0, 2), 16);
  if (!Number.isNaN(firstOctet) && (firstOctet & 0x02) !== 0) {
    return 'Private / Randomized MAC (Mobile)';
  }
  return fallback;
}

function inferDeviceType(
  isGateway: boolean,
  hostname: string,
  vendor: string
): NetworkDevice['type'] {
  if (isGateway) return 'Router';
  const hay = `${hostname} ${vendor}`.toLowerCase();
  if (/(router|gateway|eero|ubiquiti|netgear|tp-link|linksys|orbi)/.test(hay)) return 'Router';
  if (/(synology|qnap|nas|truenas|plex-server)/.test(hay)) return 'NAS';
  if (/(roku|sonos|apple-?tv|chromecast|firetv|shield|lg |samsung-?tv|sony|nintendo|xbox|playstation)/.test(hay)) {
    return 'Media';
  }
  if (/(iphone|ipad|pixel|galaxy|android|mobile|randomized mac|phone)/.test(hay)) return 'Phone';
  if (/(macbook|thinkpad|surface|laptop|xps|zenbook)/.test(hay)) return 'Laptop';
  if (/(espressif|hue|wyze|ring|nest|echo|tuya|cam|thermostat|plug|iot|raspberry|printer|brother|epson|canon)/.test(hay)) {
    return 'IoT';
  }
  if (/(desktop|workstation|pc|dell|hp|lenovo|asus|intel|microsoft)/.test(hay)) return 'Workstation';
  return 'Unknown';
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
    } else {
      grouped.set(key, { proc, conns: [c] });
    }
  }

  const totalSockets = Math.max(1, connections.length);
  const nextApps: NetworkApp[] = [];
  const seenKeys = new Set<string>();
  const newApps: NetworkApp[] = [];
  const suspiciousNewApps: NetworkApp[] = [];
  const frames: CapturedFrame[] = [];
  let frameNo = frameCounterStart;

  for (const [key, { proc, conns }] of grouped.entries()) {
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

    // Distribute live Windows NIC throughput proportionally across active sockets
    const socketShare = conns.length / totalSockets;
    const appInBps = firewallState === 'blocked' ? 0 : Math.round(totalInBps * socketShare);
    const appOutBps = firewallState === 'blocked' ? 0 : Math.round(totalOutBps * socketShare);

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
        const share = 1 / Math.max(1, conns.length);
        const hIn = Math.round(appInBps * share);
        const hOut = Math.round(appOutBps * share);
        hostMap.set(hostKey, {
          id: prevHost?.id || `wh-${hashString(`${key}-${hostKey}`).toString(36)}`,
          ip: c.remoteAddress,
          hostname,
          country: isPrivateIp(c.remoteAddress) ? 'Local Network' : 'Internet',
          countryCode: isPrivateIp(c.remoteAddress) ? 'LAN' : 'US',
          asn: isPrivateIp(c.remoteAddress) ? 'Private LAN' : 'Live Windows Socket',
          port: c.remotePort,
          protocol,
          inBps: prevHost?.blocked ? 0 : hIn,
          outBps: prevHost?.blocked ? 0 : hOut,
          totalBytes: (prevHost?.totalBytes || 0) + (prevHost?.blocked ? 0 : (hIn + hOut) * 2),
          suspicious: isSuspiciousPort,
          blocked: prevHost?.blocked || false,
          lastActive: now,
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
      sha256: prev?.sha256 || `win-pid-${proc.pid}`,
      category: classifyAppCategory(displayName, proc.path),
      pid: proc.pid,
      firewallState,
      riskLevel,
      riskReason,
      inBps: appInBps,
      outBps: appOutBps,
      totalInBytes: (prev?.totalInBytes || 0) + appInBps * 2,
      totalOutBytes: (prev?.totalOutBytes || 0) + appOutBps * 2,
      baselineInBps: Math.max(1024, appInBps),
      baselineOutBps: Math.max(512, appOutBps),
      activeConnections: firewallState === 'blocked' ? 0 : conns.length,
      hosts,
      firstSeen: prev?.firstSeen || now,
      lastSeen: now,
      color: prev?.color || colorForKey(key),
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

  // Merge live Windows DNS client cache records
  const existingDnsKeys = new Set(prevDns.map((d) => `${d.domain}:${d.resolvedIp}`));
  const nextDns: DnsQueryRecord[] = [...prevDns];
  for (const entry of dnsCache) {
    const k = `${entry.domain}:${entry.data}`;
    if (existingDnsKeys.has(k)) continue;
    existingDnsKeys.add(k);
    const qType: DnsQueryRecord['queryType'] =
      entry.type === 28 ? 'AAAA' : entry.type === 65 ? 'HTTPS' : 'A';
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
      country: isPrivateIp(entry.data) ? 'Local Network' : 'Internet',
      countryCode: isPrivateIp(entry.data) ? 'LAN' : 'US',
      riskLevel: 'safe',
    });
  }

  const { devices, newDevices } = mergeWindowsLanNeighbors(
    neighbors,
    prevDevices,
    snapshot.hostname || 'This Windows PC',
    totalInBps,
    totalOutBps,
    now,
    savedDeviceMeta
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
  };
}

export function mergeWindowsLanNeighbors(
  neighbors: WindowsBridgeNeighbor[],
  prevDevices: NetworkDevice[],
  localHostname: string,
  localInBps: number,
  localOutBps: number,
  now: number,
  savedDeviceMeta?: Record<string, PersistedDeviceMeta>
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
  const seenIds = new Set<string>(['win-local-host']);

  // Detect local PC LAN IP if reported by the LAN sweep
  const detectedLocalIp = neighbors.find((n) => n.localIp)?.localIp;

  // Always represent this Windows 11 host cleanly
  const selfPrev = prevDevices.find((d) => d.id === 'win-local-host');
  const selfMeta =
    savedDeviceMeta?.[getDeviceMetaKey(selfPrev?.mac, detectedLocalIp || selfPrev?.ip, 'win-local-host')];
  const selfIp = detectedLocalIp || selfPrev?.ip || '127.0.0.1';
  seenIps.add(selfIp);

  nextDevices.push({
    id: 'win-local-host',
    name: selfMeta?.name || selfPrev?.name || `${localHostname} (This PC)`,
    ip: selfIp,
    mac: selfPrev?.mac || 'LOCAL-HOST',
    vendor: 'Microsoft Windows 11',
    type: selfMeta?.type || selfPrev?.type || 'Workstation',
    connectionType: 'Ethernet',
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
    activeDestinations: selfPrev?.activeDestinations || [],
  });

  for (const n of neighbors) {
    if (!n.ip || seenIps.has(n.ip)) continue;
    seenIps.add(n.ip);
    const mac = normalizeMacAddress(n.mac || '00-00-00-00-00-00');
    const prev = prevByMac.get(mac) || prevByIp.get(n.ip);
    const isLikelyGateway = Boolean(n.isGateway) || n.ip.endsWith('.1') || n.ip.endsWith('.254');
    const isWifi = (n.iface || '').toLowerCase().includes('wi-fi');
    const id = prev?.id || `lan-${n.ip.replace(/[^0-9a-z]/gi, '-')}`;
    const metaKey = getDeviceMetaKey(mac, n.ip, id);
    const savedMeta = savedDeviceMeta?.[metaKey] || savedDeviceMeta?.[`ip:${n.ip}`];

    const resolvedVendor = lookupMacVendor(
      mac,
      isLikelyGateway ? 'Local Router / Gateway' : `LAN Host (${n.state || 'ARP'})`
    );
    const cleanHostname = (n.hostname || '').trim();
    const defaultName =
      cleanHostname ||
      (isLikelyGateway
        ? `Router / Gateway (${n.ip})`
        : resolvedVendor !== 'Local Network Device' && !resolvedVendor.startsWith('LAN Host')
          ? `${resolvedVendor} (${n.ip.split('.').pop()})`
          : `Network Device (${n.ip})`);

    const inferredType = inferDeviceType(isLikelyGateway, cleanHostname, resolvedVendor);

    const device: NetworkDevice = {
      id,
      name: savedMeta?.name || prev?.name || defaultName,
      ip: n.ip,
      mac,
      vendor:
        resolvedVendor !== 'Local Network Device' && !resolvedVendor.startsWith('LAN Host')
          ? resolvedVendor
          : prev?.vendor || resolvedVendor,
      type: savedMeta?.type || prev?.type || inferredType,
      connectionType: isWifi ? 'Wi-Fi 6' : 'Ethernet',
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
      latencyMs: isLikelyGateway ? 2 : 6,
      inBps: prev?.inBps || 0,
      outBps: prev?.outBps || 0,
      baselineInBps: 0,
      baselineOutBps: 0,
      totalInBytes: prev?.totalInBytes || 0,
      totalOutBytes: prev?.totalOutBytes || 0,
      historyBps: prev?.historyBps || Array(30).fill(0),
      activeDestinations: prev?.activeDestinations || [],
    };
    seenIds.add(device.id);
    nextDevices.push(device);
    if (!prev && !isLikelyGateway) {
      newDevices.push(device);
    }
  }

  // Keep recently discovered devices from a full LAN scan visible for up to 30 minutes
  for (const prev of prevDevices) {
    if (seenIds.has(prev.id) || seenIps.has(prev.ip)) continue;
    if (now - prev.lastSeen < 30 * 60_000) {
      const metaKey = getDeviceMetaKey(prev.mac, prev.ip, prev.id);
      const savedMeta = savedDeviceMeta?.[metaKey];
      nextDevices.push({
        ...prev,
        name: savedMeta?.name || prev.name,
        type: savedMeta?.type || prev.type,
        trusted: typeof savedMeta?.trusted === 'boolean' ? savedMeta.trusted : prev.trusted,
        online: false,
        inBps: 0,
        outBps: 0,
      });
    }
  }

  return { devices: nextDevices, newDevices };
}
