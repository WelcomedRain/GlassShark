'use strict';

const { execFile } = require('child_process');
const dns = require('dns').promises;
const fs = require('fs');
const os = require('os');
const path = require('path');
const lanDiscovery = require('./lanDiscovery.cjs');
const { geoIpResolver } = require('./geoIp.cjs');
const etwHelper = require('./etwHelper.cjs');
const nvidiaSensors = require('./nvidiaSensors.cjs');
const lhmSensors = require('./lhmSensors.cjs');
const { diskActivity } = require('./diskActivity.cjs');

const VPN_ADAPTER_PATTERNS = [
  { re: /nordlynx|nordvpn/i, provider: 'NordVPN' },
  { re: /mullvad/i, provider: 'Mullvad VPN' },
  { re: /proton/i, provider: 'Proton VPN' },
  { re: /expressvpn|lightway/i, provider: 'ExpressVPN' },
  { re: /surfshark/i, provider: 'Surfshark VPN' },
  { re: /tailscale/i, provider: 'Tailscale' },
  { re: /cloudflare|warp/i, provider: 'Cloudflare WARP' },
  { re: /wireguard|wg\d/i, provider: 'WireGuard' },
  { re: /openvpn|tap-windows|wintun/i, provider: 'OpenVPN / Wintun' },
  { re: /anyconnect|cisco/i, provider: 'Cisco AnyConnect' },
  { re: /palo alto|globalprotect|pangp/i, provider: 'GlobalProtect VPN' },
  { re: /fortinet|fortissl/i, provider: 'FortiClient VPN' },
  { re: /zerotier/i, provider: 'ZeroTier' },
  { re: /\bpia\b|private internet access/i, provider: 'Private Internet Access' },
  { re: /cyberghost|windscribe|ivpn|mozilla vpn|vpn|tun\d/i, provider: 'VPN Tunnel' },
];

function detectLocalVpnFromInterfaces(ifaces, psAdapters) {
  // Check PowerShell active adapter names/descriptions first, then os.networkInterfaces()
  const candidates = [];
  for (const a of psAdapters) {
    if (a && a.name) candidates.push({ name: String(a.name), desc: String(a.desc || ''), ip: '' });
  }
  for (const [name, list] of Object.entries(ifaces || {})) {
    if (!Array.isArray(list)) continue;
    const ipv4 = list.find((addr) => addr && !addr.internal && addr.family === 'IPv4');
    if (ipv4) {
      candidates.push({ name, desc: '', ip: ipv4.address || '' });
    }
  }
  for (const c of candidates) {
    const text = `${c.name} ${c.desc}`;
    for (const pat of VPN_ADAPTER_PATTERNS) {
      if (pat.re.test(text)) {
        // Only treat as active if it has an IPv4 address in os.networkInterfaces() or matches an Up PS adapter
        const ifaceList = ifaces && ifaces[c.name];
        const liveAddr = Array.isArray(ifaceList)
          ? ifaceList.find((addr) => addr && !addr.internal && addr.family === 'IPv4')
          : null;
        if (liveAddr || c.ip) {
          return {
            active: true,
            adapterName: c.name,
            provider: pat.provider,
            interfaceIp: (liveAddr && liveAddr.address) || c.ip || '',
          };
        }
      }
    }
  }
  return { active: false, adapterName: '', provider: '', interfaceIp: '' };
}

const IS_WINDOWS = process.platform === 'win32';
const POWERSHELL_EXE = IS_WINDOWS
  ? path.join(
      process.env.SystemRoot || 'C:\\Windows',
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe'
    )
  : 'powershell.exe';
const NETSH_EXE = IS_WINDOWS
  ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'netsh.exe')
  : 'netsh';
const NET_EXE = IS_WINDOWS
  ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'net.exe')
  : 'net';

// ---------------------------------------------------------------------------
// Strict input validation helpers (defense against command/argument injection)
// ---------------------------------------------------------------------------

const SAFE_RULE_SUFFIX_RE = /^[A-Za-z0-9._-]{1,68}$/;
const WIN_EXECUTABLE_RE = /^[A-Za-z]:\\[^<>:"/|?*\r\n\0]+\.(exe|com|bat|cmd|bin)$/i;
const IPV4_OR_CIDR_RE =
  /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\/(?:3[0-2]|[12]?\d))?$/;
const IPV6_OR_CIDR_RE = /^[0-9a-fA-F:]{2,39}(?:\/(?:12[0-8]|1[01]\d|[1-9]?\d))?$/;
const DOMAIN_RE =
  /^(?=.{1,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$/;

function buildManagedRuleName(ruleId, suffix = '') {
  const cleaned = String(ruleId || '')
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .slice(0, 56);
  const fullSuffix = suffix ? `${cleaned}_${suffix}` : cleaned;
  if (!SAFE_RULE_SUFFIX_RE.test(fullSuffix)) {
    throw new Error('Invalid firewall rule identifier.');
  }
  return `GlassShark_${fullSuffix}`;
}

function validateWindowsExecutablePath(rawPath) {
  if (typeof rawPath !== 'string' || rawPath.length < 6 || rawPath.length > 320) {
    throw new Error('Invalid executable path.');
  }
  const normalized = path.win32.normalize(rawPath.trim());
  if (normalized.includes('..') || !WIN_EXECUTABLE_RE.test(normalized)) {
    throw new Error('Executable path failed Windows path validation.');
  }
  if (IS_WINDOWS && !fs.existsSync(normalized)) {
    throw new Error('Executable path does not exist on disk.');
  }
  return normalized;
}

function validateIpOrCidr(raw) {
  const cleaned = String(raw || '').trim();
  if (IPV4_OR_CIDR_RE.test(cleaned)) return cleaned;
  if (cleaned.includes(':') && IPV6_OR_CIDR_RE.test(cleaned)) return cleaned;
  throw new Error('Invalid IP address or CIDR block.');
}

function validatePort(raw) {
  const str = String(raw || '').trim();
  if (!/^\d{1,5}$/.test(str)) {
    throw new Error('Port must be a number between 1 and 65535.');
  }
  const num = Number(str);
  if (!Number.isInteger(num) || num < 1 || num > 65535) {
    throw new Error('Port must be between 1 and 65535.');
  }
  return String(num);
}

function validateDomain(raw) {
  const cleaned = String(raw || '').trim().toLowerCase();
  if (!DOMAIN_RE.test(cleaned)) {
    throw new Error('Invalid domain name.');
  }
  return cleaned;
}

function normalizeDirections(dir) {
  if (dir === 'in' || dir === 'inbound') return ['in'];
  if (dir === 'out' || dir === 'outbound') return ['out'];
  if (dir === 'both') return ['in', 'out'];
  throw new Error('Invalid firewall direction.');
}

function execFileSafe(binary, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      binary,
      args,
      {
        shell: false,
        windowsHide: true,
        timeout: options.timeout || 12000,
        maxBuffer: options.maxBuffer || 8 * 1024 * 1024,
        env: options.env || process.env,
      },
      (error, stdout, stderr) => {
        if (error) {
          const err = new Error(
            (stderr || stdout || error.message || 'Command failed').toString().trim()
          );
          err.code = error.code;
          reject(err);
          return;
        }
        resolve({
          stdout: (stdout || '').toString(),
          stderr: (stderr || '').toString(),
        });
      }
    );
  });
}

function encodePsCommand(script) {
  return Buffer.from(script, 'utf16le').toString('base64');
}

// ---------------------------------------------------------------------------
// Static read-only PowerShell telemetry scripts (ZERO user input interpolated)
// ---------------------------------------------------------------------------

const NETWORK_SNAPSHOT_PS = `
$ErrorActionPreference = 'SilentlyContinue'

$adapters = @(Get-NetAdapterStatistics | ForEach-Object {
  [PSCustomObject]@{
    name = $_.Name
    rxBytes = [double]$_.ReceivedBytes
    txBytes = [double]$_.SentBytes
    rxUnicast = [double]$_.ReceivedUnicastPackets
    txUnicast = [double]$_.SentUnicastPackets
    rxDiscarded = [double]$_.ReceivedDiscardedPackets
    txDiscarded = [double]$_.OutboundDiscardedPackets
  }
})

$tcp = @(Get-NetTCPConnection | Where-Object {
  $_.State -in @('Established', 'SynSent', 'SynReceived', 'CloseWait', 'FinWait1', 'FinWait2') -and
  $_.RemoteAddress -notin @('0.0.0.0', '::', '127.0.0.1', '::1')
} | Select-Object -First 280 | ForEach-Object {
  [PSCustomObject]@{
    pid = [int]$_.OwningProcess
    localAddress = $_.LocalAddress
    localPort = [int]$_.LocalPort
    remoteAddress = $_.RemoteAddress
    remotePort = [int]$_.RemotePort
    state = $_.State.ToString()
    proto = 'TCP'
  }
})

$pidSet = @{}
foreach ($c in $tcp) {
  if ($c.pid -gt 0) { $pidSet[$c.pid] = $true }
}

$procs = @()
if ($pidSet.Count -gt 0) {
  $allPids = @($pidSet.Keys)
  $procMap = @{}
  foreach ($p in (Get-Process -Id $allPids)) {
    $procMap[$p.Id] = $p
  }
  foreach ($procId in $allPids) {
    $p = $procMap[$procId]
    if ($null -ne $p) {
      $exePath = ''
      $company = ''
      $desc = ''
      try { $exePath = $p.Path } catch {}
      try { $company = $p.Company } catch {}
      try { $desc = $p.Description } catch {}
      $procs += [PSCustomObject]@{
        pid = [int]$procId
        name = $p.ProcessName
        path = if ($exePath) { $exePath } else { '' }
        company = if ($company) { $company } else { '' }
        description = if ($desc) { $desc } else { '' }
        cpuSec = if ($p.CPU) { [math]::Round([double]$p.CPU, 2) } else { 0 }
        ramMB = [math]::Round(($p.WorkingSet64 / 1MB), 1)
      }
    }
  }
}

$dns = @(Get-DnsClientCache | Where-Object {
  $_.Data -and $_.Entry -and $_.Type -in @(1, 28, 5, 65)
} | Select-Object -First 40 | ForEach-Object {
  [PSCustomObject]@{
    domain = $_.Entry
    data = $_.Data
    type = [int]$_.Type
    status = [int]$_.Status
    ttl = [int]$_.TimeToLive
  }
})

$neighbors = @(Get-NetNeighbor -AddressFamily IPv4 | Where-Object {
  $_.State -in @('Reachable', 'Stale', 'Delay', 'Probe', 'Permanent') -and
  $_.IPAddress -notlike '224.*' -and
  $_.IPAddress -notlike '239.*' -and
  $_.IPAddress -notlike '255.*' -and
  $_.IPAddress -ne '127.0.0.1' -and
  $_.LinkLayerAddress -and
  $_.LinkLayerAddress -ne '00-00-00-00-00-00' -and
  $_.LinkLayerAddress -ne 'FF-FF-FF-FF-FF-FF'
} | Select-Object -First 48 | ForEach-Object {
  [PSCustomObject]@{
    ip = $_.IPAddress
    mac = $_.LinkLayerAddress
    state = $_.State.ToString()
    iface = $_.InterfaceAlias
  }
})

$fwRules = @(Get-NetFirewallRule -DisplayName 'GlassShark_*' | Select-Object -First 120 | ForEach-Object {
  [PSCustomObject]@{
    name = $_.DisplayName
    enabled = ($_.Enabled.ToString() -eq 'True')
    direction = $_.Direction.ToString()
    action = $_.Action.ToString()
  }
})

$result = [PSCustomObject]@{
  timestamp = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  hostname = $env:COMPUTERNAME
  adapters = $adapters
  connections = $tcp
  processes = $procs
  dnsCache = $dns
  neighbors = $neighbors
  firewallRules = $fwRules
}

$result | ConvertTo-Json -Depth 5 -Compress
`;

const HARDWARE_SNAPSHOT_PS = `
$ErrorActionPreference = 'SilentlyContinue'

# Processor load, the user/kernel split, per-core utilisation and the effective
# clock all come out of one perf class. Win32_Processor.LoadPercentage used to
# supply the load on its own: measured 2026-12-13 it cost 1124 ms of a 2500 ms
# poll against 384 ms for this class, and carried no split and no per-core
# figures, so the page synthesized both.
$procInfo = @(Get-CimInstance Win32_PerfFormattedData_Counters_ProcessorInformation)
$cpuTotal = $procInfo | Where-Object { $_.Name -eq '_Total' } | Select-Object -First 1
$coreObjs = @($procInfo |
  Where-Object { $_.Name -ne '_Total' -and $_.Name -notlike '*,_Total' } |
  Sort-Object { [int](($_.Name -split ',')[-1]) })

$osObj = Get-CimInstance Win32_OperatingSystem | Select-Object -First 1

# Cumulative byte counters, deltaed against the previous poll in the bridge the
# same way adapter bytes already are. The formatted PerfDisk class reads zero on
# a one-shot query and Get-Counter costs about a second per counter, so neither
# is usable inside a 2500 ms poll.
# Every drive is fetched, not just _Total: _Total averages across drives, which
# hides one pegged disk among idle ones. See diskActivity.cjs.
$diskRaw = @(Get-CimInstance Win32_PerfRawData_PerfDisk_PhysicalDisk)
$diskPerf = $diskRaw | Where-Object { $_.Name -eq '_Total' } | Select-Object -First 1
$diskActivity = @($diskRaw | Where-Object { $_.Name -ne '_Total' } | ForEach-Object {
  [PSCustomObject]@{
    name = $_.Name
    idle = [double]$_.PercentIdleTime
    base = [double]$_.PercentIdleTime_Base
    queue = [double]$_.AvgDiskQueueLength
    ts = [double]$_.Timestamp_Sys100NS
  }
})

# Standby + modified is what Task Manager calls "Cached".
$memPerf = Get-CimInstance Win32_PerfRawData_PerfOS_Memory

# Real VRAM in use. Win32_VideoController.AdapterRAM is NOT a substitute: it is a
# 32-bit field and reported 4.29 GB for a 24 GB RTX 4090 on 2026-12-13, so no
# VRAM total is published at all rather than a wrong one.
$gpuMem = @(Get-CimInstance Win32_PerfRawData_GPUPerformanceCounters_GPUAdapterMemory)
$gpuObj = Get-CimInstance Win32_VideoController | Where-Object { $_.Name -and $_.Name -notmatch 'Virtual|Remote|Basic Display|Parsec|Meta' } | Sort-Object AdapterRAM -Descending | Select-Object -First 1
if ($null -eq $gpuObj) { $gpuObj = Get-CimInstance Win32_VideoController | Sort-Object AdapterRAM -Descending | Select-Object -First 1 }
$diskObjs = @(Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | Sort-Object DeviceID | ForEach-Object {
  $tot = if ($_.Size) { [math]::Round(([double]$_.Size / 1GB), 0) } else { 0 }
  $free = if ($_.FreeSpace) { [math]::Round(([double]$_.FreeSpace / 1GB), 0) } else { 0 }
  [PSCustomObject]@{
    drive = "$($_.DeviceID)\\"
    usedGB = [math]::Max(0, ($tot - $free))
    totalGB = $tot
  }
})
$diskObj = $diskObjs | Where-Object { $_.drive -eq 'C:\' } | Select-Object -First 1
if ($null -eq $diskObj) { $diskObj = $diskObjs | Select-Object -First 1 }
$nicObj = Get-NetAdapter | Where-Object { $_.Status -eq 'Up' } | Select-Object -First 1

$topProcs = @(Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First 14 | ForEach-Object {
  [PSCustomObject]@{
    pid = [int]$_.Id
    name = $_.ProcessName
    cpuSec = if ($_.CPU) { [math]::Round([double]$_.CPU, 2) } else { 0 }
    ramMB = [math]::Round(($_.WorkingSet64 / 1MB), 1)
  }
})

$totalRamGB = if ($osObj.TotalVisibleMemorySize) { [math]::Round(([double]$osObj.TotalVisibleMemorySize / 1MB), 1) } else { 16.0 }
$freeRamGB = if ($osObj.FreePhysicalMemory) { [math]::Round(([double]$osObj.FreePhysicalMemory / 1MB), 1) } else { 8.0 }
$usedRamGB = [math]::Round([math]::Max(0.5, ($totalRamGB - $freeRamGB)), 1)

$diskTotalGB = if ($diskObj -and $diskObj.totalGB) { [int]$diskObj.totalGB } else { 512 }
$diskUsedGB = if ($diskObj -and $null -ne $diskObj.usedGB) { [int]$diskObj.usedGB } else { 0 }

$uptimeSec = 0
if ($osObj.LastBootUpTime) {
  $uptimeSec = [math]::Round(((Get-Date) - $osObj.LastBootUpTime).TotalSeconds)
}

$linkMbps = 1000
if ($nicObj -and $nicObj.LinkSpeed) {
  if ($nicObj.LinkSpeed -match '([0-9\\.]+)\\s*Gbps') { $linkMbps = [int]([double]$Matches[1] * 1000) }
  elseif ($nicObj.LinkSpeed -match '([0-9\\.]+)\\s*Mbps') { $linkMbps = [int]([double]$Matches[1]) }
}

# Formatted percentage counters are each rounded independently, and idle time can
# come back a shade over 100, so every one of these is clamped. Without it a quiet
# machine yields negative per-core bars -- measured at -8% on 2026-12-13.
function Clamp-Pct([object]$v) {
  if ($null -eq $v) { return 0 }
  return [int][math]::Round([math]::Min(100, [math]::Max(0, [double]$v)))
}

$cpuPctVal = if ($cpuTotal) { Clamp-Pct (100 - [double]$cpuTotal.PercentIdleTime) } else { 0 }
$cpuUserVal = if ($cpuTotal) { Clamp-Pct $cpuTotal.PercentUserTime } else { 0 }
$cpuSysVal = if ($cpuTotal) { Clamp-Pct $cpuTotal.PercentPrivilegedTime } else { 0 }

# Base frequency times the performance ratio is the effective clock, so boost
# shows up instead of the nameplate number.
$cpuClockVal = 0
if ($cpuTotal -and $cpuTotal.ProcessorFrequency) {
  $perfRatio = if ($cpuTotal.PercentProcessorPerformance) { [double]$cpuTotal.PercentProcessorPerformance } else { 100 }
  $cpuClockVal = [math]::Round(((([double]$cpuTotal.ProcessorFrequency) * $perfRatio / 100) / 1000), 2)
}

$corePcts = @($coreObjs | ForEach-Object { Clamp-Pct (100 - [double]$_.PercentIdleTime) })

$cachedGB = $null
if ($memPerf) {
  $standby = [double]$memPerf.StandbyCacheCoreBytes + [double]$memPerf.StandbyCacheNormalPriorityBytes + [double]$memPerf.StandbyCacheReserveBytes
  $cachedGB = [math]::Round((($standby + [double]$memPerf.ModifiedPageListBytes) / 1GB), 1)
}

$swapGB = $null
if ($osObj.SizeStoredInPagingFiles) {
  $swapUsedKB = [double]$osObj.SizeStoredInPagingFiles - [double]$osObj.FreeSpaceInPagingFiles
  $swapGB = [math]::Round(([math]::Max(0, $swapUsedKB) / 1MB), 2)
}

# The adapter actually holding dedicated memory is the discrete GPU; integrated
# and virtual adapters report zero.
$vramUsedVal = $null
if ($gpuMem.Count -gt 0) {
  $maxDedicated = ($gpuMem | Measure-Object -Property DedicatedUsage -Maximum).Maximum
  if ($null -ne $maxDedicated -and $maxDedicated -gt 0) {
    $vramUsedVal = [math]::Round(([double]$maxDedicated / 1GB), 1)
  }
}

$result = [PSCustomObject]@{
  timestamp = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  cpuPct = $cpuPctVal
  cpuUserPct = $cpuUserVal
  cpuSysPct = $cpuSysVal
  cpuClockGhz = $cpuClockVal
  cpuCores = if ($coreObjs.Count -gt 0) { $coreObjs.Count } else { 0 }
  cores = $corePcts
  ramUsedGB = $usedRamGB
  ramTotalGB = $totalRamGB
  ramCachedGB = $cachedGB
  ramSwapGB = $swapGB
  gpuName = if ($gpuObj.Name) { $gpuObj.Name } else { 'Windows Display Adapter' }
  vramUsedGB = $vramUsedVal
  diskUsedGB = $diskUsedGB
  diskTotalGB = $diskTotalGB
  disks = $diskObjs
  diskReadBytesTotal = if ($diskPerf) { [double]$diskPerf.DiskReadBytesPersec } else { $null }
  diskWriteBytesTotal = if ($diskPerf) { [double]$diskPerf.DiskWriteBytesPersec } else { $null }
  diskPerfTimestamp = if ($diskPerf) { [double]$diskPerf.Timestamp_PerfTime } else { $null }
  diskPerfFrequency = if ($diskPerf) { [double]$diskPerf.Frequency_PerfTime } else { $null }
  diskActivity = $diskActivity
  nicName = if ($nicObj.InterfaceDescription) { $nicObj.InterfaceDescription } else { 'Windows Network Adapter' }
  nicLinkMbps = $linkMbps
  uptimeSeconds = $uptimeSec
  processes = $topProcs
}

$result | ConvertTo-Json -Depth 4 -Compress
`;

const LAN_NEIGHBOR_SCAN_PS = `
$ErrorActionPreference = 'SilentlyContinue'

$gwIp = ''
$localIp = ''
$route = Get-NetRoute -DestinationPrefix '0.0.0.0/0' -AddressFamily IPv4 | Sort-Object RouteMetric, InterfaceMetric | Select-Object -First 1
if ($route) {
  $gwIp = $route.NextHop
  $ipObj = Get-NetIPAddress -InterfaceIndex $route.InterfaceIndex -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike '169.254.*' -and $_.IPAddress -ne '127.0.0.1' } | Select-Object -First 1
  if ($ipObj) { $localIp = $ipObj.IPAddress }
}

# Fast parallel /24 subnet ping sweep (~0.5-1.5s) to populate Windows ARP table with all active router devices
$seedIp = if ($localIp) { $localIp } else { $gwIp }
if ($seedIp -and $seedIp -match '^(\\d+\\.\\d+\\.\\d+)\\.\\d+$') {
  $prefix = $Matches[1]
  $pings = New-Object System.Collections.Generic.List[object]
  $tasks = New-Object System.Collections.Generic.List[System.Threading.Tasks.Task]
  for ($octet = 1; $octet -le 254; $octet++) {
    $target = "$prefix.$octet"
    if ($target -eq $localIp) { continue }
    try {
      $p = New-Object System.Net.NetworkInformation.Ping
      $t = $p.SendPingAsync($target, 220)
      [void]$pings.Add($p)
      [void]$tasks.Add($t)
    } catch {}
  }
  if ($tasks.Count -gt 0) {
    try { [void][System.Threading.Tasks.Task]::WaitAll($tasks.ToArray(), 2500) } catch {}
  }
  foreach ($p in $pings) {
    try { $p.Dispose() } catch {}
  }
}

$rawNeighbors = @(Get-NetNeighbor -AddressFamily IPv4 | Where-Object {
  $_.State -in @('Reachable', 'Stale', 'Delay', 'Probe', 'Permanent') -and
  $_.IPAddress -notlike '224.*' -and
  $_.IPAddress -notlike '239.*' -and
  $_.IPAddress -notlike '255.*' -and
  $_.IPAddress -notlike '169.254.*' -and
  $_.IPAddress -ne '127.0.0.1' -and
  $_.LinkLayerAddress -and
  $_.LinkLayerAddress -ne '00-00-00-00-00-00' -and
  $_.LinkLayerAddress -ne 'FF-FF-FF-FF-FF-FF'
} | Select-Object -First 128)

# Resolve local reverse-DNS names concurrently with a 1.5s cap so unresponsive hosts never stall the scan
$dnsTasks = @{}
foreach ($n in $rawNeighbors) {
  if (-not $dnsTasks.ContainsKey($n.IPAddress)) {
    try { $dnsTasks[$n.IPAddress] = [System.Net.Dns]::GetHostEntryAsync($n.IPAddress) } catch {}
  }
}
if ($dnsTasks.Count -gt 0) {
  try { [void][System.Threading.Tasks.Task]::WaitAll([System.Threading.Tasks.Task[]]$dnsTasks.Values, 1500) } catch {}
}

$neighbors = @($rawNeighbors | ForEach-Object {
  $hostName = ''
  $t = $dnsTasks[$_.IPAddress]
  if ($t -and $t.IsCompleted -and -not $t.IsFaulted -and $t.Result -and $t.Result.HostName) {
    if ($t.Result.HostName -ne $_.IPAddress) {
      $hostName = $t.Result.HostName
    }
  }
  [PSCustomObject]@{
    ip = $_.IPAddress
    mac = $_.LinkLayerAddress
    state = $_.State.ToString()
    iface = $_.InterfaceAlias
    hostname = $hostName
    isGateway = ($gwIp -ne '' -and $_.IPAddress -eq $gwIp)
    localIp = $localIp
  }
})
$neighbors | ConvertTo-Json -Depth 3 -Compress
`;

const ELEVATE_SELF_PS = `
$exe = $env:GLASSSHARK_ELEVATE_EXE
if ($exe -and (Test-Path -LiteralPath $exe)) {
  Start-Process -FilePath $exe -Verb RunAs
}
`;

const NETWORK_SNAPSHOT_B64 = encodePsCommand(NETWORK_SNAPSHOT_PS);
const HARDWARE_SNAPSHOT_B64 = encodePsCommand(HARDWARE_SNAPSHOT_PS);

/**
 * The model of the drive behind the system volume, so the
 * LibreHardwareMonitor reader can pick its temperature out of the several a
 * machine reports. Measured at 1.5 s, which is why it runs once per process
 * and off the poll path rather than joining the hardware script.
 */
const SYSTEM_DRIVE_PS = `
$letter = ($env:SystemDrive).TrimEnd(':')
$disk = Get-Partition -DriveLetter $letter -ErrorAction SilentlyContinue |
  Get-Disk -ErrorAction SilentlyContinue |
  Select-Object -First 1
if ($disk) { $disk.FriendlyName } else { '' }
`;
const SYSTEM_DRIVE_B64 = encodePsCommand(SYSTEM_DRIVE_PS);
const LAN_NEIGHBOR_SCAN_B64 = encodePsCommand(LAN_NEIGHBOR_SCAN_PS);
const ELEVATE_SELF_B64 = encodePsCommand(ELEVATE_SELF_PS);

// ---------------------------------------------------------------------------
// Delta tracking & cached Authenticode signature verification
// ---------------------------------------------------------------------------

let prevAdapterSample = null; // { timestamp, rxBytes, txBytes, rxPackets, txPackets }
let prevProcCpuSample = new Map(); // pid -> { timestamp, cpuSec }
let prevDiskSample = null; // { perfTs, readTotal, writeTotal } -- cumulative disk bytes
let prevDiskActivity = null; // Map from diskActivity.cjs -- cumulative idle and queue, per drive
let historyStoreRef = null;
const signatureCache = new Map(); // exePath -> { signed: boolean, publisher: string, checkedAt: number }

function setHistoryStore(store) {
  historyStoreRef = store || null;
}

const SIGN_CHECK_PS = `
$ErrorActionPreference = 'SilentlyContinue'
$p = $env:GLASSSHARK_SIG_PATH
if (-not $p -or -not (Test-Path -LiteralPath $p)) {
  '{"signed":false,"publisher":"Unknown Publisher"}'
  exit 0
}
$sig = Get-AuthenticodeSignature -FilePath $p
$signed = ($sig -and $sig.Status -eq 'Valid')
$subj = ''
if ($sig -and $sig.SignerCertificate -and $sig.SignerCertificate.Subject) {
  if ($sig.SignerCertificate.Subject -match 'CN=([^,]+)') {
    $subj = $Matches[1].Trim('"')
  }
}
[PSCustomObject]@{
  signed = $signed
  publisher = if ($subj) { $subj } else { 'Unsigned Executable' }
} | ConvertTo-Json -Compress
`;
const SIGN_CHECK_B64 = encodePsCommand(SIGN_CHECK_PS);

async function checkSignatureCached(exePath) {
  if (!IS_WINDOWS || !exePath) {
    return { signed: false, publisher: 'Unknown Publisher' };
  }
  const key = exePath.toLowerCase();
  const cached = signatureCache.get(key);
  if (cached && Date.now() - cached.checkedAt < 10 * 60_000) {
    return cached;
  }

  // Fast heuristic for built-in Windows binaries to avoid excessive PowerShell spawns
  const sysRoot = (process.env.SystemRoot || 'C:\\Windows').toLowerCase();
  if (key.startsWith(sysRoot + '\\system32\\') || key.startsWith(sysRoot + '\\syswow64\\')) {
    const entry = { signed: true, publisher: 'Microsoft Windows', checkedAt: Date.now() };
    signatureCache.set(key, entry);
    return entry;
  }

  try {
    const normalized = validateWindowsExecutablePath(exePath);
    const { stdout } = await execFileSafe(
      POWERSHELL_EXE,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', SIGN_CHECK_B64],
      {
        timeout: 4500,
        env: { ...process.env, GLASSSHARK_SIG_PATH: normalized },
      }
    );
    const parsed = JSON.parse(stdout.trim() || '{}');
    const entry = {
      signed: Boolean(parsed.signed),
      publisher: typeof parsed.publisher === 'string' && parsed.publisher ? parsed.publisher : 'Unsigned Executable',
      checkedAt: Date.now(),
    };
    signatureCache.set(key, entry);
    return entry;
  } catch {
    const entry = { signed: false, publisher: 'Unverified Publisher', checkedAt: Date.now() };
    signatureCache.set(key, entry);
    return entry;
  }
}

function asArray(val) {
  if (!val) return [];
  return Array.isArray(val) ? val : [val];
}

// ---------------------------------------------------------------------------
// Public Windows 11 Bridge API
// ---------------------------------------------------------------------------

async function checkAdminPrivileges() {
  if (!IS_WINDOWS) return false;
  try {
    await execFileSafe(NET_EXE, ['session'], { timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

let cachedNetworkSnapshot = null;
let cachedNetworkSnapshotAt = 0;
let inFlightNetworkPoll = null;

async function pollNetworkSnapshot() {
  if (!IS_WINDOWS) {
    return { supported: false, platform: process.platform };
  }
  // Started on the first poll rather than at app launch, so an app that never
  // shows network data never spawns a child. Idempotent, and a standard-account
  // user costs exactly one spawn: the helper exits not_elevated and is not
  // retried.
  etwHelper.start({ intervalMs: 1000 });
  const nowCheck = Date.now();
  if (cachedNetworkSnapshot && nowCheck - cachedNetworkSnapshotAt < 1000) {
    return cachedNetworkSnapshot;
  }
  if (inFlightNetworkPoll) {
    return inFlightNetworkPoll;
  }
  inFlightNetworkPoll = pollNetworkSnapshotInternal()
    .then((res) => {
      cachedNetworkSnapshot = res;
      cachedNetworkSnapshotAt = Date.now();
      return res;
    })
    .finally(() => {
      inFlightNetworkPoll = null;
    });
  return inFlightNetworkPoll;
}

async function pollNetworkSnapshotInternal() {

  const { stdout } = await execFileSafe(
    POWERSHELL_EXE,
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', NETWORK_SNAPSHOT_B64],
    { timeout: 10000 }
  );

  const raw = JSON.parse(stdout.trim() || '{}');
  const now = Number(raw.timestamp) || Date.now();
  const adapters = asArray(raw.adapters);
  const connections = asArray(raw.connections);
  const processes = asArray(raw.processes);
  const dnsCache = asArray(raw.dnsCache);
  const neighbors = asArray(raw.neighbors);
  const firewallRules = asArray(raw.firewallRules);

  // Sum all active network interfaces to compute accurate live download/upload bytes/sec
  let rxBytes = 0;
  let txBytes = 0;
  let rxPackets = 0;
  let txPackets = 0;
  // Discards are cumulative since the adapter came up, so this is a lifetime
  // count, not a rate. The page labels it accordingly.
  let packetDrops = 0;
  for (const a of adapters) {
    rxBytes += Number(a.rxBytes) || 0;
    txBytes += Number(a.txBytes) || 0;
    rxPackets += Number(a.rxUnicast) || 0;
    txPackets += Number(a.txUnicast) || 0;
    packetDrops += (Number(a.rxDiscarded) || 0) + (Number(a.txDiscarded) || 0);
  }

  let totalInBps = 0;
  let totalOutBps = 0;
  let packetsInPerSec = 0;
  let packetsOutPerSec = 0;

  if (prevAdapterSample && now > prevAdapterSample.timestamp) {
    const dtSec = Math.max(0.25, (now - prevAdapterSample.timestamp) / 1000);
    if (rxBytes >= prevAdapterSample.rxBytes) {
      totalInBps = Math.round((rxBytes - prevAdapterSample.rxBytes) / dtSec);
    }
    if (txBytes >= prevAdapterSample.txBytes) {
      totalOutBps = Math.round((txBytes - prevAdapterSample.txBytes) / dtSec);
    }
    if (rxPackets >= prevAdapterSample.rxPackets) {
      packetsInPerSec = Math.round((rxPackets - prevAdapterSample.rxPackets) / dtSec);
    }
    if (txPackets >= prevAdapterSample.txPackets) {
      packetsOutPerSec = Math.round((txPackets - prevAdapterSample.txPackets) / dtSec);
    }
  }
  prevAdapterSample = { timestamp: now, rxBytes, txBytes, rxPackets, txPackets };

  // Enrich up to 2 uncached process paths per tick with real Windows Authenticode signature checks
  let sigLookupsThisTick = 0;
  const enrichedProcesses = [];
  for (const p of processes) {
    let sig = { signed: Boolean(p.company), publisher: p.company || 'Unknown Publisher' };
    if (p.path) {
      const cached = signatureCache.get(p.path.toLowerCase());
      if (cached) {
        sig = cached;
      } else if (sigLookupsThisTick < 2) {
        sigLookupsThisTick += 1;
        sig = await checkSignatureCached(p.path);
      }
    }
    enrichedProcesses.push({
      pid: Number(p.pid) || 0,
      name: String(p.name || 'Unknown'),
      path: String(p.path || ''),
      company: String(p.company || sig.publisher || 'Unknown Publisher'),
      description: String(p.description || ''),
      signed: Boolean(sig.signed),
      publisher: String(sig.publisher || p.company || 'Unknown Publisher'),
      cpuSec: Number(p.cpuSec) || 0,
      ramMB: Number(p.ramMB) || 0,
    });
  }

  // Drain the helper's accumulated bytes EVERY poll, whether or not they get
  // used. Leaving them to pile up would mean the first poll after ETW
  // recovers credits an app with minutes of traffic in one second.
  //
  // They are only credited when ETW is actually delivering. Otherwise the
  // drained bytes cover part of the interval while the NIC delta covers all
  // of it, and crediting both would count the same traffic twice -- so the
  // drain is dropped and the delta apportioned instead.
  const etwLive = etwSnapshot();
  const etwDrained = etwDrain();
  const measured = etwLive.available ? etwDrained : null;

  // Record measured NIC counter deltas into persistent main-process history store
  if (historyStoreRef && typeof historyStoreRef.recordSample === 'function') {
    try {
      historyStoreRef.recordSample({
        timestamp: now,
        adapters,
        connections,
        processes: enrichedProcesses,
        measured,
      });
    } catch {
      // Never allow history persistence to interrupt live telemetry
    }
  }

  // Enrich public remote IPs with cached HTTPS GeoIP (non-blocking; unknown IPs resolve in background)
  const enrichedConnections = connections.map((c) => {
    const geo = c && c.remoteAddress ? geoIpResolver.lookupCachedOrQueue(c.remoteAddress) : null;
    if (!geo) return c;
    return {
      ...c,
      geo: {
        country: geo.country,
        countryCode: geo.countryCode,
        city: geo.city,
        lat: geo.lat,
        lon: geo.lon,
        asn: geo.asn,
        isVpn: Boolean(geo.isVpn),
      },
    };
  });

  // Resolve active local LAN IPv4 & MAC + detect active local VPN tunnel via os.networkInterfaces()
  let localIp = '';
  let localMac = '';
  let vpnStatus = { active: false, adapterName: '', provider: '', interfaceIp: '' };
  try {
    const ifaces = os.networkInterfaces();
    vpnStatus = detectLocalVpnFromInterfaces(ifaces, adapters);
    const candidates = [];
    for (const [name, list] of Object.entries(ifaces)) {
      if (!Array.isArray(list)) continue;
      if (/loopback|vethernet|wsl|hyper-v|vmware|virtualbox|tailscale|zerotier|nordlynx/i.test(name)) {
        continue;
      }
      for (const addr of list) {
        if (!addr || addr.internal || addr.family !== 'IPv4') continue;
        if (!addr.address || addr.address.startsWith('169.254.')) continue;
        const isPrivate =
          addr.address.startsWith('192.168.') ||
          addr.address.startsWith('10.') ||
          /^172\.(1[6-9]|2\d|3[0-1])\./.test(addr.address);
        const isEth = /ethernet|lan/i.test(name);
        candidates.push({
          address: addr.address,
          mac: addr.mac ? addr.mac.toUpperCase() : '',
          score: (isPrivate ? 10 : 0) + (isEth ? 4 : 0),
        });
      }
    }
    candidates.sort((a, b) => b.score - a.score);
    if (candidates[0]) {
      localIp = candidates[0].address;
      localMac = candidates[0].mac;
    }
  } catch {
    // Ignore interface lookup errors
  }

  return {
    supported: true,
    platform: 'win32',
    timestamp: now,
    hostname: String(raw.hostname || os.hostname()),
    localIp: localIp || undefined,
    localMac: localMac || undefined,
    vpnStatus,
    totalInBps,
    totalOutBps,
    packetsInPerSec,
    packetsOutPerSec,
    packetDrops,
    connections: enrichedConnections,
    processes: enrichedProcesses,
    dnsCache,
    neighbors,
    firewallRules,
    // Measured per-process bytes from the ETW helper, or the reason there are
    // none. ADDITIVE: nothing above this line changes behaviour, and no existing
    // consumer reads it. Phase 3 is where windowsLiveAdapter stops apportioning
    // adapter totals by socket share and starts looking these up, with the
    // estimate path kept for `available: false`.
    etw: etwLive,
  };
}

/**
 * Never let a helper problem break the snapshot the rest of the app depends on.
 * A thrown error here would take down firewall state, the process list and the
 * connection table along with it, to report that one optional measurement is
 * unavailable.
 */
function etwDrain() {
  try {
    return etwHelper.drainAccounting();
  } catch {
    return { byPid: [], in: 0, out: 0 };
  }
}

function etwSnapshot() {
  try {
    return etwHelper.getSnapshot();
  } catch (err) {
    return {
      available: false,
      phase: 'error',
      reason: 'bridge_error',
      detail: err && err.message ? err.message : String(err),
      rows: [],
      rowsTruncated: false,
      lost: 0,
    };
  }
}

let cachedHardwareSnapshot = null;
let cachedHardwareSnapshotAt = 0;
let inFlightHardwarePoll = null;
let systemDriveLookupStarted = false;

/**
 * Find the drive behind the system volume, once, and hand it to the
 * LibreHardwareMonitor reader. Deliberately fire-and-forget: the readings it
 * unlocks are optional, so a failure here must not fail or delay a poll.
 */
function ensureSystemDriveModel() {
  if (systemDriveLookupStarted) return;
  systemDriveLookupStarted = true;
  execFileSafe(
    POWERSHELL_EXE,
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', SYSTEM_DRIVE_B64],
    { timeout: 10000 }
  )
    .then(({ stdout }) => {
      const model = String(stdout || '').trim();
      if (model) lhmSensors.setSystemDriveModel(model);
    })
    .catch(() => {
      // No model means the drive temperature stays null, which is the same
      // thing the page shows when LibreHardwareMonitor is not running.
    });
}

async function pollHardwareSnapshot() {
  if (!IS_WINDOWS) {
    return { supported: false, platform: process.platform };
  }
  // Same bargain as the ETW helper: started on the first poll rather than at
  // launch, so an app that never opens the Hardware page never spawns it, and
  // a machine with no NVIDIA driver pays exactly one failed spawn before
  // settling into unavailable for good.
  nvidiaSensors.start({ intervalMs: 2000 });
  // Optional, and on its own timer: a machine without LibreHardwareMonitor
  // pays one refused loopback connection every 30 seconds and nothing else.
  ensureSystemDriveModel();
  lhmSensors.start({});
  const nowCheck = Date.now();
  if (cachedHardwareSnapshot && nowCheck - cachedHardwareSnapshotAt < 1800) {
    return cachedHardwareSnapshot;
  }
  if (inFlightHardwarePoll) {
    return inFlightHardwarePoll;
  }
  inFlightHardwarePoll = pollHardwareSnapshotInternal()
    .then((res) => {
      cachedHardwareSnapshot = res;
      cachedHardwareSnapshotAt = Date.now();
      return res;
    })
    .finally(() => {
      inFlightHardwarePoll = null;
    });
  return inFlightHardwarePoll;
}

async function pollHardwareSnapshotInternal() {

  const { stdout } = await execFileSafe(
    POWERSHELL_EXE,
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', HARDWARE_SNAPSHOT_B64],
    { timeout: 10000 }
  );
  const raw = JSON.parse(stdout.trim() || '{}');
  const now = Number(raw.timestamp) || Date.now();
  const logicalCores = Math.max(1, Number(raw.cpuCores) || os.cpus().length || 4);

  const processes = asArray(raw.processes).map((p) => {
    const pid = Number(p.pid) || 0;
    const cpuSec = Number(p.cpuSec) || 0;
    let cpuPct = 0;
    const prev = prevProcCpuSample.get(pid);
    if (prev && now > prev.timestamp && cpuSec >= prev.cpuSec) {
      const dtSec = Math.max(0.5, (now - prev.timestamp) / 1000);
      cpuPct = Math.min(100, Math.round((((cpuSec - prev.cpuSec) / dtSec) / logicalCores) * 1000) / 10);
    }
    prevProcCpuSample.set(pid, { timestamp: now, cpuSec });
    return {
      pid,
      name: String(p.name || 'Process'),
      ramMB: Number(p.ramMB) || 0,
      cpuPct,
    };
  });

  // Trim stale PIDs from cache
  if (prevProcCpuSample.size > 300) {
    for (const [k, v] of prevProcCpuSample.entries()) {
      if (now - v.timestamp > 60_000) prevProcCpuSample.delete(k);
    }
  }

  /**
   * Disk throughput, deltaed from the cumulative counters.
   *
   * The script reports totals, not rates, and the perf timestamp travels with
   * them so the elapsed time is the one the counters were actually sampled
   * over rather than wall-clock between polls. The first poll has nothing to
   * subtract from and reports null, which the page shows as "collecting".
   */
  let diskReadMBs = null;
  let diskWriteMBs = null;
  const readTotal = Number(raw.diskReadBytesTotal);
  const writeTotal = Number(raw.diskWriteBytesTotal);
  const perfTs = Number(raw.diskPerfTimestamp);
  const perfFreq = Number(raw.diskPerfFrequency);
  if (
    Number.isFinite(readTotal) &&
    Number.isFinite(writeTotal) &&
    Number.isFinite(perfTs) &&
    Number.isFinite(perfFreq) &&
    perfFreq > 0
  ) {
    const prev = prevDiskSample;
    if (prev && perfTs > prev.perfTs && readTotal >= prev.readTotal && writeTotal >= prev.writeTotal) {
      const dtSec = (perfTs - prev.perfTs) / perfFreq;
      if (dtSec > 0.05) {
        diskReadMBs = Math.round(((readTotal - prev.readTotal) / dtSec / 1048576) * 10) / 10;
        diskWriteMBs = Math.round(((writeTotal - prev.writeTotal) / dtSec / 1048576) * 10) / 10;
      }
    }
    prevDiskSample = { perfTs, readTotal, writeTotal };
  }

  const activity = diskActivity(prevDiskActivity, asArray(raw.diskActivity));
  prevDiskActivity = activity.next;

  const coreList = asArray(raw.cores)
    .map((c) => Math.min(100, Math.max(0, Number(c) || 0)))
    .slice(0, 128);

  const numOrNull = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

  /**
   * GPU sensors.
   *
   * Everything here comes from nvidia-smi or is null -- there is no partial
   * credit. Utilization, temperature, board power and clocks have no other
   * source on Windows that this app is willing to use: the per-engine counters
   * cost ~4.8 s to read, and everything else needs a kernel driver.
   *
   * VRAM is the one field with two sources. The GPU adapter memory counter
   * measured in agreement with nvidia-smi (2.15 vs 2.10 GiB on the same card),
   * so it stays as the fallback for used VRAM on a non-NVIDIA machine. The
   * *total* has only one trustworthy source: Win32_VideoController.AdapterRAM
   * reported 4.29 GB for a 24 GB card, so without nvidia-smi this app publishes
   * no total at all rather than a wrong one.
   *
   * nvidia-smi reports mebibytes; PowerShell's 1GB is also binary, so the two
   * paths land in the same unit.
   */
  const gpuSensors = nvidiaSensors.getSnapshot();
  const gpu = gpuSensors.available ? gpuSensors.primary : null;
  const mibToGb = (mib) => (mib === null || mib === undefined ? null : Math.round((mib / 1024) * 10) / 10);

  /**
   * Board and CPU sensors, if the user runs LibreHardwareMonitor. All null
   * otherwise, and that is the ordinary case -- these readings are a bonus for
   * someone who already runs it, never a requirement. See lhmSensors.cjs for
   * why Windows itself cannot supply any of them.
   */
  const lhm = lhmSensors.getSnapshot();

  return {
    supported: true,
    timestamp: now,
    cpuPct: Math.min(100, Math.max(0, Number(raw.cpuPct) || 0)),
    cpuUserPct: Math.min(100, Math.max(0, Number(raw.cpuUserPct) || 0)),
    cpuSysPct: Math.min(100, Math.max(0, Number(raw.cpuSysPct) || 0)),
    cpuClockGhz: Number(raw.cpuClockGhz) || 0,
    cpuCores: logicalCores,
    cores: coreList,
    ramUsedGB: Number(raw.ramUsedGB) || 0,
    ramTotalGB: Number(raw.ramTotalGB) || 16,
    ramCachedGB: numOrNull(raw.ramCachedGB),
    ramSwapGB: numOrNull(raw.ramSwapGB),
    gpuName: gpu ? gpu.name : String(raw.gpuName || 'Windows Display Adapter'),
    gpuSensorSource: gpu ? 'nvidia-smi' : null,
    gpuSensorReason: gpu ? null : gpuSensors.reason,
    gpuCount: gpuSensors.gpuCount,
    gpuPct: gpu ? gpu.utilizationPct : null,
    gpuTempC: gpu ? gpu.temperatureC : null,
    gpuPowerW: gpu ? gpu.powerW : null,
    gpuClockMhz: gpu ? gpu.clockMhz : null,
    gpuMemClockMhz: gpu ? gpu.memClockMhz : null,
    gpuFanPct: gpu ? gpu.fanPct : null,
    vramUsedGB: gpu ? mibToGb(gpu.vramUsedMB) : numOrNull(raw.vramUsedGB),
    vramTotalGB: gpu ? mibToGb(gpu.vramTotalMB) : null,
    boardSensorSource: lhm.available ? 'librehardwaremonitor' : null,
    cpuTempC: lhm.cpuPackageTempC,
    cpuPackageW: lhm.cpuPackageW,
    gpuHotSpotTempC: lhm.gpuHotSpotTempC,
    vrmTempC: lhm.vrmTempC,
    pchTempC: lhm.pchTempC,
    systemDriveTempC: lhm.systemDriveTempC,
    systemDriveName: lhm.systemDriveName,
    diskReadMBs,
    diskWriteMBs,
    diskBusyPct: activity.busyPct,
    diskQueue: activity.queue,
    diskUsedGB: Number(raw.diskUsedGB) || 0,
    diskTotalGB: Number(raw.diskTotalGB) || 512,
    disks: asArray(raw.disks)
      .filter((d) => d && d.drive && Number(d.totalGB) > 0)
      .map((d) => ({
        drive: String(d.drive),
        usedGB: Math.max(0, Number(d.usedGB) || 0),
        totalGB: Math.max(1, Number(d.totalGB) || 1),
      })),
    nicName: String(raw.nicName || 'Windows Network Adapter'),
    nicLinkMbps: Number(raw.nicLinkMbps) || 1000,
    uptimeSeconds: Number(raw.uptimeSeconds) || Math.round(os.uptime()),
    processes,
  };
}

async function scanLanNeighbors() {
  if (!IS_WINDOWS) return [];
  try {
    return await lanDiscovery.runDeepLanDiscovery();
  } catch {
    const { stdout } = await execFileSafe(
      POWERSHELL_EXE,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', LAN_NEIGHBOR_SCAN_B64],
      { timeout: 20000 }
    );
    const parsed = JSON.parse(stdout.trim() || '[]');
    return asArray(parsed);
  }
}

// ---------------------------------------------------------------------------
// Windows Defender Firewall Enforcement (netsh.exe, GlassShark_ prefix scoped)
// ---------------------------------------------------------------------------

async function blockAppInFirewall(ruleId, programPath) {
  if (!IS_WINDOWS) return { ok: false, error: 'Windows Defender Firewall requires Windows 11.' };
  const validPath = validateWindowsExecutablePath(programPath);
  const ruleOut = buildManagedRuleName(ruleId, 'app_out');
  const ruleIn = buildManagedRuleName(ruleId, 'app_in');

  // Remove any stale rules with the same managed name before adding
  await execFileSafe(NETSH_EXE, ['advfirewall', 'firewall', 'delete', 'rule', `name=${ruleOut}`]).catch(() => {});
  await execFileSafe(NETSH_EXE, ['advfirewall', 'firewall', 'delete', 'rule', `name=${ruleIn}`]).catch(() => {});

  await execFileSafe(NETSH_EXE, [
    'advfirewall',
    'firewall',
    'add',
    'rule',
    `name=${ruleOut}`,
    'dir=out',
    'action=block',
    `program=${validPath}`,
    'enable=yes',
    'profile=any',
  ]);
  await execFileSafe(NETSH_EXE, [
    'advfirewall',
    'firewall',
    'add',
    'rule',
    `name=${ruleIn}`,
    'dir=in',
    'action=block',
    `program=${validPath}`,
    'enable=yes',
    'profile=any',
  ]);

  return { ok: true, rules: [ruleOut, ruleIn] };
}

async function unblockAppInFirewall(ruleId) {
  if (!IS_WINDOWS) return { ok: false, error: 'Windows Defender Firewall requires Windows 11.' };
  const ruleOut = buildManagedRuleName(ruleId, 'app_out');
  const ruleIn = buildManagedRuleName(ruleId, 'app_in');

  await execFileSafe(NETSH_EXE, ['advfirewall', 'firewall', 'delete', 'rule', `name=${ruleOut}`]).catch(() => {});
  await execFileSafe(NETSH_EXE, ['advfirewall', 'firewall', 'delete', 'rule', `name=${ruleIn}`]).catch(() => {});

  return { ok: true, removed: [ruleOut, ruleIn] };
}

async function addCustomFirewallRule(ruleId, target, targetType, direction) {
  if (!IS_WINDOWS) return { ok: false, error: 'Windows Defender Firewall requires Windows 11.' };
  const dirs = normalizeDirections(direction);
  const created = [];

  if (targetType === 'ip') {
    const validIp = validateIpOrCidr(target);
    for (const dir of dirs) {
      const name = buildManagedRuleName(ruleId, `ip_${dir}`);
      await execFileSafe(NETSH_EXE, ['advfirewall', 'firewall', 'delete', 'rule', `name=${name}`]).catch(() => {});
      await execFileSafe(NETSH_EXE, [
        'advfirewall',
        'firewall',
        'add',
        'rule',
        `name=${name}`,
        `dir=${dir}`,
        'action=block',
        `remoteip=${validIp}`,
        'enable=yes',
        'profile=any',
      ]);
      created.push(name);
    }
    return { ok: true, rules: created };
  }

  if (targetType === 'port') {
    const validPort = validatePort(target);
    for (const dir of dirs) {
      for (const proto of ['TCP', 'UDP']) {
        const name = buildManagedRuleName(ruleId, `p_${dir}_${proto}`);
        await execFileSafe(NETSH_EXE, ['advfirewall', 'firewall', 'delete', 'rule', `name=${name}`]).catch(() => {});
        await execFileSafe(NETSH_EXE, [
          'advfirewall',
          'firewall',
          'add',
          'rule',
          `name=${name}`,
          `dir=${dir}`,
          'action=block',
          `protocol=${proto}`,
          `remoteport=${validPort}`,
          'enable=yes',
          'profile=any',
        ]);
        created.push(name);
      }
    }
    return { ok: true, rules: created };
  }

  if (targetType === 'domain') {
    const validDomain = validateDomain(target);
    let ips = [];
    try {
      const v4 = await dns.resolve4(validDomain).catch(() => []);
      const v6 = await dns.resolve6(validDomain).catch(() => []);
      ips = [...v4, ...v6].map((ip) => validateIpOrCidr(ip)).slice(0, 16);
    } catch {
      ips = [];
    }
    if (ips.length === 0) {
      return {
        ok: false,
        error: `Could not resolve DNS addresses for ${validDomain}.`,
      };
    }
    const remoteIpList = ips.join(',');
    for (const dir of dirs) {
      const name = buildManagedRuleName(ruleId, `dom_${dir}`);
      await execFileSafe(NETSH_EXE, ['advfirewall', 'firewall', 'delete', 'rule', `name=${name}`]).catch(() => {});
      await execFileSafe(NETSH_EXE, [
        'advfirewall',
        'firewall',
        'add',
        'rule',
        `name=${name}`,
        `dir=${dir}`,
        'action=block',
        `remoteip=${remoteIpList}`,
        'enable=yes',
        'profile=any',
      ]);
      created.push(name);
    }
    return { ok: true, rules: created, resolvedIps: ips };
  }

  throw new Error('Unsupported firewall rule target type.');
}

async function removeCustomFirewallRule(ruleId) {
  if (!IS_WINDOWS) return { ok: false, error: 'Windows Defender Firewall requires Windows 11.' };
  const suffixes = [
    'ip_in',
    'ip_out',
    'dom_in',
    'dom_out',
    'p_in_TCP',
    'p_in_UDP',
    'p_out_TCP',
    'p_out_UDP',
  ];
  for (const sfx of suffixes) {
    const name = buildManagedRuleName(ruleId, sfx);
    await execFileSafe(NETSH_EXE, ['advfirewall', 'firewall', 'delete', 'rule', `name=${name}`]).catch(() => {});
  }
  return { ok: true };
}

async function setLockdownMode(enabled) {
  if (!IS_WINDOWS) return { ok: false, error: 'Windows Defender Firewall requires Windows 11.' };
  const ruleNameV4 = 'GlassShark_Lockdown_Out';
  const ruleNameV6 = 'GlassShark_Lockdown_Out_IPv6';
  await execFileSafe(NETSH_EXE, ['advfirewall', 'firewall', 'delete', 'rule', `name=${ruleNameV4}`]).catch(() => {});
  await execFileSafe(NETSH_EXE, ['advfirewall', 'firewall', 'delete', 'rule', `name=${ruleNameV6}`]).catch(() => {});

  if (enabled) {
    // Blocks outbound non-loopback IPv4 traffic while preserving 127.0.0.0/8 loopback
    await execFileSafe(NETSH_EXE, [
      'advfirewall',
      'firewall',
      'add',
      'rule',
      `name=${ruleNameV4}`,
      'dir=out',
      'action=block',
      'remoteip=0.0.0.1-126.255.255.255,128.0.0.0-223.255.255.255',
      'enable=yes',
      'profile=any',
    ]);
    // Blocks outbound non-loopback IPv6 traffic while preserving ::1 loopback on dual-stack ISPs
    await execFileSafe(NETSH_EXE, [
      'advfirewall',
      'firewall',
      'add',
      'rule',
      `name=${ruleNameV6}`,
      'dir=out',
      'action=block',
      'remoteip=::2-ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
      'enable=yes',
      'profile=any',
    ]);
  }
  return { ok: true, lockdownEnabled: Boolean(enabled) };
}

async function relaunchAsAdmin(execPath) {
  if (!IS_WINDOWS) return { ok: false, error: 'UAC elevation is only available on Windows.' };
  const validExe = validateWindowsExecutablePath(execPath);
  await execFileSafe(
    POWERSHELL_EXE,
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', ELEVATE_SELF_B64],
    {
      timeout: 8000,
      env: { ...process.env, GLASSSHARK_ELEVATE_EXE: validExe },
    }
  );
  return { ok: true };
}

module.exports = {
  IS_WINDOWS,
  checkAdminPrivileges,
  pollNetworkSnapshot,
  stopEtwHelper: etwHelper.stop,
  stopGpuSensors: nvidiaSensors.stop,
  stopBoardSensors: lhmSensors.stop,
  pollHardwareSnapshot,
  scanLanNeighbors,
  blockAppInFirewall,
  unblockAppInFirewall,
  addCustomFirewallRule,
  removeCustomFirewallRule,
  setLockdownMode,
  relaunchAsAdmin,
  setHistoryStore,
};
