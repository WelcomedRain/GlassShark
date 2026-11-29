import type { SpeedTestProgress, SpeedTestRunResult } from '../engine/speedTestEngine';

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
  isGateway?: boolean;
  localIp?: string;
  localMac?: string;
  localLinkType?: string;
  localLinkSpeedMbps?: number;
  localWifiSsid?: string;
  localWifiSignalDbm?: number;
  rttMs?: number;
  jitterMs?: number;
  mdnsName?: string;
  ssdpFriendlyName?: string;
  ssdpManufacturer?: string;
  ssdpModel?: string;
  netbiosName?: string;
  openServices?: string[];
  discoverySources?: string[];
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

export interface UpdaterConfig {
  repo: string;
  branch: string;
  autoCheckOnStartup: boolean;
  lastCheckedAt: number | null;
  currentVersion: string;
  installDir?: string;
  lastUpdateLog?: string;
}

export interface UpdateReleaseAsset {
  name: string;
  size: number;
  downloadUrl: string;
  kind: 'exe' | 'zip';
  expectedSha256: string | null;
}

export interface UpdateCommitInfo {
  sha: string;
  message: string;
  date: string | null;
  htmlUrl: string | null;
}

export interface UpdateCheckResult {
  ok: boolean;
  configured: boolean;
  repo?: string;
  branch?: string;
  currentVersion: string;
  latestVersion?: string;
  updateAvailable?: boolean;
  hasRelease?: boolean;
  publishedAt?: string | null;
  releaseNotes?: string;
  releaseUrl?: string | null;
  asset?: UpdateReleaseAsset | null;
  latestCommit?: UpdateCommitInfo | null;
  message?: string;
  error?: string;
}

export interface UpdateProgress {
  phase: 'downloading' | 'installing';
  percent: number;
  receivedBytes: number;
  totalBytes: number;
  sha256?: string;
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
  windowHideToTray: () => Promise<boolean>;
  windowToggleFullscreen: () => Promise<boolean>;
  windowRestore: () => Promise<boolean>;
  windowSetViewMode: (mode: 'expanded' | 'focus' | 'compact') => Promise<boolean>;
  updateTrayBadge: (unreadAlertsCount: number, isSnoozed: boolean) => Promise<boolean>;
  getUpdaterConfig: () => Promise<UpdaterConfig>;
  saveUpdaterConfig: (
    patch: Partial<Pick<UpdaterConfig, 'repo' | 'branch' | 'autoCheckOnStartup'>>
  ) => Promise<UpdaterConfig>;
  checkForUpdates: (repo?: string) => Promise<UpdateCheckResult>;
  downloadAndInstallUpdate: (payload: {
    downloadUrl: string;
    assetName: string;
    expectedSha256: string | null;
  }) => Promise<{ ok: boolean; action?: string; sha256?: string; error?: string }>;
  onUpdateProgress: (callback: (progress: UpdateProgress) => void) => () => void;
  onTrayAction: (callback: (action: string) => void) => () => void;
  runSpeedTest: () => Promise<SpeedTestRunResult>;
  cancelSpeedTest: () => Promise<boolean>;
  onSpeedTestProgress: (callback: (progress: SpeedTestProgress) => void) => () => void;
}

declare global {
  interface Window {
    glasssharkDesktop?: GlassSharkDesktopApi;
  }
}

export {};
