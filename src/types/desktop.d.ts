import type {
  SpeedTestMode,
  SpeedTestProgress,
  SpeedTestRunResult,
} from '../engine/speedTestEngine';

export interface WindowsBridgeConnectionGeo {
  country: string;
  countryCode: string;
  city: string;
  lat: number | null;
  lon: number | null;
  asn: string;
  isVpn: boolean;
}

export interface WindowsBridgeConnection {
  pid: number;
  localAddress: string;
  localPort: number;
  remoteAddress: string;
  remotePort: number;
  state: string;
  proto: 'TCP' | 'UDP';
  geo?: WindowsBridgeConnectionGeo;
}

export interface WindowsVpnStatus {
  active: boolean;
  adapterName: string;
  provider: string;
  interfaceIp: string;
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
  vpnStatus?: WindowsVpnStatus;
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
  localIp?: string;
  localMac?: string;
  vpnStatus?: WindowsVpnStatus;
  totalInBps?: number;
  totalOutBps?: number;
  packetsInPerSec?: number;
  packetsOutPerSec?: number;
  /** Cumulative discarded packets across adapters since they came up, not a rate. */
  packetDrops?: number;
  connections?: WindowsBridgeConnection[];
  processes?: WindowsBridgeProcess[];
  dnsCache?: WindowsBridgeDnsEntry[];
  neighbors?: WindowsBridgeNeighbor[];
  firewallRules?: WindowsBridgeFirewallRule[];
  etw?: WindowsEtwSnapshot;
}

/**
 * One measured interval from the ETW helper, per process and per flow. Bytes
 * here are payload only: the provider raises no event for a bare ACK and does
 * not count protocol headers, so received totals reconcile closely against the
 * adapter counters while sent totals are far below them.
 */
export interface WindowsEtwRow {
  /** Owning process id, as reported by the kernel at the time of the event. */
  pid: number;
  /** IP protocol number: 6 TCP, 17 UDP. */
  p: number;
  /**
   * Local address. `0.0.0.0` or `::` means the provider did not carry one — a
   * received multicast datagram names the group, not the receiver.
   */
  la: string;
  lp: number;
  ra: string;
  rp: number;
  /** Payload bytes received and sent during the interval. */
  in: number;
  out: number;
  /** Event counts, which is what protocol overhead must be derived from. */
  ie: number;
  oe: number;
  /** Retransmitted bytes, present only when non-zero. Never folded into `out`. */
  rx?: number;
  rxe?: number;
}

export interface WindowsEtwSnapshot {
  /** A recent bucket arrived. False is normal, not an error — see `reason`. */
  available: boolean;
  phase?: 'idle' | 'starting' | 'running' | 'retrying' | 'permanent-failure' | 'stopped' | 'error';
  /**
   * Why there is no measurement. `not_elevated` is the common one and means the
   * app must keep showing the estimate path, never zeros.
   */
  reason?:
    | 'not_elevated'
    | 'unsupported_os'
    | 'provider_unavailable'
    | 'session_start_failed'
    | 'helper_missing'
    | 'spawn_failed'
    | 'exited'
    | 'stale'
    | 'bridge_error'
    | 'unknown'
    | null;
  detail?: string | null;
  intervalMs?: number;
  bucketTs?: number | null;
  bucketAgeMs?: number | null;
  bucketDurationMs?: number | null;
  rows: WindowsEtwRow[];
  /** Rows beyond the retention cap were dropped; totals are low. */
  rowsTruncated: boolean;
  /**
   * ETW's own dropped-event counter. Non-zero means the byte totals are LOW and
   * the UI must say so rather than present a shortfall as measured fact.
   */
  lost: number;
  events?: number;
  helperRssMb?: number;
  bucketsSeen?: number;
  restarts?: number;
  unparseableLines?: number;
  exePath?: string | null;
}

export interface WindowsHardwareSnapshot {
  supported: boolean;
  timestamp?: number;
  cpuPct?: number;
  /** Measured user/kernel split, not a fixed ratio of cpuPct. */
  cpuUserPct?: number;
  cpuSysPct?: number;
  /** Base frequency times the performance ratio, so boost is included. */
  cpuClockGhz?: number;
  cpuCores?: number;
  /** Per-core busy percentage, in core-index order. */
  cores?: number[];
  ramUsedGB?: number;
  ramTotalGB?: number;
  /**
   * The following are null when Windows does not expose them without a vendor
   * SDK, rather than being filled with a plausible-looking number. CPU
   * temperature has no null-free source at all: ACPI thermal zones read
   * UNAVAILABLE on consumer hardware, so it is not published.
   */
  ramCachedGB?: number | null;
  ramSwapGB?: number | null;
  gpuName?: string;
  /**
   * Every GPU figure below comes from nvidia-smi, which ships with the NVIDIA
   * display driver, or is null. `gpuSensorSource` is the one field the UI needs
   * to decide whether to offer a GPU view at all; `gpuSensorReason` says why it
   * cannot, for a machine with no NVIDIA card.
   */
  gpuSensorSource?: 'nvidia-smi' | null;
  gpuSensorReason?: string | null;
  gpuCount?: number;
  gpuPct?: number | null;
  gpuTempC?: number | null;
  gpuPowerW?: number | null;
  gpuClockMhz?: number | null;
  gpuMemClockMhz?: number | null;
  gpuFanPct?: number | null;
  vramUsedGB?: number | null;
  /**
   * Only nvidia-smi is trusted for this. Win32_VideoController.AdapterRAM
   * reported 4.29 GB for a 24 GB card, so with no NVIDIA driver the app
   * publishes no total rather than a wrong one.
   */
  vramTotalGB?: number | null;
  /**
   * Board and CPU sensors, read from LibreHardwareMonitor over loopback when
   * the user happens to run it. Windows exposes none of these without a kernel
   * driver, which this app does not ship, so they are null on most machines and
   * the page simply omits them. `boardSensorSource` is the flag the UI reads.
   */
  boardSensorSource?: 'librehardwaremonitor' | null;
  cpuTempC?: number | null;
  cpuPackageW?: number | null;
  gpuHotSpotTempC?: number | null;
  vrmTempC?: number | null;
  pchTempC?: number | null;
  systemDriveTempC?: number | null;
  systemDriveName?: string | null;
  /** Null on the first poll, which has no previous sample to delta against. */
  diskReadMBs?: number | null;
  diskWriteMBs?: number | null;
  /** Time not idle on the busiest single drive, not an average across drives. */
  diskBusyPct?: number | null;
  /** Average requests outstanding since the last poll, on the longest-queued drive. */
  diskQueue?: number | null;
  diskUsedGB?: number;
  diskTotalGB?: number;
  disks?: {
    drive: string;
    usedGB: number;
    totalGB: number;
  }[];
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
  checkIntervalMinutes: number;
  autoInstallUpdates: boolean;
  lastCheckedAt: number | null;
  currentVersion: string;
  installDir?: string;
  lastUpdateLog?: string;
}

export interface HistoryBucket {
  t: number;
  in: number;
  out: number;
  obs: number;
}

export interface HistoryAppRow {
  k: string;
  n: string;
  in: number;
  out: number;
}

export interface HistoryQueryResult {
  buckets: HistoryBucket[];
  apps: HistoryAppRow[];
  /** The wire: what the adapters counted, headers and bare ACKs included. */
  totals: { in: number; out: number };
  /**
   * The sum of the app rows -- what an owner could be named for. Always <=
   * `totals`; the gap is protocol traffic belonging to no application.
   *
   * This is the denominator for every proportion on the Usage page, so that
   * the shares add to 100% (Gene's decision, 2026-12-12).
   */
  attributed: { in: number; out: number };
  coverage: {
    observedSec: number;
    spanSec: number;
    firstSampleAt: number | null;
  };
  /** How many of the attributed bytes were socket-share guesses, not measured. */
  apportionedBytes: number;
  /**
   * 0..1, the measured fraction of the attributed total. A range is rarely
   * all one or all the other -- ETW needs elevation and can stop and start --
   * so prefer this over `estimated` when the wording should reflect degree.
   */
  measuredShare: number;
  /** True if ANY byte in range was apportioned. Coarse by design; see measuredShare. */
  estimated: boolean;
}

export interface HistoryStatsResult {
  firstSampleAt: number | null;
  months: string[];
  bytesOnDisk: number;
  retentionMonths: number;
}

export interface UpdateStatusEvent {
  updateAvailable: boolean;
  latestVersion: string | null;
  currentVersion?: string;
  releaseNotes?: string;
  publishedAt?: string | null;
  asset?: UpdateReleaseAsset | null;
  shouldPrompt?: boolean;
  autoInstalling?: boolean;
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
  phase: 'downloading' | 'extracting' | 'installing';
  percent: number;
  receivedBytes: number;
  totalBytes: number;
  sha256?: string;
}

export interface EeroStatus {
  connected: boolean;
  pendingVerification: boolean;
  identifier: string;
  networkName: string;
  lastSyncedAt: number | null;
  eeroNodesCount: number;
  deviceCount: number;
  encryptionAvailable: boolean;
}

export interface EeroNodeInfo {
  id: string;
  location: string;
  model: string;
  isGateway: boolean;
  ip: string;
  mac: string;
  status: string;
  connectedClientsCount: number;
  wired: boolean;
}

export interface EeroDeviceInfo {
  mac: string;
  ip: string;
  nickname: string;
  hostname: string;
  displayName: string;
  manufacturer: string;
  deviceType:
    | 'Router'
    | 'Workstation'
    | 'Laptop'
    | 'Phone'
    | 'NAS'
    | 'Media'
    | 'IoT'
    | 'Printer'
    | 'Unknown';
  rawDeviceType?: string;
  connected: boolean;
  wireless: boolean;
  connectionType: 'Ethernet' | 'Wi-Fi 6E' | 'Wi-Fi 6' | 'Wi-Fi 5' | 'Wi-Fi';
  wifiBand?: '6 GHz' | '5 GHz' | '2.4 GHz';
  signalDbm?: number;
  scoreBars?: number;
  eeroNodeName?: string;
  isGuest: boolean;
  isPrivate: boolean;
  paused: boolean;
  downMbps?: number;
  upMbps?: number;
  rxBitrate?: string;
  txBitrate?: string;
  channelWidth?: string;
  profileName?: string;
  lastActive?: string;
}

export interface EeroSyncResult {
  ok: boolean;
  verified?: boolean;
  sessionExpired?: boolean;
  networkName?: string;
  wanIp?: string;
  syncedAt?: number;
  eeroNodes?: EeroNodeInfo[];
  devices?: EeroDeviceInfo[];
  status?: EeroStatus;
  message?: string;
  error?: string;
}

export type AiProviderId = 'gemini' | 'openai' | 'claude' | 'ollama';

export interface AiAnalystConfig {
  enabled: boolean;
  provider: AiProviderId;
  model: string;
  ollamaUrl: string;
  redactSensitive: boolean;
  macOuiOnly: boolean;
  hasApiKey: boolean;
  encryptionAvailable: boolean;
}

export interface AiAnalystConfigPatch {
  enabled?: boolean;
  provider?: AiProviderId;
  model?: string;
  ollamaUrl?: string;
  redactSensitive?: boolean;
  macOuiOnly?: boolean;
  apiKey?: string;
  clearApiKey?: boolean;
}

export interface AiTestConnectionResult {
  ok: boolean;
  provider?: AiProviderId;
  model?: string;
  latencyMs?: number;
  message?: string;
  error?: string;
}

export interface AiEvaluationMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface AiEvaluationResult {
  ok: boolean;
  needsSetup?: boolean;
  verdict?: 'likely-benign' | 'needs-investigation' | 'high-risk';
  confidence?: 'Low' | 'Medium' | 'High';
  summary?: string;
  redFlags?: string[];
  benignSignals?: string[];
  recommendedSteps?: string[];
  replyText?: string;
  provider?: AiProviderId;
  model?: string;
  latencyMs?: number;
  error?: string;
}

/** What the memo is recording, captured when it was written. */
export type DecisionNoteKind = 'blocked' | 'allowed' | 'trusted' | 'noted';

/**
 * Why an application was allowed or blocked, in the user's own words. Keyed by
 * `getTrustedAppKey`, which anchors it to the executable path — the same thing
 * a Windows Defender Firewall rule is anchored to. These are GlassShark's own
 * records and are removed when GlassShark is uninstalled.
 */
export interface DecisionNote {
  text: string;
  /** What the app was called when the note was written. */
  appName: string;
  /** The exact path at the time, which the key may have normalized. */
  path: string;
  decision: DecisionNoteKind;
  createdAt: number;
  updatedAt: number;
}

export interface DesktopIntegrationStatus {
  hasDesktopShortcut: boolean;
  /** HKCU Run entry. Cannot start GlassShark elevated — see `elevatedStartup`. */
  startWithWindows: boolean;
  desktopShortcutPath: string;
  isPackaged: boolean;
  /** Whether GlassShark is running with Administrator rights right now. */
  isAdmin: boolean;
  /** False off Windows, where there is no Task Scheduler to use. */
  elevatedStartupSupported: boolean;
  /** A logon Scheduled Task with RunLevel HighestAvailable is registered. */
  elevatedStartup: boolean;
  elevatedStartupTaskName: string;
  /** What the registered task actually launches, so a stale path is visible. */
  elevatedStartupTaskCommand: string | null;
  /** False when the task points somewhere other than this executable. */
  elevatedStartupPathMatches: boolean;
  executablePath: string;
  /** What the window's X button does. See `ShortcutAudit` for why it matters. */
  closeAction: CloseAction;
  shortcuts: ShortcutAudit;
}

/**
 * 'tray' hides the window and drops its taskbar button; 'taskbar' minimises
 * instead, keeping the button alive.
 *
 * The choice matters because GlassShark is manifested `highestAvailable`. With
 * no window to activate, a click on the pinned taskbar button makes Windows run
 * the shortcut's target, which for an elevated app means a UAC prompt and a
 * fresh launch. A minimised window stays bound to that button and just
 * restores.
 */
export type CloseAction = 'tray' | 'taskbar';

/**
 * Which recorded resolution a read came from. `fine` is one point per 10
 * seconds over the last week; `coarse` is one per minute over the last 60
 * days and carries a peak alongside each mean, because a 60-second mean hides
 * exactly the kind of brief spike that makes a machine feel slow.
 */
export type VitalsTier = 'fine' | 'coarse';

/**
 * One recorded sample of the machine's vital signs.
 *
 * Every field may be `null`: GlassShark records what the machine actually
 * reports and nothing else, so a box with no NVIDIA card has no GPU figures
 * and a box without LibreHardwareMonitor running has no CPU temperature.
 */
export interface VitalsSample {
  cpuPct: number | null;
  cpuUserPct: number | null;
  cpuKernelPct: number | null;
  cpuClockGHz: number | null;
  cpuTempC: number | null;
  ramUsedGB: number | null;
  /** Near-constant, but recorded so a stored figure can become a percentage. */
  ramTotalGB: number | null;
  ramCachedGB: number | null;
  swapUsedGB: number | null;
  diskReadMBs: number | null;
  diskWriteMBs: number | null;
  /** Busiest single drive. Absent in history recorded before 1.0.45. */
  diskBusyPct: number | null;
  /** Longest-queued drive. Absent in history recorded before 1.0.45. */
  diskQueue: number | null;
  gpuPct: number | null;
  gpuTempC: number | null;
  vramUsedGB: number | null;
  gpuPowerW: number | null;
  netInMbps: number | null;
  netOutMbps: number | null;
}

/**
 * A row as read back. Numeric fields are `NaN` where the machine reported
 * nothing, which `Number.isFinite` separates from a real zero. Coarse rows
 * additionally carry `<field>Max`, the peak within that minute.
 */
export type VitalsRow = { t: number } & Record<string, number>;

export interface ShortcutRecord {
  /** Full path of the .lnk file. */
  path: string;
  location: 'desktop' | 'start-menu' | 'pinned' | 'startup';
  locationLabel: string;
  name: string;
  /** The executable this shortcut launches. */
  target: string;
  targetExists: boolean;
  /** The target is not the executable currently running. */
  stale: boolean;
}

export interface ShortcutAudit {
  /** False off Windows, where there are no .lnk shortcuts to audit. */
  supported: boolean;
  shortcuts: ShortcutRecord[];
  staleCount: number;
  /** Stale shortcuts whose target no longer exists, so they launch nothing. */
  brokenCount: number;
  /** The audit itself could not run; say so rather than claiming all is well. */
  unavailable?: boolean;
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
  windowSetViewMode: (
    mode: 'expanded' | 'focus' | 'dashboard' | 'compact',
    focusTab?: string
  ) => Promise<boolean>;
  windowFitBounds: (width: number, height: number) => Promise<boolean>;
  focusOpenAllWidgets: (excludeTab?: string) => Promise<boolean>;
  focusCloseAllWidgets: () => Promise<boolean>;
  focusExpandTab: (tab: string) => Promise<boolean>;
  geoIpGetEnabled: () => Promise<boolean>;
  geoIpSetEnabled: (enabled: boolean) => Promise<boolean>;
  updateTrayBadge: (unreadAlertsCount: number, isSnoozed: boolean) => Promise<boolean>;
  historyQuery?: (opts: {
    fromMs?: number;
    toMs?: number;
    bucket?: 'hour' | 'day';
    tzOffsetMin?: number;
    appKey?: string | null;
  }) => Promise<HistoryQueryResult>;
  historyStats?: () => Promise<HistoryStatsResult>;
  historyClear?: (opts?: { beforeMs?: number }) => Promise<{ ok: boolean }>;
  historySetRetention?: (retentionMonths: number) => Promise<{ ok: boolean; retentionMonths?: number }>;
  notifyAlert?: (payload: {
    title: string;
    body: string;
    dedupeKey?: string;
    appId?: string;
    onlyWhenBackground?: boolean;
    silent?: boolean;
  }) => Promise<{ shown: boolean; reason?: string }>;
  hashFile?: (filePath: string) => Promise<{ ok: boolean; sha256?: string; reason?: string }>;
  seenAppsLoad?: () => Promise<{ keys: string[] }>;
  seenAppsTouch?: (
    keys: string[],
    nowMs?: number,
    immediateFlush?: boolean
  ) => Promise<{ added: string[]; size: number }>;
  getUpdaterConfig: () => Promise<UpdaterConfig>;
  saveUpdaterConfig: (
    patch: Partial<
      Pick<
        UpdaterConfig,
        'repo' | 'branch' | 'autoCheckOnStartup' | 'checkIntervalMinutes' | 'autoInstallUpdates'
      >
    >
  ) => Promise<UpdaterConfig>;
  checkForUpdates: (repo?: string) => Promise<UpdateCheckResult>;
  downloadAndInstallUpdate: (payload: {
    downloadUrl: string;
    assetName: string;
    expectedSha256: string | null;
  }) => Promise<{ ok: boolean; action?: string; sha256?: string; error?: string }>;
  onUpdateProgress: (callback: (progress: UpdateProgress) => void) => () => void;
  onUpdateStatus?: (callback: (status: UpdateStatusEvent) => void) => () => void;
  onTrayAction: (callback: (action: string) => void) => () => void;
  runSpeedTest: (mode?: SpeedTestMode) => Promise<SpeedTestRunResult>;
  cancelSpeedTest: () => Promise<boolean>;
  onSpeedTestProgress: (callback: (progress: SpeedTestProgress) => void) => () => void;
  eeroGetStatus: () => Promise<EeroStatus>;
  eeroStartLogin: (identifier: string) => Promise<EeroSyncResult>;
  eeroVerifyLogin: (code: string) => Promise<EeroSyncResult>;
  eeroSyncDevices: () => Promise<EeroSyncResult>;
  eeroDisconnect: () => Promise<{ ok: boolean; status?: EeroStatus }>;
  aiGetConfig: () => Promise<AiAnalystConfig>;
  aiSaveConfig: (patch: AiAnalystConfigPatch) => Promise<AiAnalystConfig>;
  aiTestConnection: (override?: AiAnalystConfigPatch) => Promise<AiTestConnectionResult>;
  aiEvaluateAlert: (request: {
    payload: Record<string, unknown>;
    followUpQuestion?: string;
    priorMessages?: AiEvaluationMessage[];
  }) => Promise<AiEvaluationResult>;
  getDesktopIntegrationStatus: () => Promise<DesktopIntegrationStatus>;
  createDesktopShortcut: () => Promise<{
    ok: boolean;
    path?: string;
    hasDesktopShortcut?: boolean;
    error?: string;
  }>;
  setStartWithWindows: (enabled: boolean) => Promise<{
    ok: boolean;
    startWithWindows: boolean;
    error?: string;
  }>;
  /**
   * Register or remove the logon Scheduled Task that starts GlassShark with
   * Administrator rights. Needs GlassShark to be elevated already; returns
   * `ok: false` with a reason rather than throwing when it is not.
   */
  setElevatedStartup: (enabled: boolean) => Promise<{
    ok: boolean;
    enabled: boolean;
    elevated?: boolean;
    pathMatches?: boolean;
    error?: string;
  }>;
  /** Re-read which shortcuts launch GlassShark and whether each is current. */
  auditShortcuts: () => Promise<ShortcutAudit>;
  /**
   * Retarget every stale shortcut at the running executable. Returns the fresh
   * audit so the panel reports what is true afterwards, not what was intended.
   */
  repairShortcuts: () => Promise<{
    ok: boolean;
    repaired: number;
    failed: number;
    results: { path: string; location: string; ok: boolean; error?: string }[];
    /** Explorer caches pinned shortcuts; a repaired pin may need a sign-out. */
    pinnedNeedsRestart?: boolean;
    shortcuts?: ShortcutAudit;
    error?: string;
  }>;
  setCloseAction: (closeAction: CloseAction) => Promise<{
    ok: boolean;
    closeAction: CloseAction;
    error?: string;
  }>;

  /**
   * Append one sample to the machine's recorded vital signs.
   *
   * Every field is optional: one that is absent is stored as absent, not as
   * zero, so a machine with no GPU reads as "not reported" rather than "stone
   * cold". Samples are averaged into 10-second and 60-second slots by the
   * main process, so calling this more often than that costs nothing extra.
   */
  recordVitals: (sample: Partial<VitalsSample>) => Promise<{ ok: boolean; error?: string }>;
  /**
   * Read recorded history. The tier is chosen from the span asked for unless
   * one is named; `rows` is oldest-first, and a period when GlassShark was not
   * running simply has no rows, which a chart must draw as a gap.
   */
  readVitals: (
    fromMs: number,
    toMs: number,
    tier?: VitalsTier
  ) => Promise<{
    ok: boolean;
    tier?: VitalsTier;
    stepMs?: number;
    rows: VitalsRow[];
    error?: string;
  }>;
  getVitalsStats: () => Promise<{
    ok: boolean;
    fields?: string[];
    tiers?: Record<
      VitalsTier,
      {
        stepMs: number;
        capacity: number;
        records: number;
        /** Null until something has been recorded. */
        oldestMs: number | null;
        bytes: number;
      }
    >;
    error?: string;
  }>;

  /** Every memo, keyed by `getTrustedAppKey`. */
  decisionNotesGetAll: () => Promise<{
    notes: Record<string, DecisionNote>;
    /** Set when the notes file could not be parsed, so the UI can say so. */
    loadError: string | null;
  }>;
  /** Writing empty text removes the note. */
  decisionNotesSet: (
    key: string,
    note: { text: string; appName?: string; path?: string; decision?: DecisionNoteKind }
  ) => Promise<{ ok: boolean; note?: DecisionNote | null; error?: string }>;
  decisionNotesRemove: (
    key: string
  ) => Promise<{ ok: boolean; note?: DecisionNote | null; error?: string }>;
  /** Fires in every window when a note is written anywhere. Returns an unsubscribe. */
  onDecisionNotesChanged: (
    callback: (payload: { notes: Record<string, DecisionNote> }) => void
  ) => () => void;
}

declare global {
  interface Window {
    glasssharkDesktop?: GlassSharkDesktopApi;
  }
}

export {};
