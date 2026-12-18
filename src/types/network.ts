export type ActiveTab =
  | 'graph'
  | 'map'
  | 'firewall'
  | 'usage'
  | 'scanner'
  | 'performance'
  | 'inspect'
  | 'hardware'
  | 'alerts';

export type FirewallMode = 'click-to-block' | 'block-all';

export type AppFirewallState = 'allowed' | 'blocked' | 'pending';

export type RiskLevel = 'safe' | 'elevated' | 'suspicious';

export type TimeRange = '5m' | '15m' | '1h' | '24h';

export type TrafficChannel = 'all' | 'inbound' | 'outbound';

export type AlertSeverity = 'critical' | 'warning' | 'info';

export type ProtocolType = 'HTTPS' | 'HTTP' | 'DNS' | 'SSH' | 'WebRTC' | 'TCP' | 'UDP' | 'TLS';

export interface RemoteHost {
  id: string;
  ip: string;
  hostname: string;
  country: string;
  countryCode: string;
  city?: string;
  lat?: number | null;
  lon?: number | null;
  isVpn?: boolean;
  asn: string;
  port: number;
  protocol: ProtocolType;
  inBps: number;
  outBps: number;
  totalBytes: number;
  /**
   * Cumulative bytes per direction, summing to totalBytes.
   *
   * Required, not optional. The Hosts and Countries breakdowns used to split
   * totalBytes with a hardcoded 72/28 constant because no per-direction
   * figure reached them, inventing both numbers in their Inbound and
   * Outbound columns. Making these optional would just reinstate that
   * fallback; making them required means every construction site has to say
   * what it actually knows.
   */
  inBytes: number;
  outBytes: number;
  suspicious?: boolean;
  blocked?: boolean;
  lastActive: number;
  /**
   * How inBps/outBps were obtained. 'measured' means the ETW helper attributed
   * these bytes to this process and flow. 'estimated' means they were
   * apportioned from the adapter total by share of open sockets — the fallback
   * when the helper cannot run, which is normal for a standard-account user.
   */
  bytesSource?: 'measured' | 'estimated';
}

export interface NetworkApp {
  id: string;
  name: string;
  binaryName: string;
  path: string;
  publisher: string;
  signed: boolean;
  userTrusted?: boolean;
  sha256: string;
  category: 'Browser' | 'Development' | 'Communication' | 'System' | 'Cloud Sync' | 'Media' | 'Unknown';
  pid: number;
  firewallState: AppFirewallState;
  riskLevel: RiskLevel;
  riskReason?: string;
  inBps: number;
  outBps: number;
  totalInBytes: number;
  totalOutBytes: number;
  baselineInBps: number;
  baselineOutBps: number;
  activeConnections: number;
  hosts: RemoteHost[];
  firstSeen: number;
  lastSeen: number;
  color: string;
  /** See RemoteHost.bytesSource. Applies to this app's inBps/outBps. */
  bytesSource?: 'measured' | 'estimated';
}

export interface TrafficEventMarker {
  id: string;
  timestamp: number;
  title: string;
  severity: AlertSeverity;
  alertId?: string;
  appId?: string;
  appName?: string;
}

export interface TrafficPoint {
  timestamp: number;
  totalInBps: number;
  totalOutBps: number;
  perAppIn: Record<string, number>;
  perAppOut: Record<string, number>;
  markers: TrafficEventMarker[];
}

export interface AlertProcessSnapshot {
  binaryName: string;
  path: string;
  publisher: string;
  signed: boolean;
  pid: number;
  category?: string;
  riskLevel?: RiskLevel;
  firewallState?: AppFirewallState;
  capturedAt: number;
}

export interface SecurityAlert {
  id: string;
  timestamp: number;
  severity: AlertSeverity;
  type:
    | 'Suspicious Connection'
    | 'Data Exfiltration Spike'
    | 'First Network Activity'
    | 'Known Malicious Host'
    | 'Firewall Blocked'
    | 'Port Scan Detected'
    | 'DNS Server Changed'
    | 'New LAN Device';
  title: string;
  description: string;
  appId?: string;
  appName?: string;
  processPath?: string;
  processSnapshot?: AlertProcessSnapshot;
  remoteIp?: string;
  remoteHost?: string;
  remotePort?: number;
  country?: string;
  protocol?: ProtocolType;
  acknowledged: boolean;
}

export interface LanDeviceDestination {
  id: string;
  domain: string;
  ip: string;
  country: string;
  countryCode: string;
  category: 'Streaming' | 'Cloud Backup' | 'Web & API' | 'IoT Cloud' | 'Gaming' | 'Telemetry' | 'Unknown';
  port: number;
  protocol: ProtocolType;
  inBps: number;
  outBps: number;
  baselineInBps: number;
  baselineOutBps: number;
  totalBytes: number;
  suspicious?: boolean;
  blocked?: boolean;
}

export interface NetworkDevice {
  id: string;
  name: string;
  ip: string;
  mac: string;
  vendor: string;
  type: 'Router' | 'Workstation' | 'Laptop' | 'Phone' | 'NAS' | 'Media' | 'IoT' | 'Printer' | 'Unknown';
  connectionType: 'Ethernet' | 'Wi-Fi 6E' | 'Wi-Fi 6' | 'Wi-Fi 5' | 'Wi-Fi';
  connectionConfidence?: 'confirmed' | 'estimated' | 'manual';
  signalDbm?: number;
  online: boolean;
  trusted: boolean;
  blocked: boolean;
  firstSeen: number;
  lastSeen: number;
  latencyMs: number;
  inBps: number;
  outBps: number;
  baselineInBps: number;
  baselineOutBps: number;
  totalInBytes: number;
  totalOutBytes: number;
  historyBps: number[];
  activeDestinations: LanDeviceDestination[];
  discoveredName?: string;
  modelName?: string;
  openServices?: string[];
  discoverySources?: string[];
  isCustomNamed?: boolean;
  eeroNodeName?: string;
  wifiBand?: string;
  eeroSource?: boolean;
  isGuest?: boolean;
  eeroPaused?: boolean;
  scoreBars?: number;
  rxBitrate?: string;
  txBitrate?: string;
  channelWidth?: string;
  eeroProfileName?: string;
  eeroLastActive?: string;
  isPrivateMac?: boolean;
}

export interface CustomFirewallRule {
  id: string;
  target: string; // IP, CIDR, domain, or port
  targetType: 'ip' | 'domain' | 'port';
  direction: 'inbound' | 'outbound' | 'both';
  action: 'block' | 'allow';
  note: string;
  createdAt: number;
  hits: number;
}

export interface CapturedFrame {
  id: string;
  frameNo: number;
  timestamp: number;
  appId: string;
  appName: string;
  binaryName: string;
  srcIp: string;
  srcPort: number;
  dstIp: string;
  dstHost: string;
  dstPort: number;
  country: string;
  countryCode: string;
  asn: string;
  protocol: ProtocolType;
  direction: 'outbound' | 'inbound';
  lengthBytes: number;
  riskLevel: RiskLevel;
  dropped: boolean;
  encrypted: boolean;
  tlsSni?: string;
  tcpFlags?: string;
  info: string;
}

export interface DnsQueryRecord {
  id: string;
  timestamp: number;
  appId: string;
  appName: string;
  domain: string;
  queryType: 'A' | 'AAAA' | 'HTTPS' | 'TXT';
  resolvedIp: string;
  resolver: string;
  status: 'NOERROR' | 'NXDOMAIN' | 'BLOCKED';
  latencyMs: number;
  country: string;
  countryCode: string;
  riskLevel: RiskLevel;
  riskNote?: string;
}

export type ThreatTier = 'high-confidence' | 'behavioral';

export interface ThreatProtectionPolicy {
  /** Tier 1: Auto-block known C2 hosts, Temp-folder unsigned exfiltration, cryptojackers, and port scans */
  autoBlockHighConfidence: boolean;
  /** Tier 2: How to handle ambiguous behavioral anomalies (never silently auto-blocked) */
  behaviorAnomalyAction: 'alert-only';
  /** Display live intervention popups with instant Allow/Block overrides (paused while Snoozed) */
  showThreatPopups: boolean;
}

export interface ThreatIntervention {
  id: string;
  timestamp: number;
  tier: ThreatTier;
  actionTaken: 'auto-blocked' | 'held-pending' | 'alerted-allowed';
  alertId: string;
  appId: string;
  appName: string;
  binaryName: string;
  processPath: string;
  remoteIp: string;
  remoteHost: string;
  remotePort: number;
  country: string;
  protocol: ProtocolType;
  alertType: SecurityAlert['type'];
  title: string;
  reason: string;
  tierRationale: string;
}
