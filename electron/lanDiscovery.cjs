'use strict';

const { execFile } = require('child_process');
const dgram = require('dgram');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');

const IS_WINDOWS = process.platform === 'win32';
const POWERSHELL_EXE = path.join(
  process.env.SystemRoot || 'C:\\Windows',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe'
);

function encodePsCommand(script) {
  return Buffer.from(script, 'utf16le').toString('base64');
}

function execFileSafe(file, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      {
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
        timeout: options.timeout || 22000,
      },
      (err, stdout, stderr) => {
        if (err) {
          reject(new Error((stderr && stderr.trim()) || err.message || 'Command failed'));
          return;
        }
        resolve({ stdout: stdout || '', stderr: stderr || '' });
      }
    );
  });
}

function sanitizeLabel(raw, maxLen = 72) {
  if (!raw || typeof raw !== 'string') return '';
  return raw
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function isPrivateIpv4(ip) {
  if (typeof ip !== 'string') return false;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip.trim());
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  const c = Number(m[3]);
  const d = Number(m[4]);
  if ([a, b, c, d].some((n) => n < 0 || n > 255)) return false;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

// Strictly static PowerShell script (zero interpolated JS input):
// 1. Detects active IPv4 default gateway, local IP, local MAC, Ethernet vs Wi-Fi adapter details, and WLAN signal/SSID.
// 2. Runs a fast parallel /24 ICMP ping sweep (3x probes on responsive hosts for RTT & jitter estimation).
// 3. Reads Windows ARP neighbor table (Get-NetNeighbor).
// 4. Queries local router DNS server directly (Resolve-DnsName -Server $gwIp -Type PTR) AND Windows DNS so eero/router DHCP names resolve!
const DEEP_LAN_SWEEP_PS = `
$ErrorActionPreference = 'SilentlyContinue'

$gwIp = ''
$localIp = ''
$localMac = ''
$localLinkType = 'Ethernet'
$localLinkSpeedMbps = 1000
$localWifiSsid = ''
$localWifiSignalDbm = $null

$route = Get-NetRoute -DestinationPrefix '0.0.0.0/0' -AddressFamily IPv4 | Sort-Object RouteMetric, InterfaceMetric | Select-Object -First 1
if ($route) {
  $gwIp = $route.NextHop
  $ipObj = Get-NetIPAddress -InterfaceIndex $route.InterfaceIndex -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike '169.254.*' -and $_.IPAddress -ne '127.0.0.1' } | Select-Object -First 1
  if ($ipObj) { $localIp = $ipObj.IPAddress }
  $adapter = Get-NetAdapter -InterfaceIndex $route.InterfaceIndex | Select-Object -First 1
  if ($adapter) {
    $localMac = $adapter.MacAddress
    $desc = ($adapter.InterfaceDescription + ' ' + $adapter.Name).ToLower()
    if ($adapter.PhysicalMediaType -like '*802.11*' -or $desc -match 'wi-fi|wifi|wireless|wlan') {
      $localLinkType = 'Wi-Fi 6'
      try {
        $wlanOut = netsh wlan show interfaces 2>$null
        if ($wlanOut) {
          foreach ($line in $wlanOut) {
            if ($line -match '^\\s*SSID\\s*:\\s*(.+)$') { $localWifiSsid = $Matches[1].Trim() }
            elseif ($line -match '^\\s*Radio type\\s*:\\s*(.+)$') {
              $rt = $Matches[1].Trim()
              if ($rt -match '802\\.11be|802\\.11ax') { $localLinkType = 'Wi-Fi 6' }
              elseif ($rt -match '802\\.11ac') { $localLinkType = 'Wi-Fi 5' }
            }
            elseif ($line -match '^\\s*Signal\\s*:\\s*(\\d+)%') {
              $pct = [int]$Matches[1]
              $localWifiSignalDbm = [int]([math]::Round(($pct / 2.0) - 100))
            }
          }
        }
      } catch {}
    } else {
      $localLinkType = 'Ethernet'
    }
    if ($adapter.LinkSpeed -match '([0-9\\.]+)\\s*Gbps') { $localLinkSpeedMbps = [int]([double]$Matches[1] * 1000) }
    elseif ($adapter.LinkSpeed -match '([0-9\\.]+)\\s*Mbps') { $localLinkSpeedMbps = [int]([double]$Matches[1]) }
  }
}

# Pass 1: Fast parallel /24 subnet ping sweep (~0.5-1.8s) to wake ARP table and capture initial RTT
$rttMap = @{}
$jitterMap = @{}
$seedIp = if ($localIp) { $localIp } else { $gwIp }
if ($seedIp -and $seedIp -match '^(\\d+\\.\\d+\\.\\d+)\\.\\d+$') {
  $prefix = $Matches[1]
  $pings = New-Object System.Collections.Generic.List[object]
  $tasks = New-Object System.Collections.Generic.List[System.Threading.Tasks.Task]
  $ips = New-Object System.Collections.Generic.List[string]
  for ($octet = 1; $octet -le 254; $octet++) {
    $target = "$prefix.$octet"
    if ($target -eq $localIp) { continue }
    try {
      $p = New-Object System.Net.NetworkInformation.Ping
      $t = $p.SendPingAsync($target, 240)
      [void]$pings.Add($p)
      [void]$tasks.Add($t)
      [void]$ips.Add($target)
    } catch {}
  }
  if ($tasks.Count -gt 0) {
    try { [void][System.Threading.Tasks.Task]::WaitAll($tasks.ToArray(), 2400) } catch {}
  }
  for ($i = 0; $i -lt $tasks.Count; $i++) {
    $t = $tasks[$i]
    if ($t.IsCompleted -and -not $t.IsFaulted -and $t.Result -and $t.Result.Status -eq 'Success') {
      $rttMap[$ips[$i]] = [double]$t.Result.RoundtripTime
    }
    try { $pings[$i].Dispose() } catch {}
  }
}

$rawNeighbors = @(Get-NetNeighbor -AddressFamily IPv4 | Where-Object {
  $_.State -in @('Reachable', 'Stale', 'Delay', 'Probe', 'Permanent') -and
  $_.IPAddress -notlike '224.*' -and
  $_.IPAddress -notlike '239.*' -and
  $_.IPAddress -notlike '255.*' -and
  $_.IPAddress -notlike '169.254.*' -and
  $_.IPAddress -ne '127.0.0.1' -and
  $_.IPAddress -ne $localIp -and
  $_.LinkLayerAddress -and
  $_.LinkLayerAddress -ne '00-00-00-00-00-00' -and
  $_.LinkLayerAddress -ne 'FF-FF-FF-FF-FF-FF'
} | Select-Object -First 128)

# Pass 2: Second quick parallel ping on discovered neighbors to measure latency & jitter (helps distinguish Wired vs Wi-Fi)
if ($rawNeighbors.Count -gt 0) {
  $p2 = New-Object System.Collections.Generic.List[object]
  $t2 = New-Object System.Collections.Generic.List[System.Threading.Tasks.Task]
  $ip2 = New-Object System.Collections.Generic.List[string]
  foreach ($n in $rawNeighbors) {
    try {
      $p = New-Object System.Net.NetworkInformation.Ping
      $t = $p.SendPingAsync($n.IPAddress, 250)
      [void]$p2.Add($p)
      [void]$t2.Add($t)
      [void]$ip2.Add($n.IPAddress)
    } catch {}
  }
  if ($t2.Count -gt 0) {
    try { [void][System.Threading.Tasks.Task]::WaitAll($t2.ToArray(), 900) } catch {}
  }
  for ($i = 0; $i -lt $t2.Count; $i++) {
    $t = $t2[$i]
    $ip = $ip2[$i]
    if ($t.IsCompleted -and -not $t.IsFaulted -and $t.Result -and $t.Result.Status -eq 'Success') {
      $r2 = [double]$t.Result.RoundtripTime
      if ($rttMap.ContainsKey($ip)) {
        $r1 = $rttMap[$ip]
        $jitterMap[$ip] = [math]::Abs($r2 - $r1)
        $rttMap[$ip] = [math]::Round(($r1 + $r2) / 2.0, 1)
      } else {
        $rttMap[$ip] = $r2
        $jitterMap[$ip] = 0
      }
    }
    try { $p2[$i].Dispose() } catch {}
  }
}

# Resolve reverse DNS both via OS resolver (async) AND directly via the router's own DNS server ($gwIp, e.g. eero 192.168.4.1)
$dnsTasks = @{}
foreach ($n in $rawNeighbors) {
  if (-not $dnsTasks.ContainsKey($n.IPAddress)) {
    try { $dnsTasks[$n.IPAddress] = [System.Net.Dns]::GetHostEntryAsync($n.IPAddress) } catch {}
  }
}
if ($dnsTasks.Count -gt 0) {
  try { [void][System.Threading.Tasks.Task]::WaitAll([System.Threading.Tasks.Task[]]$dnsTasks.Values, 1200) } catch {}
}

$neighbors = @($rawNeighbors | ForEach-Object {
  $ip = $_.IPAddress
  $hostName = ''
  $t = $dnsTasks[$ip]
  if ($t -and $t.IsCompleted -and -not $t.IsFaulted -and $t.Result -and $t.Result.HostName) {
    if ($t.Result.HostName -ne $ip) {
      $hostName = $t.Result.HostName
    }
  }
  # Fallback direct PTR query to router gateway DNS (e.g. eero local DNS) if OS DNS didn't return a name
  if (-not $hostName -and $gwIp) {
    try {
      $ptr = Resolve-DnsName -Name $ip -Server $gwIp -Type PTR -DnsOnly -QuickTimeout -ErrorAction SilentlyContinue | Select-Object -First 1
      if ($ptr -and $ptr.NameHost -and $ptr.NameHost -ne $ip) {
        $hostName = $ptr.NameHost
      }
    } catch {}
  }
  [PSCustomObject]@{
    ip = $ip
    mac = $_.LinkLayerAddress
    state = $_.State.ToString()
    iface = $_.InterfaceAlias
    hostname = $hostName
    isGateway = ($gwIp -ne '' -and $ip -eq $gwIp)
    rttMs = if ($rttMap.ContainsKey($ip)) { $rttMap[$ip] } else { $null }
    jitterMs = if ($jitterMap.ContainsKey($ip)) { $jitterMap[$ip] } else { $null }
  }
})

[PSCustomObject]@{
  gatewayIp = $gwIp
  localIp = $localIp
  localMac = $localMac
  localLinkType = $localLinkType
  localLinkSpeedMbps = $localLinkSpeedMbps
  localWifiSsid = $localWifiSsid
  localWifiSignalDbm = $localWifiSignalDbm
  neighbors = $neighbors
} | ConvertTo-Json -Depth 4 -Compress
`;

const DEEP_LAN_SWEEP_B64 = encodePsCommand(DEEP_LAN_SWEEP_PS);

// ---------------------------------------------------------------------------
// Native Node.js Local Discovery Protocols (mDNS, SSDP/UPnP, NetBIOS, Port Probe)
// ---------------------------------------------------------------------------

function buildDnsNameBytes(name) {
  const parts = name.split('.').filter(Boolean);
  const bufs = [];
  for (const part of parts) {
    const b = Buffer.from(part, 'utf8');
    bufs.push(Buffer.from([b.length]), b);
  }
  bufs.push(Buffer.from([0]));
  return Buffer.concat(bufs);
}

function buildMdnsQuery(qnames, qtype = 12) {
  // DNS header: ID=0, Flags=0, QDCOUNT=qnames.length, ANCOUNT=0, NSCOUNT=0, ARCOUNT=0
  const header = Buffer.alloc(12);
  header.writeUInt16BE(qnames.length, 4);
  const questions = [];
  for (const qn of qnames) {
    const nameBuf = buildDnsNameBytes(qn);
    const tail = Buffer.alloc(4);
    tail.writeUInt16BE(qtype, 0); // 12 = PTR
    tail.writeUInt16BE(1, 2); // IN class
    questions.push(nameBuf, tail);
  }
  return Buffer.concat([header, ...questions]);
}

function readDnsName(buf, offset, depth = 0) {
  if (depth > 10 || offset < 0 || offset >= buf.length) return { name: '', nextOffset: offset };
  const labels = [];
  let pos = offset;
  let jumped = false;
  let nextOffset = offset;

  while (pos < buf.length) {
    const len = buf[pos];
    if (len === 0) {
      if (!jumped) nextOffset = pos + 1;
      break;
    }
    if ((len & 0xc0) === 0xc0) {
      if (pos + 1 >= buf.length) break;
      const ptr = ((len & 0x3f) << 8) | buf[pos + 1];
      if (!jumped) nextOffset = pos + 2;
      const target = readDnsName(buf, ptr, depth + 1);
      if (target.name) labels.push(target.name);
      jumped = true;
      break;
    }
    pos += 1;
    if (pos + len > buf.length) break;
    labels.push(buf.slice(pos, pos + len).toString('utf8'));
    pos += len;
    if (!jumped) nextOffset = pos;
  }

  return { name: labels.join('.'), nextOffset };
}

function parseMdnsPacket(buf, rinfoAddress, resultsByIp) {
  if (!buf || buf.length < 12) return;
  const qdCount = buf.readUInt16BE(4);
  const anCount = buf.readUInt16BE(6);
  const nsCount = buf.readUInt16BE(8);
  const arCount = buf.readUInt16BE(10);
  let pos = 12;

  for (let i = 0; i < qdCount && pos < buf.length; i++) {
    const res = readDnsName(buf, pos);
    pos = res.nextOffset + 4;
  }

  const totalRecords = Math.min(64, anCount + nsCount + arCount);
  const discoveredNames = [];
  const discoveredServices = [];
  const discoveredIps = [];

  for (let i = 0; i < totalRecords && pos + 10 <= buf.length; i++) {
    const rrName = readDnsName(buf, pos);
    pos = rrName.nextOffset;
    if (pos + 10 > buf.length) break;
    const type = buf.readUInt16BE(pos);
    const rdLength = buf.readUInt16BE(pos + 8);
    pos += 10;
    if (pos + rdLength > buf.length) break;
    const rdataStart = pos;

    if (type === 1 && rdLength === 4) {
      // A record
      const ip = `${buf[rdataStart]}.${buf[rdataStart + 1]}.${buf[rdataStart + 2]}.${buf[rdataStart + 3]}`;
      if (isPrivateIpv4(ip)) {
        discoveredIps.push(ip);
        if (rrName.name) discoveredNames.push(rrName.name);
      }
    } else if (type === 12) {
      // PTR record
      const ptr = readDnsName(buf, rdataStart);
      if (ptr.name) {
        if (ptr.name.includes('._tcp.local') || ptr.name.includes('._udp.local')) {
          const instance = ptr.name.split('._')[0];
          if (instance && !instance.startsWith('_')) discoveredNames.push(instance);
          if (/airplay/i.test(ptr.name)) discoveredServices.push('AirPlay');
          if (/raop/i.test(ptr.name)) discoveredServices.push('AirPlay Audio');
          if (/googlecast/i.test(ptr.name)) discoveredServices.push('Chromecast');
          if (/hap/i.test(ptr.name)) discoveredServices.push('HomeKit');
          if (/ipp|printer/i.test(ptr.name)) discoveredServices.push('Printer');
          if (/smb/i.test(ptr.name)) discoveredServices.push('SMB Share');
          if (/sonos/i.test(ptr.name)) discoveredServices.push('Sonos');
          if (/companion-link|sleep-proxy/i.test(ptr.name)) discoveredServices.push('Apple Device');
          if (/spotify/i.test(ptr.name)) discoveredServices.push('Spotify Connect');
          if (/matter/i.test(ptr.name)) discoveredServices.push('Matter IoT');
        } else if (rrName.name.endsWith('.in-addr.arpa')) {
          discoveredNames.push(ptr.name);
        }
      }
    } else if (type === 33 && rdLength > 6) {
      // SRV record
      const target = readDnsName(buf, rdataStart + 6);
      if (target.name) discoveredNames.push(target.name);
    }

    pos += rdLength;
  }

  const targetIps = discoveredIps.length > 0 ? discoveredIps : isPrivateIpv4(rinfoAddress) ? [rinfoAddress] : [];
  for (const ip of targetIps) {
    const entry = resultsByIp.get(ip) || { names: new Set(), services: new Set() };
    for (const rawName of discoveredNames) {
      const cleaned = sanitizeLabel(
        rawName
          .replace(/\.local\.?$/i, '')
          .replace(/^[0-9A-F]{12}@/i, '') // Strip AirPlay MAC prefix like "AABBCCDDEEFF@Living Room TV"
          .trim()
      );
      if (cleaned && !cleaned.startsWith('_') && cleaned.length >= 2) {
        entry.names.add(cleaned);
      }
    }
    for (const svc of discoveredServices) entry.services.add(svc);
    resultsByIp.set(ip, entry);
  }
}

function discoverMdnsDevices(targetIps, durationMs = 1400) {
  return new Promise((resolve) => {
    const resultsByIp = new Map();
    let sock;
    try {
      sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    } catch {
      resolve(resultsByIp);
      return;
    }

    const timer = setTimeout(() => {
      try {
        sock.close();
      } catch {
        // ignore
      }
      resolve(resultsByIp);
    }, durationMs);

    sock.on('error', () => {
      clearTimeout(timer);
      try {
        sock.close();
      } catch {
        // ignore
      }
      resolve(resultsByIp);
    });

    sock.on('message', (msg, rinfo) => {
      try {
        parseMdnsPacket(msg, rinfo.address, resultsByIp);
      } catch {
        // ignore malformed packets
      }
    });

    sock.bind(0, () => {
      try {
        sock.setMulticastTTL(255);
      } catch {
        // ignore
      }
      const serviceQueries = [
        '_airplay._tcp.local',
        '_googlecast._tcp.local',
        '_hap._tcp.local',
        '_ipp._tcp.local',
        '_smb._tcp.local',
        '_sonos._tcp.local',
        '_companion-link._tcp.local',
        '_workstation._tcp.local',
        '_services._dns-sd._udp.local',
      ];
      try {
        const pkt = buildMdnsQuery(serviceQueries, 12);
        sock.send(pkt, 0, pkt.length, 5353, '224.0.0.251');
      } catch {
        // ignore
      }

      // Also send reverse mDNS PTR queries for discovered IPs (batched 8 per packet)
      const arpaNames = (targetIps || [])
        .filter((ip) => isPrivateIpv4(ip))
        .slice(0, 48)
        .map((ip) => `${ip.split('.').reverse().join('.')}.in-addr.arpa`);

      for (let i = 0; i < arpaNames.length; i += 8) {
        const batch = arpaNames.slice(i, i + 8);
        try {
          const pkt = buildMdnsQuery(batch, 12);
          sock.send(pkt, 0, pkt.length, 5353, '224.0.0.251');
        } catch {
          // ignore
        }
      }
    });
  });
}

function fetchLocalXmlText(urlStr, allowedIp, timeoutMs = 1100) {
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = new URL(urlStr);
    } catch {
      resolve('');
      return;
    }
    if (parsed.protocol !== 'http:') {
      resolve('');
      return;
    }
    if (!isPrivateIpv4(parsed.hostname) || (allowedIp && parsed.hostname !== allowedIp)) {
      resolve('');
      return;
    }

    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port || 80,
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
        timeout: timeoutMs,
        headers: { 'User-Agent': 'GlassShark-LAN-Inspector/1.0' },
      },
      (res) => {
        if ((res.statusCode || 0) < 200 || (res.statusCode || 0) >= 300) {
          res.resume();
          resolve('');
          return;
        }
        const chunks = [];
        let total = 0;
        res.on('data', (chunk) => {
          total += chunk.length;
          if (total > 32 * 1024) {
            res.destroy();
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        res.on('error', () => resolve(''));
      }
    );
    req.on('timeout', () => {
      req.destroy();
      resolve('');
    });
    req.on('error', () => resolve(''));
    req.end();
  });
}

function extractXmlTag(xml, tagName) {
  const re = new RegExp(`<${tagName}[^>]*>([^<]{1,120})</${tagName}>`, 'i');
  const m = re.exec(xml);
  return m ? sanitizeLabel(m[1]) : '';
}

function discoverSsdpDevices(durationMs = 1300) {
  return new Promise((resolve) => {
    const locationsByIp = new Map();
    const serversByIp = new Map();
    let sock;
    try {
      sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    } catch {
      resolve(new Map());
      return;
    }

    const finish = async () => {
      try {
        sock.close();
      } catch {
        // ignore
      }
      const results = new Map();
      const entries = Array.from(locationsByIp.entries()).slice(0, 24);
      await Promise.all(
        entries.map(async ([ip, locationUrl]) => {
          const info = {
            friendlyName: '',
            manufacturer: '',
            modelName: '',
            server: serversByIp.get(ip) || '',
          };
          if (locationUrl) {
            const xml = await fetchLocalXmlText(locationUrl, ip, 1000);
            if (xml) {
              info.friendlyName = extractXmlTag(xml, 'friendlyName');
              info.manufacturer = extractXmlTag(xml, 'manufacturer');
              info.modelName = extractXmlTag(xml, 'modelName');
            }
          }
          if (info.friendlyName || info.manufacturer || info.modelName || info.server) {
            results.set(ip, info);
          }
        })
      );
      resolve(results);
    };

    const timer = setTimeout(finish, durationMs);

    sock.on('error', () => {
      clearTimeout(timer);
      try {
        sock.close();
      } catch {
        // ignore
      }
      resolve(new Map());
    });

    sock.on('message', (msg, rinfo) => {
      const ip = rinfo.address;
      if (!isPrivateIpv4(ip)) return;
      const text = msg.toString('utf8');
      const locMatch = /^LOCATION:\s*(.+)$/im.exec(text);
      const srvMatch = /^SERVER:\s*(.+)$/im.exec(text);
      if (locMatch && !locationsByIp.has(ip)) {
        locationsByIp.set(ip, locMatch[1].trim());
      }
      if (srvMatch && !serversByIp.has(ip)) {
        serversByIp.set(ip, sanitizeLabel(srvMatch[1]));
      }
    });

    sock.bind(0, () => {
      const searchPayload = Buffer.from(
        'M-SEARCH * HTTP/1.1\r\n' +
          'HOST: 239.255.255.250:1900\r\n' +
          'MAN: "ssdp:discover"\r\n' +
          'MX: 1\r\n' +
          'ST: ssdp:all\r\n\r\n',
        'utf8'
      );
      try {
        sock.send(searchPayload, 0, searchPayload.length, 1900, '239.255.255.250');
      } catch {
        // ignore
      }
    });
  });
}

function queryNetbiosNames(ips, durationMs = 1100) {
  return new Promise((resolve) => {
    const namesByIp = new Map();
    const validIps = (ips || []).filter((ip) => isPrivateIpv4(ip)).slice(0, 64);
    if (validIps.length === 0) {
      resolve(namesByIp);
      return;
    }

    let sock;
    try {
      sock = dgram.createSocket('udp4');
    } catch {
      resolve(namesByIp);
      return;
    }

    const timer = setTimeout(() => {
      try {
        sock.close();
      } catch {
        // ignore
      }
      resolve(namesByIp);
    }, durationMs);

    sock.on('error', () => {
      clearTimeout(timer);
      try {
        sock.close();
      } catch {
        // ignore
      }
      resolve(namesByIp);
    });

    sock.on('message', (msg, rinfo) => {
      const ip = rinfo.address;
      if (!isPrivateIpv4(ip) || msg.length < 57) return;
      try {
        const numNames = msg[56];
        for (let i = 0; i < numNames; i++) {
          const offset = 57 + i * 18;
          if (offset + 18 > msg.length) break;
          const rawName = msg.slice(offset, offset + 15).toString('ascii').trim();
          const suffix = msg[offset + 15];
          const flags = msg.readUInt16BE(offset + 16);
          const isGroup = (flags & 0x8000) !== 0;
          // Suffix 0x00 or 0x20 unique name = workstation / file server computer name
          if (!isGroup && (suffix === 0x00 || suffix === 0x20) && rawName) {
            const clean = sanitizeLabel(rawName, 40);
            if (clean && !clean.startsWith('__')) {
              namesByIp.set(ip, clean);
              break;
            }
          }
        }
      } catch {
        // ignore malformed NetBIOS reply
      }
    });

    // Standard NBSTAT wildcard query packet for UDP port 137
    const nbstat = Buffer.from([
      0x80, 0xf0, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
      0x20, 0x43, 0x4b, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41,
      0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41,
      0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x41, 0x00, 0x00, 0x21,
      0x00, 0x01,
    ]);

    sock.bind(0, () => {
      for (const ip of validIps) {
        try {
          sock.send(nbstat, 0, nbstat.length, 137, ip);
        } catch {
          // ignore
        }
      }
    });
  });
}

const FINGERPRINT_PORTS = [
  { port: 62078, label: 'Apple iOS' },
  { port: 8060, label: 'Roku' },
  { port: 8008, label: 'Chromecast' },
  { port: 1400, label: 'Sonos' },
  { port: 554, label: 'RTSP Camera' },
  { port: 631, label: 'IPP Printer' },
  { port: 9100, label: 'Printer' },
  { port: 445, label: 'SMB Share' },
  { port: 5357, label: 'Windows WSD' },
  { port: 3389, label: 'Windows RDP' },
  { port: 548, label: 'Apple AFP' },
  { port: 5000, label: 'NAS / Web' },
  { port: 5900, label: 'VNC' },
  { port: 23, label: 'Telnet' },
  { port: 21, label: 'FTP' },
  { port: 22, label: 'SSH' },
  { port: 80, label: 'HTTP' },
  { port: 8080, label: 'HTTP-Alt' },
  { port: 443, label: 'HTTPS' },
  { port: 8443, label: 'HTTPS-Alt' },
];

function checkTcpPort(ip, port, timeoutMs = 260) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let done = false;
    const finish = (open) => {
      if (done) return;
      done = true;
      try {
        socket.destroy();
      } catch {
        // ignore
      }
      resolve(open);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    try {
      socket.connect(port, ip);
    } catch {
      finish(false);
    }
  });
}

async function probeDeviceServices(ips) {
  const servicesByIp = new Map();
  const extraNamesByIp = new Map();
  const validIps = (ips || []).filter((ip) => isPrivateIpv4(ip)).slice(0, 40);

  await Promise.all(
    validIps.map(async (ip) => {
      const openLabels = [];
      await Promise.all(
        FINGERPRINT_PORTS.map(async ({ port, label }) => {
          const open = await checkTcpPort(ip, port, 260);
          if (open) openLabels.push(label);
        })
      );
      if (openLabels.length > 0) {
        servicesByIp.set(ip, openLabels);
      }

      // Query Roku friendly name if Roku ECP port 8060 is open
      if (openLabels.includes('Roku')) {
        const xml = await fetchLocalXmlText(`http://${ip}:8060/query/device-info`, ip, 700);
        const name = extractXmlTag(xml, 'user-device-name') || extractXmlTag(xml, 'friendly-device-name') || extractXmlTag(xml, 'model-name');
        if (name) extraNamesByIp.set(ip, name);
      } else if (openLabels.includes('Chromecast')) {
        const raw = await fetchLocalXmlText(`http://${ip}:8008/setup/eureka_info`, ip, 700);
        try {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed.name === 'string' && parsed.name.trim()) {
            extraNamesByIp.set(ip, sanitizeLabel(parsed.name));
          }
        } catch {
          // ignore non-JSON
        }
      }
    })
  );

  return { servicesByIp, extraNamesByIp };
}

async function runDeepLanDiscovery() {
  if (!IS_WINDOWS) return [];

  // Phase 1: PowerShell subnet ping sweep + ARP table + router PTR DNS + local NIC Wi-Fi/Ethernet status
  const { stdout } = await execFileSafe(
    POWERSHELL_EXE,
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', DEEP_LAN_SWEEP_B64],
    { timeout: 22000 }
  );

  const sweep = JSON.parse(stdout.trim() || '{}');
  const rawNeighbors = Array.isArray(sweep.neighbors)
    ? sweep.neighbors
    : sweep.neighbors
      ? [sweep.neighbors]
      : [];

  const targetIps = rawNeighbors.map((n) => n.ip).filter((ip) => isPrivateIpv4(ip));

  // Phase 2: Run mDNS/Bonjour, UPnP/SSDP, NetBIOS, and local service fingerprinting concurrently (~1.5s total)
  const [mdnsMap, ssdpMap, netbiosMap, probeRes] = await Promise.all([
    discoverMdnsDevices(targetIps, 1400).catch(() => new Map()),
    discoverSsdpDevices(1300).catch(() => new Map()),
    queryNetbiosNames(targetIps, 1100).catch(() => new Map()),
    probeDeviceServices(targetIps).catch(() => ({
      servicesByIp: new Map(),
      extraNamesByIp: new Map(),
    })),
  ]);

  const enriched = rawNeighbors.map((n) => {
    const ip = String(n.ip || '');
    const mdns = mdnsMap.get(ip);
    const ssdp = ssdpMap.get(ip);
    const netbiosName = netbiosMap.get(ip) || '';
    const openServices = new Set(probeRes.servicesByIp.get(ip) || []);
    const extraName = probeRes.extraNamesByIp.get(ip) || '';

    if (mdns && mdns.services) {
      for (const s of mdns.services) openServices.add(s);
    }

    const mdnsName = mdns && mdns.names && mdns.names.size > 0 ? Array.from(mdns.names)[0] : '';
    const ssdpFriendlyName = ssdp?.friendlyName || extraName || '';
    const ssdpManufacturer = ssdp?.manufacturer || '';
    const ssdpModel = ssdp?.modelName || '';

    const discoverySources = ['ARP'];
    if (n.hostname) discoverySources.push('Router DNS');
    if (mdnsName || (mdns && mdns.services && mdns.services.size > 0)) discoverySources.push('mDNS');
    if (ssdpFriendlyName || ssdpManufacturer || ssdpModel) discoverySources.push('UPnP/SSDP');
    if (netbiosName) discoverySources.push('NetBIOS');
    if (openServices.size > 0) discoverySources.push('Service Probe');

    return {
      ip,
      mac: String(n.mac || '00-00-00-00-00-00'),
      state: String(n.state || 'Reachable'),
      iface: String(n.iface || ''),
      hostname: sanitizeLabel(n.hostname || ''),
      isGateway: Boolean(n.isGateway),
      localIp: String(sweep.localIp || ''),
      localMac: String(sweep.localMac || ''),
      localLinkType: String(sweep.localLinkType || 'Ethernet'),
      localLinkSpeedMbps: Number(sweep.localLinkSpeedMbps) || 1000,
      localWifiSsid: sanitizeLabel(sweep.localWifiSsid || ''),
      localWifiSignalDbm:
        typeof sweep.localWifiSignalDbm === 'number' ? sweep.localWifiSignalDbm : undefined,
      rttMs: typeof n.rttMs === 'number' ? n.rttMs : undefined,
      jitterMs: typeof n.jitterMs === 'number' ? n.jitterMs : undefined,
      mdnsName,
      ssdpFriendlyName,
      ssdpManufacturer,
      ssdpModel,
      netbiosName,
      openServices: Array.from(openServices).slice(0, 12),
      discoverySources,
    };
  });

  // Always return local PC metadata even if zero neighbors replied
  if (enriched.length === 0 && sweep.localIp) {
    return [
      {
        ip: sweep.gatewayIp || '',
        mac: '00-00-00-00-00-00',
        state: 'Reachable',
        iface: String(sweep.localLinkType || 'Ethernet'),
        hostname: '',
        isGateway: true,
        localIp: String(sweep.localIp || ''),
        localMac: String(sweep.localMac || ''),
        localLinkType: String(sweep.localLinkType || 'Ethernet'),
        localLinkSpeedMbps: Number(sweep.localLinkSpeedMbps) || 1000,
        localWifiSsid: sanitizeLabel(sweep.localWifiSsid || ''),
        localWifiSignalDbm:
          typeof sweep.localWifiSignalDbm === 'number' ? sweep.localWifiSignalDbm : undefined,
      },
    ].filter((x) => Boolean(x.ip));
  }

  return enriched;
}

module.exports = {
  runDeepLanDiscovery,
  isPrivateIpv4,
};
