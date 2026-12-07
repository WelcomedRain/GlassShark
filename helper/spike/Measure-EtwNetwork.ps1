<#
.SYNOPSIS
  GlassShark Phase 0 spike. Measures Microsoft-Windows-Kernel-Network to answer
  the open questions in GLASSSHARK-ETW-HELPER-SPEC.md before the helper is built.

.DESCRIPTION
  Runs a short real-time ETW capture, then aggregates it locally and prints a
  compact summary. Answers:

    V1  Event volume per second under load, and whether events were dropped.
    V3  The authoritative payload field names, order and decoded values, taken
        from Windows' own parser rather than from the manifest by eye.
    V4  Whether summed per-process ETW bytes reconcile against the NIC counters,
        and how much of the gap is retransmits.

  Also resolves two hazards found on 2026-12-06: retransmitted bytes arrive as
  separate events (14 / 30) rather than inside the data-sent events, and the
  TCPCOPY events (18 / 34) may double-count bytes already reported as received.

.PRIVACY
  The .etl capture contains real remote endpoints for this machine. This script
  prints only aggregates and masks every address. The .etl is written to the
  path given by -OutDir (default: a temp folder) and is deleted on completion
  unless -KeepEtl is passed. helper/spike/out/ and *.etl are gitignored.

.NOTES
  MUST be run from an elevated PowerShell. Creating an ETW session requires
  Administrator (or Performance Log Users) membership.

  While it runs, generate real load: start a large download, a video stream, a
  cloud sync, or a game update. An idle machine answers V1 with a number that
  means nothing.

.EXAMPLE
  .\Measure-EtwNetwork.ps1 -Seconds 30
#>

[CmdletBinding()]
param(
  [int]$Seconds = 30,
  [string]$OutDir = (Join-Path $env:TEMP 'glassshark-spike'),
  # Console output is also written here so the run can be read back without
  # copying it out of the terminal. Gitignored: it names real processes.
  [string]$LogFile = (Join-Path (Join-Path $PSScriptRoot 'out') 'last-run.txt'),
  [switch]$KeepEtl
)

$ErrorActionPreference = 'Stop'
$SessionName = 'GlassSharkSpike'
$ProviderName = 'Microsoft-Windows-Kernel-Network'
# Verified 2026-12-06 via: logman query providers "Microsoft-Windows-Kernel-Network"
$Keywords = '0x30'   # KERNEL_NETWORK_KEYWORD_IPV4 (0x10) | IPV6 (0x20)
$Level = '0x4'       # win:Informational

# Event ids, verified against the provider manifest 2026-12-06.
$EV = @{
  10 = 'TCPv4 sent';     11 = 'TCPv4 received'
  26 = 'TCPv6 sent';     27 = 'TCPv6 received'
  42 = 'UDPv4 sent';     43 = 'UDPv4 received'
  58 = 'UDPv6 sent';     59 = 'UDPv6 received'
  14 = 'TCPv4 RETRANSMIT'; 30 = 'TCPv6 RETRANSMIT'
  18 = 'TCPv4 TCPCOPY';    34 = 'TCPv6 TCPCOPY'
}
$SentIds     = @(10, 26, 42, 58)
$ReceivedIds = @(11, 27, 43, 59)
$RetransIds  = @(14, 30)
$CopyIds     = @(18, 34)

function Test-Elevated {
  $id = [Security.Principal.WindowsIdentity]::GetCurrent()
  (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Hide-Address([string]$a) {
  if ([string]::IsNullOrWhiteSpace($a)) { return '' }
  if ($a -match ':') { return 'ipv6:masked' }
  # The kernel-network provider reports addresses as a UInt32, not as a dotted
  # string. Verified 2026-12-07 against a real capture. Decode first so the mask
  # can still say private-vs-public, which is the only part worth knowing here.
  if ($a -match '^\d+$') {
    $u = [uint32]$a
    $b = [BitConverter]::GetBytes($u)   # network byte order as stored
    $a = "{0}.{1}.{2}.{3}" -f $b[0], $b[1], $b[2], $b[3]
  }
  $p = $a.Split('.')
  if ($p.Count -ne 4) { return 'masked' }
  $priv = ($p[0] -eq '10') -or ($p[0] -eq '127') -or
          ($p[0] -eq '192' -and $p[1] -eq '168') -or
          ($p[0] -eq '172' -and [int]$p[1] -ge 16 -and [int]$p[1] -le 31)
  if ($priv) { "private/$($p[0]).$($p[1]).x.x" } else { 'public/x.x.x.x' }
}

if (-not (Test-Elevated)) {
  Write-Host ''
  Write-Host 'This script must run from an ELEVATED PowerShell.' -ForegroundColor Red
  Write-Host 'Creating an ETW session requires Administrator. Nothing was started.'
  Write-Host ''
  Write-Host 'This is the same condition GlassShark will hit on a standard user'
  Write-Host 'account, where the helper must fall back to the estimate path.'
  exit 2
}

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

# Record the console output to a file as well. Without this the run exists only
# in the terminal it was typed into.
$transcribing = $false
if ($LogFile) {
  New-Item -ItemType Directory -Force -Path (Split-Path $LogFile -Parent) | Out-Null
  try { Start-Transcript -Path $LogFile -Force | Out-Null; $transcribing = $true }
  catch { Write-Host "Could not start the log file: $($_.Exception.Message)" -ForegroundColor Yellow }
}

$etl = Join-Path $OutDir 'kernelnet.etl'
if (Test-Path $etl) { Remove-Item $etl -Force }

# ETW sessions outlive the process that created them, so a previous crash leaves
# one running and the next create fails. Stop unconditionally, ignore failure.
try { logman stop $SessionName -ets 2>&1 | Out-Null } catch {}
try { logman delete $SessionName 2>&1 | Out-Null } catch {}

Write-Host ''
Write-Host "GlassShark ETW spike" -ForegroundColor Cyan
Write-Host "  provider : $ProviderName"
Write-Host "  keywords : $Keywords  level: $Level"
Write-Host "  duration : $Seconds s"
Write-Host "  etl      : $etl"
Write-Host ''

# Generous buffers: 1 MB x up to 256, so a saturated link does not drop events
# and the V1 number reflects real volume rather than our own buffer limit.
$create = logman create trace $SessionName -p $ProviderName $Keywords $Level `
            -o $etl -ets -bs 1024 -nb 64 256 -mode Circular -max 512 2>&1
if ($LASTEXITCODE -ne 0) {
  Write-Host ($create -join "`n") -ForegroundColor Red
  Write-Host 'Session could not be started.' -ForegroundColor Red
  exit 3
}

$nicBefore = Get-NetAdapterStatistics | Select-Object Name, ReceivedBytes, SentBytes
$swStart = Get-Date

Write-Host 'Capturing. GENERATE LOAD NOW (large download, stream, sync, game update).' -ForegroundColor Yellow
for ($i = $Seconds; $i -gt 0; $i--) {
  Write-Host -NoNewline "`r  $i s remaining   "
  Start-Sleep -Seconds 1
}
Write-Host "`r  capture complete          "

$elapsed = ((Get-Date) - $swStart).TotalSeconds
$nicAfter = Get-NetAdapterStatistics | Select-Object Name, ReceivedBytes, SentBytes

# EventsLost is reported by the session itself and is the only trustworthy
# answer to "were the numbers complete".
$queryRaw = logman query $SessionName -ets 2>&1
logman stop $SessionName -ets 2>&1 | Out-Null

$lostLine = ($queryRaw | Select-String -Pattern 'Events Lost|Buffers Lost' | ForEach-Object { $_.Line.Trim() }) -join ' | '

Write-Host ''
Write-Host 'Parsing capture with the Windows event parser...' -ForegroundColor Cyan

$events = @()
try {
  # -Oldest is mandatory for .etl and .evt: they can only be read forward in
  # chronological order, and Get-WinEvent throws without it. The trace also
  # begins with header events that carry no provider and no payload, so filter
  # to the provider rather than trusting every record in the file.
  $events = Get-WinEvent -Path $etl -Oldest -ErrorAction Stop |
            Where-Object { $_.ProviderName -eq $ProviderName }
} catch {
  Write-Host "Could not read the .etl: $($_.Exception.Message)" -ForegroundColor Red
  Write-Host 'Fallback: tracerpt "' -NoNewline; Write-Host "$etl`" -of CSV -o $OutDir\dump.csv"
  Write-Host ''
  Write-Host "The capture was NOT deleted so it can be re-parsed: $etl" -ForegroundColor Yellow
  Write-Host 'It contains real endpoints. Delete it once done; never commit it.' -ForegroundColor Yellow
  exit 4
}

$total = $events.Count

# ---------------------------------------------------------------------------
# V3: field names, order and decoded values, straight from Windows' parser.
# One sample per interesting event id. Addresses masked.
# ---------------------------------------------------------------------------
Write-Host ''
Write-Host '=== V3  payload layout (authoritative, from the Windows parser) ===' -ForegroundColor Green
foreach ($id in @(10, 11, 42, 43, 14, 18)) {
  $sample = $events | Where-Object { $_.Id -eq $id } | Select-Object -First 1
  if (-not $sample) { Write-Host ("  id {0,-3} {1,-18} no events captured" -f $id, $EV[$id]); continue }
  Write-Host ''
  Write-Host ("  id {0}  {1}" -f $id, $EV[$id]) -ForegroundColor White
  $xml = [xml]$sample.ToXml()
  $idx = 0
  foreach ($d in $xml.Event.EventData.Data) {
    $name = $d.Name; $val = [string]$d.'#text'
    if ($name -match 'addr|Addr') { $val = Hide-Address $val }
    Write-Host ("    [{0}] {1,-12} = {2}" -f $idx, $name, $val)
    $idx++
  }
}

# ---------------------------------------------------------------------------
# V1: volume, and the two hazards.
# ---------------------------------------------------------------------------
function Get-Bytes($ids) {
  $sum = 0L
  foreach ($e in ($events | Where-Object { $ids -contains $_.Id })) {
    # 'size' is field index 1 in every data-bearing event in this provider.
    $v = $e.Properties[1].Value
    if ($null -ne $v) { $sum += [int64]$v }
  }
  $sum
}

Write-Host ''
Write-Host '=== V1  volume ===' -ForegroundColor Green
Write-Host ("  duration            : {0:N1} s" -f $elapsed)
Write-Host ("  events captured     : {0:N0}" -f $total)
Write-Host ("  events per second   : {0:N0}" -f ($total / [Math]::Max(1, $elapsed)))
Write-Host ("  session loss        : {0}" -f ($(if ($lostLine) { $lostLine } else { 'not reported' })))
Write-Host ("  etl size            : {0:N1} MB" -f ((Get-Item $etl).Length / 1MB))
Write-Host ''
Write-Host '  by event id:'
$events | Group-Object Id | Sort-Object { [int]$_.Name } | ForEach-Object {
  $nm = $EV[[int]$_.Name]; if (-not $nm) { $nm = '(other)' }
  Write-Host ("    {0,-4} {1,-20} {2,10:N0}" -f $_.Name, $nm, $_.Count)
}

$bSent = Get-Bytes $SentIds
$bRecv = Get-Bytes $ReceivedIds
$bRetr = Get-Bytes $RetransIds
$bCopy = Get-Bytes $CopyIds

Write-Host ''
Write-Host '=== The two hazards ===' -ForegroundColor Green
Write-Host ("  data sent          : {0,14:N0} bytes" -f $bSent)
Write-Host ("  data received      : {0,14:N0} bytes" -f $bRecv)
Write-Host ("  RETRANSMIT (14/30) : {0,14:N0} bytes   <- separate from 'sent'; add deliberately or sums run low" -f $bRetr)
Write-Host ("  TCPCOPY   (18/34)  : {0,14:N0} bytes   <- compare with 'received' below; if close, summing both double-counts" -f $bCopy)
if ($bRecv -gt 0) {
  Write-Host ("  TCPCOPY / received : {0:P1}" -f ($bCopy / $bRecv))
}

# ---------------------------------------------------------------------------
# V4: reconciliation against the NIC counters.
# ---------------------------------------------------------------------------
Write-Host ''
Write-Host '=== V4  reconciliation against NIC counters ===' -ForegroundColor Green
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
Write-Host ''
Write-Host ("  NIC total          rx {0,14:N0}  tx {1,12:N0}" -f $nicRx, $nicTx)
Write-Host ("  ETW total          rx {0,14:N0}  tx {1,12:N0}" -f $bRecv, ($bSent + $bRetr))
if ($nicRx -gt 0) { Write-Host ("  attributed  rx     {0:P1}" -f ($bRecv / $nicRx)) }
if ($nicTx -gt 0) { Write-Host ("  attributed  tx     {0:P1}" -f (($bSent + $bRetr) / $nicTx)) }
Write-Host ''
Write-Host '  Note: ETW reports TCP/IP payload bytes; NIC counters include headers,'
Write-Host '  so ETW under-reporting by a few percent is expected and correct. A large'
Write-Host '  gap means unattributed traffic, which is itself worth displaying.'

# ---------------------------------------------------------------------------
# Per-process attribution sanity check: do the top talkers look plausible?
# ---------------------------------------------------------------------------
Write-Host ''
Write-Host '=== Top processes by ETW bytes (sanity check) ===' -ForegroundColor Green
$byPid = @{}
foreach ($e in ($events | Where-Object { ($SentIds + $ReceivedIds + $RetransIds) -contains $_.Id })) {
  $thePid = [int]$e.Properties[0].Value      # payload PID, NOT EventHeader.ProcessId
  $sz = [int64]$e.Properties[1].Value
  if (-not $byPid.ContainsKey($thePid)) { $byPid[$thePid] = 0L }
  $byPid[$thePid] += $sz
}
$byPid.GetEnumerator() | Sort-Object Value -Descending | Select-Object -First 10 | ForEach-Object {
  $nm = try { (Get-Process -Id $_.Key -ErrorAction Stop).ProcessName } catch { '(exited)' }
  Write-Host ("  pid {0,-7} {1,-28} {2,14:N0} bytes" -f $_.Key, $nm, $_.Value)
}
Write-Host ''
Write-Host '  If these names match what was actually downloading, the payload PID is'
Write-Host '  correct and EventHeader.ProcessId is not needed. If they look random,'
Write-Host '  the field index is wrong and the layout above must be re-read.'

if (-not $KeepEtl) {
  Remove-Item $etl -Force -ErrorAction SilentlyContinue
  Write-Host ''
  Write-Host "Capture deleted. Pass -KeepEtl to retain it at $etl" -ForegroundColor DarkGray
} else {
  Write-Host ''
  Write-Host "Capture retained: $etl  (contains real endpoints; do not commit)" -ForegroundColor Yellow
}
Write-Host ''
if ($transcribing) {
  Write-Host "Run recorded at: $LogFile" -ForegroundColor Cyan
  try { Stop-Transcript | Out-Null } catch {}
}
