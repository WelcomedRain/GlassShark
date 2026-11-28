export interface WindowsBridgeConnection {
  pid: number;
  localAddress: string;
  localPort: number;
  remoteAddress: string;
  remotePort: number;
  state: string;
  proto: 'TCP' | 'UDP';
}

export interface WindowsBridgeProcess {
  pid: number;
  name: string;
  path: string;
  company: string;
  description: string;
  signed: boolean;
  publisher: string;
  cpuSec: number;
  ramMB: number;
}

export interface WindowsBridgeDnsEntry {
  domain: string;
  data: string;
  type: number;
  status: number;
  ttl: number;
}

export interface WindowsBridgeNeighbor {
  ip: string;
  mac: string;
  state: string;
  iface: string;
  hostname?: string;
}

export interface WindowsBridgeFirewallRule {
  name: string;
  enabled: boolean;
  direction: string;
  action: string;
}

export interface WindowsNetworkSnapshot {
  supported: boolean;
  platform: string;
  timestamp?: number;
  hostname?: string;
  totalInBps?: number;
  totalOutBps?: number;
  packetsInPerSec?: number;
  packetsOutPerSec?: number;
  connections?: WindowsBridgeConnection[];
  processes?: WindowsBridgeProcess[];
  dnsCache?: WindowsBridgeDnsEntry[];
  neighbors?: WindowsBridgeNeighbor[];
  firewallRules?: WindowsBridgeFirewallRule[];
}

export interface WindowsHardwareSnapshot {
  supported: boolean;
  timestamp?: number;
  cpuPct?: number;
  cpuClockGhz?: number;
  cpuCores?: number;
  ramUsedGB?: number;
  ramTotalGB?: number;
  gpuName?: string;
  vramTotalGB?: number;
  diskUsedGB?: number;
  diskTotalGB?: number;
  nicName?: string;
  nicLinkMbps?: number;
  uptimeSeconds?: number;
  processes?: {
    pid: number;
    name: string;
    ramMB: number;
    cpuPct: number;
  }[];
}

export interface DesktopFirewallResult {
  ok: boolean;
  error?: string;
  rules?: string[];
  resolvedIps?: string[];
  lockdownEnabled?: boolean;
}

export interface GlassSharkDesktopApi {
  isDesktop: boolean;
  isWindows: boolean;
  platform: string;
  checkAdmin: () => Promise<boolean>;
  relaunchAsAdmin: () => Promise<DesktopFirewallResult>;
  pollNetworkSnapshot: () => Promise<WindowsNetworkSnapshot>;
  pollHardwareSnapshot: () => Promise<WindowsHardwareSnapshot>;
  scanLanNeighbors: () => Promise<WindowsBridgeNeighbor[]>;
  blockApp: (ruleId: string, programPath: string) => Promise<DesktopFirewallResult>;
  unblockApp: (ruleId: string) => Promise<DesktopFirewallResult>;
  addCustomRule: (
    ruleId: string,
    target: string,
    targetType: 'ip' | 'domain' | 'port',
    direction: 'inbound' | 'outbound' | 'both'
  ) => Promise<DesktopFirewallResult>;
  removeCustomRule: (ruleId: string) => Promise<DesktopFirewallResult>;
  setLockdownMode: (enabled: boolean) => Promise<DesktopFirewallResult>;
  windowMinimize: () => Promise<boolean>;
  windowToggleFullscreen: () => Promise<boolean>;
  windowRestore: () => Promise<boolean>;
  updateTrayBadge: (unreadAlertsCount: number, isSnoozed: boolean) => Promise<boolean>;
  onTrayAction: (callback: (action: string) => void) => () => void;
}

declare global {
  interface Window {
    glasssharkDesktop?: GlassSharkDesktopApi;
  }
}

export {};
