<#
.SYNOPSIS
  Runs the built ETW helper for a few seconds and checks its output.

.DESCRIPTION
  Requires an ELEVATED PowerShell: the helper cannot create an ETW session
  otherwise, and will exit 2 with a not_elevated fatal (which is itself a
  valid thing to see — it is the path a standard-account user hits).

  Prints aggregates only. Remote addresses are masked to private-vs-public,
  because a real bucket names every endpoint this machine is talking to.
  The raw NDJSON is kept at helper/spike/out/helper-run.ndjson, which is
  gitignored — delete it when done.

.EXAMPLE
  .\Test-EtwHelper.ps1 -Seconds 15
#>

[CmdletBinding()]
param(
  [int]$Seconds = 15,
  [int]$IntervalMs = 1000,
  [string]$Exe = (Join-Path $PSScriptRoot '..\GlassSharkEtw\bin\Release\net9.0-windows\win-x64\publish\glassshark-etw.exe'),
  [string]$OutFile = (Join-Path (Join-Path $PSScriptRoot 'out') 'helper-run.ndjson'),
  [string]$LogFile = (Join-Path (Join-Path $PSScriptRoot 'out') 'last-helper-test.txt'),
  [switch]$KeepRaw
)

$ErrorActionPreference = 'Stop'

if (-not (Test-Path $Exe)) {
  Write-Host "Helper not built. Run this first:" -ForegroundColor Red
  Write-Host '  cd helper\GlassSharkEtw; dotnet publish -c Release -r win-x64' -ForegroundColor Yellow
  exit 1
}
$Exe = (Resolve-Path $Exe).Path

New-Item -ItemType Directory -Force -Path (Split-Path $OutFile -Parent) | Out-Null
if (Test-Path $OutFile) { Remove-Item $OutFile -Force }

# Record the console output. Without this, a run in a window I cannot see is
# lost the moment it scrolls. Addresses in it are already masked; process names
# and pids are not, which is why out/ is gitignored.
$transcribing = $false
if ($LogFile) {
  try { Start-Transcript -Path $LogFile -Force | Out-Null; $transcribing = $true }
  catch { Write-Host "Could not start the log file: $($_.Exception.Message)" -ForegroundColor Yellow }
}

function Complete-Log {
  if ($script:transcribing) {
    Write-Host ''
    Write-Host "Run recorded at: $LogFile" -ForegroundColor Cyan
    try { Stop-Transcript | Out-Null } catch {}
    $script:transcribing = $false
  }
}

function Hide-Addr([string]$a) {
  if ([string]::IsNullOrWhiteSpace($a)) { return '(none)' }
  if ($a -eq '0.0.0.0' -or $a -eq '::') { return 'this-host' }
  if ($a -match ':') {
    # ff00::/8 is a group, not an endpoint. Calling it "masked" alongside real
    # peers is how the mDNS case stayed hidden for a round.
    if ($a -match '^f[fF]') { return 'ipv6:multicast' }
    return 'ipv6:masked'
  }
  $p = $a.Split('.')
  # Sent multicast and broadcast have a group as the REMOTE address. Reporting
  # 224.0.0.251 as 'public/x.x.x.x' is actively misleading.
  if ($p.Count -eq 4 -and $p[0] -match '^\d+$') {
    $o = [int]$p[0]
    if ($o -ge 224 -and $o -le 239) { return "multicast/$($p[0]).x.x.x" }
    if ($a -eq '255.255.255.255')   { return 'broadcast' }
  }
  if ($p.Count -ne 4) { return 'masked' }
  if ($p[0] -eq '10' -or $p[0] -eq '127' -or
      ($p[0] -eq '192' -and $p[1] -eq '168') -or
      ($p[0] -eq '172' -and [int]$p[1] -ge 16 -and [int]$p[1] -le 31)) {
    "private/$($p[0]).$($p[1]).x.x"
  } else { 'public/x.x.x.x' }
}

Write-Host ''
Write-Host "Running helper for $Seconds s. GENERATE SOME TRAFFIC." -ForegroundColor Cyan
Write-Host "  exe      : $Exe"
Write-Host "  interval : $IntervalMs ms"
Write-Host ''

# NIC counters, sampled as close to the window as possible. The helper can
# only report what ETW attributed; only the adapter knows what actually
# crossed the wire. Reconciliation needs both ends of the same window.
$nicBefore = @(Get-NetAdapterStatistics -ErrorAction SilentlyContinue)

# Redirect stdout to the log and let it run. The helper stops when its stdin
# closes or on Ctrl+C; here we just kill it after the window, which also
# exercises the orphaned-session cleanup on the next run.
$p = Start-Process -FilePath $Exe `
                   -ArgumentList @('--interval-ms', $IntervalMs) `
                   -RedirectStandardOutput $OutFile `
                   -RedirectStandardError (Join-Path (Split-Path $OutFile -Parent) 'helper-run.stderr.txt') `
                   -NoNewWindow -PassThru

for ($i = $Seconds; $i -gt 0; $i--) {
  if ($p.HasExited) { break }
  Write-Host -NoNewline "`r  $i s remaining   "
  Start-Sleep -Seconds 1
}
Write-Host "`r  window complete        "

if (-not $p.HasExited) { $p.Kill(); $p.WaitForExit(5000) }

$nicAfter = @(Get-NetAdapterStatistics -ErrorAction SilentlyContinue)

Write-Host ''
if (-not (Test-Path $OutFile) -or (Get-Item $OutFile).Length -eq 0) {
  Write-Host 'No output at all. stderr:' -ForegroundColor Red
  Get-Content (Join-Path (Split-Path $OutFile -Parent) 'helper-run.stderr.txt') -ErrorAction SilentlyContinue
  Complete-Log
  exit 1
}

$lines = Get-Content $OutFile
$bad = 0; $net = @(); $stat = @(); $fatal = @()
foreach ($l in $lines) {
  if (-not $l.Trim()) { continue }
  try { $o = $l | ConvertFrom-Json } catch { $bad++; continue }
  switch ($o.t) {
    'net'   { $net   += $o }
    'stat'  { $stat  += $o }
    'fatal' { $fatal += $o }
    default { $bad++ }
  }
}

Write-Host '=== output contract ===' -ForegroundColor Green
Write-Host ("  lines                 : {0}" -f $lines.Count)
Write-Host ("  unparseable lines     : {0}" -f $bad) -ForegroundColor $(if ($bad) { 'Red' } else { 'Gray' })
Write-Host ("  net buckets           : {0}" -f $net.Count)
Write-Host ("  stat buckets          : {0}" -f $stat.Count)
Write-Host ("  fatals                : {0}" -f $fatal.Count)

if ($fatal.Count) {
  Write-Host ''
  foreach ($f in $fatal) { Write-Host ("  FATAL {0}: {1}" -f $f.code, $f.msg) -ForegroundColor Red }
  if ($fatal[0].code -eq 'not_elevated') {
    Write-Host ''
    Write-Host '  Run this from an elevated PowerShell to capture anything.' -ForegroundColor Yellow
  }
  Complete-Log
  exit 2
}

if ($stat.Count) {
  $lost = ($stat | Measure-Object -Property lost -Maximum).Maximum
  $evs  = ($stat | Measure-Object -Property evts -Sum).Sum
  $rss  = ($stat | Measure-Object -Property rssMb -Maximum).Maximum
  Write-Host ''
  Write-Host '=== volume and health ===' -ForegroundColor Green
  Write-Host ("  events total          : {0:N0}" -f $evs)
  Write-Host ("  events per second     : {0:N0}" -f ($evs / [Math]::Max(1, $stat.Count * ($IntervalMs / 1000))))
  Write-Host ("  EVENTS LOST           : {0}" -f $lost) -ForegroundColor $(if ($lost) { 'Red' } else { 'Gray' })
  Write-Host ("  peak RSS              : {0} MB" -f $rss)
  # A flat series is startup allocation; a climbing one is a leak, and the
  # peak alone cannot tell them apart.
  Write-Host ("  RSS per interval      : {0}" -f (($stat | ForEach-Object { $_.rssMb }) -join ' '))
  if ($lost) {
    Write-Host '  Lost events mean the byte totals are LOW. Raise buffers.' -ForegroundColor Red
  }
}

$rows = $net | ForEach-Object { $_.rows } | Where-Object { $_ }
if ($rows) {
  Write-Host ''
  Write-Host '=== attribution ===' -ForegroundColor Green
  Write-Host ("  distinct flows        : {0}" -f ($rows | ForEach-Object { "$($_.pid)|$($_.ra)|$($_.rp)" } | Sort-Object -Unique).Count)
  Write-Host ("  total in / out        : {0:N0} / {1:N0} bytes" -f (($rows | Measure-Object in -Sum).Sum), (($rows | Measure-Object out -Sum).Sum))
  $rx = ($rows | Where-Object { $_.rx } | Measure-Object rx -Sum).Sum
  Write-Host ("  retransmitted         : {0:N0} bytes" -f $(if ($rx) { $rx } else { 0 }))
  Write-Host ''
  Write-Host '  top processes:'
  $rows | Group-Object pid | ForEach-Object {
    [pscustomobject]@{
      ThePid = $_.Name
      Bytes  = (($_.Group | Measure-Object in -Sum).Sum + ($_.Group | Measure-Object out -Sum).Sum)
    }
  } | Sort-Object Bytes -Descending | Select-Object -First 8 | ForEach-Object {
    $nm = try { (Get-Process -Id ([int]$_.ThePid) -ErrorAction Stop).ProcessName } catch { '(exited)' }
    Write-Host ("    pid {0,-7} {1,-26} {2,16:N0} bytes" -f $_.ThePid, $nm, $_.Bytes)
  }

  Write-Host ''
  Write-Host '  sample rows (addresses masked):'
  $rows | Sort-Object { $_.in + $_.out } -Descending | Select-Object -First 5 | ForEach-Object {
    $nm = try { (Get-Process -Id ([int]$_.pid) -ErrorAction Stop).ProcessName } catch { '(exited)' }
    Write-Host ("    {0,-18} {1,-18}:{2,-6} -> {3,-18}:{4,-6} in={5,12:N0} out={6,10:N0} ie={7,6} oe={8,6}" -f `
      $nm, (Hide-Addr $_.la), $_.lp, (Hide-Addr $_.ra), $_.rp, $_.in, $_.out, $_.ie, $_.oe)
  }
}

Write-Host ''
Write-Host '=== reconciliation against NIC counters ===' -ForegroundColor Green
if (-not $nicBefore -or -not $nicAfter) {
  Write-Host '  Get-NetAdapterStatistics unavailable; skipped.' -ForegroundColor Yellow
} else {
  $nicRx = 0L; $nicTx = 0L
  foreach ($a in $nicAfter) {
    $b = $nicBefore | Where-Object { $_.Name -eq $a.Name } | Select-Object -First 1
    if (-not $b) { continue }
    $dRx = [int64]$a.ReceivedBytes - [int64]$b.ReceivedBytes
    $dTx = [int64]$a.SentBytes - [int64]$b.SentBytes
    if ($dRx -gt 0 -or $dTx -gt 0) {
      Write-Host ("  adapter {0,-28} rx {1,14:N0}  tx {2,12:N0}" -f $a.Name, $dRx, $dTx)
      $nicRx += $dRx; $nicTx += $dTx
    }
  }

  $etwIn  = [int64]$(if ($rows) { (($rows | Measure-Object in  -Sum).Sum) } else { 0 })
  $etwOut = [int64]$(if ($rows) { (($rows | Measure-Object out -Sum).Sum) } else { 0 })
  $etwRtx = [int64]$(if ($rows) { $r = ($rows | Where-Object { $_.rx } | Measure-Object rx -Sum).Sum; if ($r) { $r } else { 0 } } else { 0 })

  Write-Host ''
  Write-Host ("  NIC total          rx {0,14:N0}  tx {1,12:N0}" -f $nicRx, $nicTx)
  Write-Host ("  ETW total          rx {0,14:N0}  tx {1,12:N0}" -f $etwIn, ($etwOut + $etwRtx))
  if ($nicRx -gt 0) { Write-Host ("  attributed  rx     {0:P1}" -f ($etwIn / $nicRx)) -ForegroundColor Cyan }
  if ($nicTx -gt 0) { Write-Host ("  attributed  tx     {0:P1}" -f (($etwOut + $etwRtx) / $nicTx)) -ForegroundColor Cyan }

  # Which direction dominated decides whether the tx figure means anything.
  # In a download-heavy window nearly every sent byte is a bare ACK, so a low
  # attributed tx says nothing about whether ETW can attribute real uploads.
  if ($nicTx -gt 0 -and $nicRx -gt 0) {
    $share = $nicTx / ($nicTx + $nicRx)
    Write-Host ''
    Write-Host ("  window was {0:P0} upload by bytes" -f $share)
    if ($share -lt 0.6) {
      Write-Host '  NOT upload-dominant: the attributed tx figure is mostly acknowledgement' -ForegroundColor Yellow
      Write-Host '  traffic and does NOT answer whether real uploads attribute.' -ForegroundColor Yellow
    } else {
      Write-Host '  Upload-dominant: attributed tx is a meaningful figure for this question.' -ForegroundColor Green
    }
  }
}

Write-Host ''
Write-Host '=== sanity checks ===' -ForegroundColor Green
$portsSane = -not ($rows | Where-Object { $_.rp -eq 0 -or $_.rp -gt 65535 })
Write-Host ("  remote ports in range : {0}" -f $(if ($portsSane) { 'yes' } else { 'NO - byteswap wrong' })) -ForegroundColor $(if ($portsSane) { 'Gray' } else { 'Red' })

# Share of BYTES, not of rows. A chatty low-volume flow emits as many rows
# per interval as a saturating download, so a row count here says nothing.
$allBytes  = ($rows | Measure-Object in -Sum).Sum + ($rows | Measure-Object out -Sum).Sum
$httpsRows = @($rows | Where-Object { $_.rp -eq 443 })
$httpsBytes = ($httpsRows | Measure-Object in -Sum).Sum + ($httpsRows | Measure-Object out -Sum).Sum
Write-Host ("  port 443              : {0} of {1} rows, {2:P1} of bytes" -f `
  $httpsRows.Count, $rows.Count, $(if ($allBytes) { $httpsBytes / $allBytes } else { 0 }))

$byProto = $rows | Group-Object p | Sort-Object Name | ForEach-Object {
  $n = switch ($_.Name) { '6' { 'tcp' } '17' { 'udp' } default { "proto$($_.Name)" } }
  "$n=$($_.Count)"
}
Write-Host ("  rows by protocol      : {0}" -f ($byProto -join '  '))

# Orientation, split by address family. The old single figure mixed the two
# and the IPv4-only private-range test counted every legitimate IPv6 row as a
# failure, so a real local/remote swap could hide inside the shortfall.
# Received multicast carries no local address — the provider names the group,
# not the receiver — so the helper reports the unspecified address there. Those
# rows are correct and must not be counted as orientation failures.
$unspec = @($rows | Where-Object { $_.la -eq '0.0.0.0' -or $_.la -eq '::' })
$v4 = @($rows | Where-Object { $_.la -notmatch ':' -and $_.la -ne '0.0.0.0' })
$v6 = @($rows | Where-Object { $_.la -match     ':' -and $_.la -ne '::' })

if ($unspec.Count) {
  $ports = ($unspec | Group-Object lp | Sort-Object Count -Descending |
            Select-Object -First 6 | ForEach-Object { "$($_.Name)x$($_.Count)" }) -join ' '
  Write-Host ("  local addr not given  : {0} rows  (received multicast; lports {1})" -f $unspec.Count, $ports)
  # 5353 mDNS, 1900 SSDP, 137/138 NetBIOS, 67/68 DHCP, 5355 LLMNR. A local port
  # outside that family here would mean the multicast test is over-matching.
  $odd = @($unspec | Where-Object { [int]$_.lp -notin @(5353, 1900, 5355, 137, 138, 67, 68, 3702) })
  if ($odd.Count) {
    Write-Host ("    {0} rows on unexpected lports: {1}" -f $odd.Count,
      (($odd | Group-Object lp | Select-Object -First 8 | ForEach-Object { $_.Name }) -join ' ')) -ForegroundColor Yellow
  }
}

$v4Priv = @($v4 | Where-Object { $_.la -match '^(10|127|192\.168|169\.254|172\.(1[6-9]|2\d|3[01]))\.' })
Write-Host ("  IPv4 local is LAN-side: {0} of {1}" -f $v4Priv.Count, $v4.Count) `
  -ForegroundColor $(if ($v4.Count -and $v4Priv.Count -eq $v4.Count) { 'Gray' } else { 'Red' })
$v4Odd = @($v4 | Where-Object { $_ -notin $v4Priv })
if ($v4Odd.Count) {
  Write-Host '    IPv4 rows whose local address is NOT LAN-side:' -ForegroundColor Red
  # A host behind NAT has no public address on its interface, so these rows
  # are reversed. Protocol and direction discriminate the likely cause: TCP
  # names the fields relative to the CONNECTION (daddr is remote both ways),
  # but a UDP datagram has no connection, so a received one may name them
  # relative to the DATAGRAM, putting the local host in daddr and the sender
  # in saddr. If these rows are udp and inbound, that is the explanation.
  Write-Host ("      {0,-5} {1,-22} {2,-7} {3,-7} {4,12} {5,9}  {6}" -f `
    'proto', 'process', 'lport', 'rport', 'in', 'out', 'direction') -ForegroundColor DarkGray
  $v4Odd | Sort-Object { $_.in + $_.out } -Descending | Select-Object -First 10 | ForEach-Object {
    $pn = switch ([string]$_.p) { '6' { 'tcp' } '17' { 'udp' } default { "p$($_.p)" } }
    $nm = try { (Get-Process -Id ([int]$_.pid) -ErrorAction Stop).ProcessName } catch { '(exited)' }
    Write-Host ("      {0,-5} {1,-22} {2,-7} {3,-7} {4,12:N0} {5,9:N0}  {6}" -f `
      $pn, $nm, $_.lp, $_.rp, $_.in, $_.out,
      $(if ($_.in -gt $_.out) { 'inbound' } else { 'outbound' })) -ForegroundColor Red
  }
  $oddUdpIn = @($v4Odd | Where-Object { [string]$_.p -eq '17' -and $_.in -gt $_.out }).Count
  Write-Host ("      -> {0} of {1} are UDP inbound" -f $oddUdpIn, $v4Odd.Count) -ForegroundColor Yellow
}

Write-Host ("  IPv6 rows             : {0}" -f $v6.Count)
if ($v6.Count) {
  # Prefix only. A local side showing a provider prefix (2600:, 2a00:) rather
  # than this machine's own fd00::/8 or fe80::/10 means the sides are swapped.
  Write-Host '    IPv6 local prefixes (expect fd.. or fe80, not a provider):'
  $v6 | Group-Object { ($_.la -split ':')[0] } | Sort-Object Count -Descending |
    Select-Object -First 6 | ForEach-Object {
      Write-Host ("      {0,-8} {1} rows" -f "$($_.Name):", $_.Count)
    }
}

if (-not $KeepRaw) {
  Remove-Item $OutFile -Force -ErrorAction SilentlyContinue
  Write-Host ''
  Write-Host 'Raw NDJSON deleted. Pass -KeepRaw to retain it.' -ForegroundColor DarkGray
} else {
  Write-Host ''
  Write-Host "Raw NDJSON retained: $OutFile  (names real endpoints; do not commit)" -ForegroundColor Yellow
}
Write-Host ''
Complete-Log
