'use strict';

const crypto = require('crypto');
const { spawn } = require('child_process');
const fs = require('fs');
const https = require('https');
const path = require('path');

const ALLOWED_GITHUB_HOSTS = new Set([
  'api.github.com',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'codeload.github.com',
]);

const REPO_RE = /^[A-Za-z0-9_.-]{1,39}\/[A-Za-z0-9_.-]{1,100}$/;
const BRANCH_RE = /^[A-Za-z0-9._/-]{1,64}$/;
const SAFE_ASSET_RE = /^[A-Za-z0-9._ -]{1,128}\.(exe|zip)$/i;

// Written to %TEMP%\GlassShark-Updates\apply-update.ps1 and invoked via -File
// (avoids Windows 8,191-char command-line limits and AMSI blocks on large -EncodedCommand blobs).
const APPLY_ZIP_UPDATE_PS = `$ErrorActionPreference = 'Continue'
$zipPath = $env:GLASSSHARK_UPDATE_ZIP
$appDir = $env:GLASSSHARK_APP_DIR
$appExe = $env:GLASSSHARK_APP_EXE
$parentPid = 0
[void][int]::TryParse($env:GLASSSHARK_PARENT_PID, [ref]$parentPid)

$logDir = Join-Path ([System.IO.Path]::GetTempPath()) 'GlassShark-Updates'
New-Item -ItemType Directory -Path $logDir -Force -ErrorAction SilentlyContinue | Out-Null
$logFile = Join-Path $logDir 'last-update.log'

# Reset log for this update run
try { Set-Content -LiteralPath $logFile -Value '' -Encoding utf8 -ErrorAction SilentlyContinue } catch {}

function Write-UpdateLog([string]$msg) {
  try {
    $ts = (Get-Date).ToString('yyyy-MM-dd HH:mm:ss')
    Add-Content -LiteralPath $logFile -Value "[$ts] $msg" -Encoding utf8 -ErrorAction SilentlyContinue
  } catch {}
}

Write-UpdateLog "Updater started. appDir=$appDir parentPid=$parentPid"

if (-not $zipPath -or -not (Test-Path -LiteralPath $zipPath)) {
  Write-UpdateLog "ERROR: Missing update archive: $zipPath"
  exit 1
}
if (-not $appDir -or -not (Test-Path -LiteralPath $appDir)) {
  Write-UpdateLog "ERROR: Missing app directory: $appDir"
  exit 1
}
if (-not (Test-Path -LiteralPath (Join-Path $appDir 'GlassShark.exe'))) {
  Write-UpdateLog "ERROR: GlassShark.exe not found in $appDir"
  exit 1
}

$appDirNorm = ([System.IO.Path]::GetFullPath($appDir)).TrimEnd('\\')

function Get-RemainingAppProcesses {
  $list = @()
  try {
    $all = Get-Process -Name 'GlassShark' -ErrorAction SilentlyContinue
    foreach ($p in $all) {
      $pPath = $null
      try { $pPath = $p.Path } catch {}
      if ($p.Id -eq $parentPid -or (-not $pPath) -or $pPath.StartsWith($appDirNorm, [System.StringComparison]::OrdinalIgnoreCase)) {
        $list += $p
      }
    }
  } catch {}
  return $list
}

# Wait up to 15 seconds for main process and all Electron child processes (GPU/renderer/network) to exit
for ($i = 0; $i -lt 30; $i++) {
  $remaining = @(Get-RemainingAppProcesses)
  $parentAlive = ($parentPid -gt 0) -and (Get-Process -Id $parentPid -ErrorAction SilentlyContinue)
  if ($remaining.Count -eq 0 -and -not $parentAlive) {
    Write-UpdateLog "All GlassShark processes exited cleanly after $($i * 500)ms."
    break
  }
  if ($i -ge 6 -and $remaining.Count -gt 0) {
    Write-UpdateLog "Force-stopping $($remaining.Count) lingering GlassShark process(es)..."
    foreach ($p in $remaining) {
      try { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue } catch {}
    }
  }
  Start-Sleep -Milliseconds 500
}

# Brief grace pause so Windows kernel releases file handles on app.asar and native DLLs
Start-Sleep -Milliseconds 800

$stageDir = Join-Path ([System.IO.Path]::GetTempPath()) ('GlassShark-Stage-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
$copySucceeded = $false

try {
  try { Unblock-File -LiteralPath $zipPath -ErrorAction SilentlyContinue } catch {}
  New-Item -ItemType Directory -Path $stageDir -Force -ErrorAction Stop | Out-Null
  Write-UpdateLog "Extracting archive to $stageDir"

  $extracted = $false
  try {
    Add-Type -AssemblyName System.IO.Compression.FileSystem -ErrorAction Stop
    [System.IO.Compression.ZipFile]::ExtractToDirectory($zipPath, $stageDir)
    $extracted = $true
    Write-UpdateLog "Extracted archive via .NET ZipFile."
  } catch {
    Write-UpdateLog "ZipFile extract failed, falling back to Expand-Archive: $($_.Exception.Message)"
  }

  if (-not $extracted) {
    Expand-Archive -LiteralPath $zipPath -DestinationPath $stageDir -Force -ErrorAction Stop
    Write-UpdateLog "Extracted archive via Expand-Archive."
  }

  $sourceRoot = $stageDir
  $foundExe = Get-ChildItem -Path $stageDir -Filter 'GlassShark.exe' -Recurse -File -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($foundExe) {
    $sourceRoot = $foundExe.DirectoryName
  }
  Write-UpdateLog "Staging root: $sourceRoot"

  # Use robocopy with retries for any transiently locked DLLs (exit codes 0..7 = success)
  $robocopyExe = Join-Path ($env:SystemRoot) 'System32\\robocopy.exe'
  if (Test-Path -LiteralPath $robocopyExe) {
    & $robocopyExe $sourceRoot $appDirNorm /E /IS /IT /R:20 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
    $rc = $LASTEXITCODE
    Write-UpdateLog "Robocopy exit code: $rc"
    if ($rc -lt 8) {
      $copySucceeded = $true
    }
  }

  # Fallback Copy-Item retry loop if robocopy was unavailable or reported an error
  if (-not $copySucceeded) {
    for ($attempt = 1; $attempt -le 6; $attempt++) {
      try {
        Copy-Item -Path (Join-Path $sourceRoot '*') -Destination $appDirNorm -Recurse -Force -ErrorAction Stop
        $copySucceeded = $true
        Write-UpdateLog "Copy-Item fallback succeeded on attempt $attempt"
        break
      } catch {
        Write-UpdateLog "Copy-Item attempt $attempt failed: $($_.Exception.Message)"
        Start-Sleep -Seconds 1
      }
    }
  }

  if ($copySucceeded) {
    $asarPath = Join-Path $appDirNorm 'resources\\app.asar'
    if (Test-Path -LiteralPath $asarPath) {
      $asarInfo = Get-Item -LiteralPath $asarPath -ErrorAction SilentlyContinue
      Write-UpdateLog "Verified updated app.asar ($($asarInfo.Length) bytes, modified $($asarInfo.LastWriteTime.ToString('s')))"
    }
    try { Unblock-File -LiteralPath (Join-Path $appDirNorm 'GlassShark.exe') -ErrorAction SilentlyContinue } catch {}
  }
} catch {
  Write-UpdateLog "ERROR during update: $($_.Exception.Message)"
} finally {
  try { Remove-Item -LiteralPath $stageDir -Recurse -Force -ErrorAction SilentlyContinue } catch {}
  try { Remove-Item -LiteralPath $zipPath -Force -ErrorAction SilentlyContinue } catch {}
}

# Always relaunch GlassShark into the interactive desktop session
$targetExe = if ($appExe -and (Test-Path -LiteralPath $appExe)) { $appExe } else { Join-Path $appDirNorm 'GlassShark.exe' }
if (Test-Path -LiteralPath $targetExe) {
  Write-UpdateLog "Relaunching $targetExe (copySucceeded=$copySucceeded)"
  Start-Sleep -Milliseconds 500
  try {
    Start-Process -FilePath $targetExe -WorkingDirectory $appDirNorm
  } catch {
    Write-UpdateLog "Start-Process failed: $($_.Exception.Message)"
  }

  # Verify GlassShark actually launched; if not, fall back to Explorer shell launch
  Start-Sleep -Milliseconds 1800
  $restarted = @(Get-RemainingAppProcesses)
  if ($restarted.Count -eq 0) {
    Write-UpdateLog "Process not detected after Start-Process; launching via explorer.exe..."
    try {
      Start-Process -FilePath 'explorer.exe' -ArgumentList ('"' + $targetExe + '"')
    } catch {
      Write-UpdateLog "explorer.exe launch failed: $($_.Exception.Message)"
    }
  } else {
    Write-UpdateLog "Relaunch confirmed ($($restarted.Count) running GlassShark process(es))."
  }
} else {
  Write-UpdateLog "ERROR: Target executable not found for relaunch: $targetExe"
}
`;

function normalizeRepo(rawRepo) {
  const cleaned = String(rawRepo || '')
    .trim()
    .replace(/^https?:\/\/github\.com\//i, '')
    .replace(/\.git$/i, '')
    .replace(/^\/+|\/+$/g, '');
  if (!cleaned) return '';
  if (!REPO_RE.test(cleaned) || cleaned.includes('..')) {
    throw new Error('Repository must be in "owner/repo" format (for example, username/glassshark).');
  }
  return cleaned;
}

function normalizeBranch(rawBranch) {
  const cleaned = String(rawBranch || 'main').trim() || 'main';
  if (!BRANCH_RE.test(cleaned) || cleaned.includes('..')) {
    throw new Error('Branch name contains invalid characters.');
  }
  return cleaned;
}

function parseSemver(version) {
  const clean = String(version || '0.0.0').trim().replace(/^v/i, '');
  const parts = clean.split('-')[0].split('.').map((n) => parseInt(n, 10) || 0);
  return [parts[0] || 0, parts[1] || 0, parts[2] || 0];
}

function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

function assertAllowedGitHubUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid update URL.');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Updates must use HTTPS.');
  }
  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_GITHUB_HOSTS.has(host)) {
    throw new Error(`Blocked untrusted update host: ${host}`);
  }
  return parsed;
}

function httpsRequestFollowGitHub(urlStr, options = {}, redirectDepth = 0) {
  return new Promise((resolve, reject) => {
    if (redirectDepth > 5) {
      reject(new Error('Too many redirects while contacting GitHub.'));
      return;
    }
    let parsed;
    try {
      parsed = assertAllowedGitHubUrl(urlStr);
    } catch (err) {
      reject(err);
      return;
    }

    const req = https.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || 443,
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
        headers: {
          'User-Agent': 'GlassShark-Desktop-Updater/1.0',
          Accept: options.accept || 'application/vnd.github+json',
          ...(options.headers || {}),
        },
        timeout: options.timeout || 15000,
      },
      (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          const nextUrl = new URL(res.headers.location, parsed).toString();
          httpsRequestFollowGitHub(nextUrl, options, redirectDepth + 1)
            .then(resolve)
            .catch(reject);
          return;
        }
        resolve(res);
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('GitHub request timed out.'));
    });
    req.on('error', reject);
    req.end();
  });
}

async function fetchGitHubJson(urlStr) {
  const res = await httpsRequestFollowGitHub(urlStr, {
    accept: 'application/vnd.github+json',
  });
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    res.on('data', (chunk) => {
      total += chunk.length;
      if (total > 2 * 1024 * 1024) {
        res.destroy(new Error('GitHub API response too large.'));
        return;
      }
      chunks.push(chunk);
    });
    res.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      if ((res.statusCode || 0) === 404) {
        resolve({ notFound: true, statusCode: 404, data: null });
        return;
      }
      if ((res.statusCode || 0) < 200 || (res.statusCode || 0) >= 300) {
        let msg = `GitHub API returned HTTP ${res.statusCode}`;
        try {
          const parsed = JSON.parse(body);
          if (parsed && parsed.message) msg = parsed.message;
        } catch {
          // ignore
        }
        reject(new Error(msg));
        return;
      }
      try {
        resolve({ notFound: false, statusCode: res.statusCode, data: JSON.parse(body) });
      } catch {
        reject(new Error('Invalid JSON response from GitHub.'));
      }
    });
    res.on('error', reject);
  });
}

async function fetchGitHubText(urlStr) {
  const res = await httpsRequestFollowGitHub(urlStr, {
    accept: 'application/octet-stream',
  });
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    res.on('data', (chunk) => {
      total += chunk.length;
      if (total > 256 * 1024) {
        res.destroy(new Error('Checksum file too large.'));
        return;
      }
      chunks.push(chunk);
    });
    res.on('end', () => {
      if ((res.statusCode || 0) < 200 || (res.statusCode || 0) >= 300) {
        resolve('');
        return;
      }
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    res.on('error', reject);
  });
}

function buildCleanChildEnv(extraEnv) {
  const clean = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(ELECTRON_|NODE_|NPM_|CHROME_)/i.test(k)) continue;
    clean[k] = v;
  }
  return { ...clean, ...extraEnv };
}

function createUpdater({ app, getCurrentVersion }) {
  const configPath = path.join(app.getPath('userData'), 'updater-config.json');
  let lastVerifiedAsset = null;

  function getInstallDiagnostics() {
    const installDir = path.dirname(process.execPath);
    const logPath = path.resolve(app.getPath('temp'), 'GlassShark-Updates', 'last-update.log');
    let lastUpdateLog = '';
    try {
      if (fs.existsSync(logPath)) {
        const lines = fs.readFileSync(logPath, 'utf8').trim().split(/\r?\n/);
        lastUpdateLog = lines.slice(-12).join('\n');
      }
    } catch {
      lastUpdateLog = '';
    }
    return { installDir, lastUpdateLog };
  }

  function getConfig() {
    const diag = getInstallDiagnostics();
    try {
      const raw = fs.readFileSync(configPath, 'utf8');
      const parsed = JSON.parse(raw);
      return {
        repo: typeof parsed.repo === 'string' ? parsed.repo : '',
        branch: typeof parsed.branch === 'string' && parsed.branch ? parsed.branch : 'main',
        autoCheckOnStartup:
          typeof parsed.autoCheckOnStartup === 'boolean' ? parsed.autoCheckOnStartup : true,
        lastCheckedAt: typeof parsed.lastCheckedAt === 'number' ? parsed.lastCheckedAt : null,
        ...diag,
      };
    } catch {
      return {
        repo: '',
        branch: 'main',
        autoCheckOnStartup: true,
        lastCheckedAt: null,
        ...diag,
      };
    }
  }

  function saveConfig(patch) {
    const prev = getConfig();
    const next = {
      repo: patch.repo !== undefined ? normalizeRepo(patch.repo) : prev.repo,
      branch: patch.branch !== undefined ? normalizeBranch(patch.branch) : prev.branch,
      autoCheckOnStartup:
        patch.autoCheckOnStartup !== undefined
          ? Boolean(patch.autoCheckOnStartup)
          : prev.autoCheckOnStartup,
      lastCheckedAt:
        patch.lastCheckedAt !== undefined ? patch.lastCheckedAt : prev.lastCheckedAt,
    };
    fs.writeFileSync(configPath, JSON.stringify(next, null, 2), 'utf8');
    return { ...next, ...getInstallDiagnostics() };
  }

  function selectWindowsAsset(assets, preferZip) {
    const list = Array.isArray(assets) ? assets : [];
    const safeAssets = list.filter(
      (a) =>
        a &&
        typeof a.name === 'string' &&
        typeof a.browser_download_url === 'string' &&
        SAFE_ASSET_RE.test(a.name)
    );

    const zipAsset =
      safeAssets.find((a) => /win.*\.zip$/i.test(a.name)) ||
      safeAssets.find((a) => /\.zip$/i.test(a.name));
    const setupExe =
      safeAssets.find((a) => /setup.*\.exe$/i.test(a.name)) ||
      safeAssets.find((a) => /\.exe$/i.test(a.name));

    if (preferZip) {
      return zipAsset || setupExe || null;
    }
    return setupExe || zipAsset || null;
  }

  function extractExpectedSha256(checksumText, assetName) {
    if (!checksumText || !assetName) return null;
    const escaped = assetName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const lineRe = new RegExp(`([a-fA-F0-9]{64})\\s+\\*?${escaped}\\b`, 'i');
    const match = lineRe.exec(checksumText);
    return match ? match[1].toLowerCase() : null;
  }

  async function checkForUpdates(overrideRepo) {
    const cfg = getConfig();
    const repo = overrideRepo !== undefined ? normalizeRepo(overrideRepo) : cfg.repo;
    const branch = cfg.branch || 'main';
    const currentVersion = getCurrentVersion();
    lastVerifiedAsset = null;

    if (!repo) {
      return {
        ok: false,
        configured: false,
        currentVersion,
        error: 'Enter your GitHub repository (owner/repo) to check for updates.',
      };
    }

    // Always prefer the in-place .zip archive when running packaged GlassShark.exe on Windows.
    // This updates ANY custom install folder directly in place without an interactive NSIS wizard
    // or SmartScreen blocking a freshly downloaded unsigned Setup.exe.
    const appDir = path.dirname(process.execPath);
    const preferInPlaceZip =
      process.platform === 'win32' && fs.existsSync(path.join(appDir, 'GlassShark.exe'));

    const releaseRes = await fetchGitHubJson(
      `https://api.github.com/repos/${repo}/releases/latest`
    );

    let latestCommit = null;
    try {
      const commitRes = await fetchGitHubJson(
        `https://api.github.com/repos/${repo}/commits/${encodeURIComponent(branch)}`
      );
      if (!commitRes.notFound && commitRes.data && commitRes.data.sha) {
        latestCommit = {
          sha: String(commitRes.data.sha).slice(0, 7),
          message: String(commitRes.data.commit?.message || '').split('\n')[0].slice(0, 120),
          date: commitRes.data.commit?.committer?.date || null,
          htmlUrl:
            typeof commitRes.data.html_url === 'string' &&
            commitRes.data.html_url.startsWith('https://github.com/')
              ? commitRes.data.html_url
              : null,
        };
      }
    } catch {
      // Branch lookup is optional when checking releases
    }

    saveConfig({ lastCheckedAt: Date.now() });

    if (releaseRes.notFound || !releaseRes.data) {
      return {
        ok: true,
        configured: true,
        repo,
        branch,
        currentVersion,
        updateAvailable: false,
        hasRelease: false,
        latestCommit,
        message: latestCommit
          ? `Connected to ${repo} (${branch} @ ${latestCommit.sha}). No GitHub Release has been published yet—push a v1.0.x tag or run the Windows Release GitHub Action to enable one-click updates.`
          : `Connected to ${repo}, but no GitHub Releases were found yet.`,
      };
    }

    const rel = releaseRes.data;
    const latestVersion = String(rel.tag_name || rel.name || '0.0.0').replace(/^v/i, '');
    const updateAvailable = compareSemver(latestVersion, currentVersion) > 0;
    const asset = selectWindowsAsset(rel.assets, preferInPlaceZip);

    let expectedSha256 = null;
    if (asset) {
      const sumAsset = (Array.isArray(rel.assets) ? rel.assets : []).find(
        (a) =>
          a &&
          typeof a.name === 'string' &&
          /sha256/i.test(a.name) &&
          typeof a.browser_download_url === 'string'
      );
      if (sumAsset) {
        try {
          const sumText = await fetchGitHubText(sumAsset.browser_download_url);
          expectedSha256 = extractExpectedSha256(sumText, asset.name);
        } catch {
          expectedSha256 = null;
        }
      }
      if (!expectedSha256 && typeof rel.body === 'string') {
        expectedSha256 = extractExpectedSha256(rel.body, asset.name);
      }

      lastVerifiedAsset = {
        repo,
        name: asset.name,
        size: Number(asset.size) || 0,
        downloadUrl: asset.browser_download_url,
        kind: asset.name.toLowerCase().endsWith('.zip') ? 'zip' : 'exe',
        expectedSha256,
      };
    }

    return {
      ok: true,
      configured: true,
      repo,
      branch,
      currentVersion,
      latestVersion,
      updateAvailable,
      hasRelease: true,
      publishedAt: rel.published_at || null,
      releaseNotes: typeof rel.body === 'string' ? rel.body.slice(0, 2500) : '',
      releaseUrl:
        typeof rel.html_url === 'string' && rel.html_url.startsWith('https://github.com/')
          ? rel.html_url
          : null,
      asset: lastVerifiedAsset
        ? {
            name: lastVerifiedAsset.name,
            size: lastVerifiedAsset.size,
            downloadUrl: lastVerifiedAsset.downloadUrl,
            kind: lastVerifiedAsset.kind,
            expectedSha256: lastVerifiedAsset.expectedSha256,
          }
        : null,
      latestCommit,
    };
  }

  async function downloadAndInstallUpdate({ downloadUrl, assetName }, onProgress) {
    if (process.platform !== 'win32') {
      return { ok: false, error: 'Automatic installation is supported on Windows 11.' };
    }

    if (
      !lastVerifiedAsset ||
      lastVerifiedAsset.downloadUrl !== downloadUrl ||
      lastVerifiedAsset.name !== assetName
    ) {
      throw new Error('Please run "Check for Updates" before installing an update package.');
    }

    const verifiedUrl = lastVerifiedAsset.downloadUrl;
    const expectedSha256 = lastVerifiedAsset.expectedSha256;
    const baseName = path.basename(String(lastVerifiedAsset.name || ''));
    if (!SAFE_ASSET_RE.test(baseName) || baseName.includes('..')) {
      throw new Error('Invalid update package filename.');
    }
    assertAllowedGitHubUrl(verifiedUrl);

    const updateDir = path.resolve(app.getPath('temp'), 'GlassShark-Updates');
    fs.mkdirSync(updateDir, { recursive: true });
    const destPath = path.resolve(updateDir, baseName);
    if (!destPath.startsWith(updateDir + path.sep)) {
      throw new Error('Blocked unsafe update destination path.');
    }

    if (typeof onProgress === 'function') {
      onProgress({ phase: 'downloading', percent: 0, receivedBytes: 0, totalBytes: 0 });
    }

    const res = await httpsRequestFollowGitHub(verifiedUrl, {
      accept: 'application/octet-stream',
      timeout: 60000,
    });

    if ((res.statusCode || 0) < 200 || (res.statusCode || 0) >= 300) {
      res.resume();
      throw new Error(`Failed to download update (HTTP ${res.statusCode}).`);
    }

    const totalBytes = Number(res.headers['content-length']) || 0;
    const hash = crypto.createHash('sha256');
    const outStream = fs.createWriteStream(destPath);
    let receivedBytes = 0;
    let lastReport = 0;

    try {
      await new Promise((resolve, reject) => {
        res.on('data', (chunk) => {
          receivedBytes += chunk.length;
          if (receivedBytes > 400 * 1024 * 1024) {
            res.destroy(new Error('Update package exceeded maximum size limit.'));
            return;
          }
          hash.update(chunk);
          const now = Date.now();
          if (typeof onProgress === 'function' && now - lastReport > 120) {
            lastReport = now;
            const percent =
              totalBytes > 0 ? Math.min(99, Math.round((receivedBytes / totalBytes) * 100)) : 50;
            onProgress({ phase: 'downloading', percent, receivedBytes, totalBytes });
          }
        });
        res.on('error', reject);
        outStream.on('error', reject);
        // Wait for 'close' (not just 'finish') so the Windows file handle is 100% released
        outStream.on('close', resolve);
        res.pipe(outStream);
      });
    } catch (err) {
      outStream.destroy();
      fs.rmSync(destPath, { force: true });
      throw err;
    }

    const actualSha256 = hash.digest('hex').toLowerCase();
    if (expectedSha256 && /^[a-f0-9]{64}$/i.test(expectedSha256)) {
      if (actualSha256 !== expectedSha256.toLowerCase()) {
        fs.rmSync(destPath, { force: true });
        throw new Error('Update checksum verification failed. The download was discarded.');
      }
    }

    if (typeof onProgress === 'function') {
      onProgress({
        phase: 'installing',
        percent: 100,
        receivedBytes,
        totalBytes: totalBytes || receivedBytes,
        sha256: actualSha256,
      });
    }

    if (baseName.toLowerCase().endsWith('.exe')) {
      const child = spawn(destPath, [], {
        detached: true,
        cwd: updateDir,
        stdio: 'ignore',
        shell: false,
        env: buildCleanChildEnv({}),
      });
      child.unref();
      return { ok: true, action: 'launched-installer', sha256: actualSha256 };
    }

    // In-place ZIP update for ANY install directory (custom folder or standard location)
    const appDir = path.dirname(process.execPath);
    if (!fs.existsSync(path.join(appDir, 'GlassShark.exe'))) {
      throw new Error('Cannot apply ZIP update in development mode. Run the packaged GlassShark.exe.');
    }

    // Verify we can write to appDir before exiting so failures surface cleanly
    const probePath = path.join(appDir, `.glassshark-write-test-${Date.now()}.tmp`);
    try {
      fs.writeFileSync(probePath, 'ok', 'utf8');
      fs.rmSync(probePath, { force: true });
    } catch {
      throw new Error(
        `GlassShark does not have write permission to "${appDir}". Relaunch GlassShark as Administrator and try updating again.`
      );
    }

    // Write updater helper to a real .ps1 file inside %TEMP%\GlassShark-Updates
    const scriptPath = path.resolve(updateDir, 'apply-update.ps1');
    fs.writeFileSync(scriptPath, APPLY_ZIP_UPDATE_PS, 'utf8');

    const psExe = path.join(
      process.env.SystemRoot || 'C:\\Windows',
      'System32',
      'WindowsPowerShell',
      'v1.0',
      'powershell.exe'
    );

    const child = spawn(
      psExe,
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-WindowStyle',
        'Hidden',
        '-File',
        scriptPath,
      ],
      {
        detached: true,
        cwd: updateDir,
        stdio: 'ignore',
        shell: false,
        windowsHide: true,
        env: buildCleanChildEnv({
          GLASSSHARK_UPDATE_ZIP: destPath,
          GLASSSHARK_APP_DIR: appDir,
          GLASSSHARK_APP_EXE: process.execPath,
          GLASSSHARK_PARENT_PID: String(process.pid),
        }),
      }
    );
    child.unref();

    return { ok: true, action: 'applying-zip-update', sha256: actualSha256 };
  }

  return {
    getConfig,
    saveConfig,
    checkForUpdates,
    downloadAndInstallUpdate,
  };
}

module.exports = { createUpdater };
