'use strict';

const crypto = require('crypto');
const { execFile, spawn } = require('child_process');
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

const DEFAULT_GITHUB_REPO = 'WelcomedRain/GlassShark';
const REPO_RE = /^[A-Za-z0-9_.-]{1,39}\/[A-Za-z0-9_.-]{1,100}$/;
const BRANCH_RE = /^[A-Za-z0-9._/-]{1,64}$/;
const SAFE_ASSET_RE = /^[A-Za-z0-9._ -]{1,128}\.(exe|zip)$/i;
const UNSAFE_BATCH_CHARS_RE = /[\r\n&|<>%!^"]/;

// Pure native Windows batch updater (zero PowerShell, zero .NET cold start, zero %TEMP% scripts).
// Launched hidden via run-update.vbs (zero visible Command Prompt window) and relaunches GlassShark
// via relaunch.vbs (GUI subsystem, zero inherited console handles) so nothing lingers or kills the app.
const APPLY_ZIP_UPDATE_CMD_LINES = [
  '@echo off',
  'setlocal EnableExtensions',
  'set "CFG_FILE=%~dp0update-config.txt"',
  'if not exist "%CFG_FILE%" exit 1',
  'for /f "usebackq tokens=1* delims==" %%A in ("%CFG_FILE%") do set "%%A=%%B"',
  'if not defined LOG_FILE set "LOG_FILE=%~dp0last-update.log"',
  'if defined FLAG_FILE echo started>"%FLAG_FILE%"',
  'call :log "Helper started (silent native cmd). appDir=%APP_DIR%"',
  'if not exist "%STAGE_ROOT%\\GlassShark.exe" (',
  '  call :log "ERROR: Staged GlassShark.exe missing in %STAGE_ROOT%"',
  '  exit 1',
  ')',
  'if not exist "%APP_DIR%\\GlassShark.exe" (',
  '  call :log "ERROR: Target GlassShark.exe missing in %APP_DIR%"',
  '  exit 1',
  ')',
  'set WAIT_COUNT=0',
  ':wait_loop',
  'tasklist /FI "IMAGENAME eq GlassShark.exe" 2>nul | find /I "GlassShark.exe" >nul',
  'if errorlevel 1 goto app_closed',
  'set /a WAIT_COUNT+=1',
  'if %WAIT_COUNT% EQU 4 (',
  '  call :log "Stopping lingering GlassShark processes..."',
  '  taskkill /F /IM GlassShark.exe >nul 2>&1',
  ')',
  'if %WAIT_COUNT% GEQ 18 goto app_closed',
  'ping -n 2 127.0.0.1 >nul',
  'goto wait_loop',
  ':app_closed',
  'call :log "GlassShark exited (checks=%WAIT_COUNT%). Waiting for file handles..."',
  'ping -n 2 127.0.0.1 >nul',
  'set "COPY_OK=0"',
  'set "ROBOCOPY_EXE=%SystemRoot%\\System32\\robocopy.exe"',
  'if not exist "%ROBOCOPY_EXE%" goto try_xcopy',
  '"%ROBOCOPY_EXE%" "%STAGE_ROOT%" "%APP_DIR%" /E /IS /IT /R:20 /W:1 /NP /NFL /NDL /NJH /NJS >nul 2>&1',
  'set "RC=%ERRORLEVEL%"',
  'if %RC% LSS 8 set "COPY_OK=1"',
  'call :log "Robocopy finished with exit code %RC% (copyOk=%COPY_OK%)"',
  'if "%COPY_OK%"=="1" goto after_copy',
  ':try_xcopy',
  'call :log "Falling back to xcopy..."',
  'xcopy "%STAGE_ROOT%\\*" "%APP_DIR%\\" /E /Y /I /H /R >nul 2>&1',
  'set "XC=%ERRORLEVEL%"',
  'if "%XC%"=="0" set "COPY_OK=1"',
  'call :log "xcopy finished with exit code %XC% (copyOk=%COPY_OK%)"',
  ':after_copy',
  'if exist "%APP_DIR%\\resources\\app.asar" (',
  '  for %%F in ("%APP_DIR%\\resources\\app.asar") do call :log "Verified app.asar size=%%~zF modified=%%~tF"',
  ')',
  'if defined STAGE_DIR rmdir /S /Q "%STAGE_DIR%" >nul 2>&1',
  'if defined ZIP_PATH del /F /Q "%ZIP_PATH%" >nul 2>&1',
  'call :log "Relaunching %APP_EXE% detached (copyOk=%COPY_OK%)..."',
  'if exist "%RELAUNCH_VBS%" (',
  '  "%SystemRoot%\\System32\\wscript.exe" //B //NoLogo "%RELAUNCH_VBS%" <nul >nul 2>&1',
  ') else (',
  '  explorer.exe "%APP_EXE%"',
  ')',
  // Poll for the relaunched app the same way :wait_loop polls for it to exit.
  // A single check a few seconds in is not long enough: the app has just had
  // ~150 MB copied over it, so a cold start can easily miss a 3s deadline, and
  // the fallback then launches a SECOND copy. Worse, explorer.exe starts it at
  // medium integrity, which cannot hand off to an elevated instance through
  // Chromium's single-instance window message, so both survive.
  'set RELAUNCH_WAIT=0',
  ':relaunch_wait',
  'ping -n 2 127.0.0.1 >nul',
  'set /a RELAUNCH_WAIT+=1',
  'tasklist /FI "IMAGENAME eq GlassShark.exe" 2>nul | find /I "GlassShark.exe" >nul',
  'if not errorlevel 1 goto relaunch_ok',
  'if %RELAUNCH_WAIT% LSS 15 goto relaunch_wait',
  'call :log "Not detected after %RELAUNCH_WAIT% checks; launching via explorer.exe..."',
  'explorer.exe "%APP_EXE%"',
  'goto relaunch_done',
  ':relaunch_ok',
  'call :log "Relaunch confirmed after %RELAUNCH_WAIT% check(s)."',
  ':relaunch_done',
  'if defined CLEANUP_TASK (',
  '  "%SystemRoot%\\System32\\schtasks.exe" /Delete /TN "%CLEANUP_TASK%" /F >nul 2>&1',
  ')',
  'exit 0',
  ':log',
  'echo [%DATE% %TIME%] %~1>>"%LOG_FILE%"',
  'exit /b 0',
];

const APPLY_ZIP_UPDATE_CMD = APPLY_ZIP_UPDATE_CMD_LINES.join('\r\n') + '\r\n';

// Runs apply-update.cmd completely hidden (window style 0) with zero visible Command Prompt window.
const RUN_UPDATE_VBS = [
  'Set fso = CreateObject("Scripting.FileSystemObject")',
  'Set sh = CreateObject("WScript.Shell")',
  'dir = fso.GetParentFolderName(WScript.ScriptFullName)',
  'cmd = """" & sh.ExpandEnvironmentStrings("%ComSpec%") & """ /d /c """ & dir & "\\apply-update.cmd"""',
  'sh.Run cmd, 0, False',
].join('\r\n') + '\r\n';

// Reads APP_DIR and APP_EXE from update-config.txt and launches GlassShark via Windows GUI subsystem
// with zero console attachment (preventing lingering cmd.exe or kill-on-close coupling).
const RELAUNCH_VBS = [
  'Set fso = CreateObject("Scripting.FileSystemObject")',
  'Set sh = CreateObject("WScript.Shell")',
  'dir = fso.GetParentFolderName(WScript.ScriptFullName)',
  'cfgPath = dir & "\\update-config.txt"',
  'appDir = ""',
  'appExe = ""',
  'If fso.FileExists(cfgPath) Then',
  '  Set ts = fso.OpenTextFile(cfgPath, 1)',
  '  Do Until ts.AtEndOfStream',
  '    line = ts.ReadLine',
  '    If Left(line, 8) = "APP_DIR=" Then appDir = Mid(line, 9)',
  '    If Left(line, 8) = "APP_EXE=" Then appExe = Mid(line, 9)',
  '  Loop',
  '  ts.Close',
  'End If',
  'If appDir <> "" Then sh.CurrentDirectory = appDir',
  'If appExe <> "" Then sh.Run """" & appExe & """", 1, False',
].join('\r\n') + '\r\n';

const ALLOWED_INTERVAL_MINUTES = new Set([0, 60, 120, 360, 1440]);
const UPDATER_TASK_NAME = 'GlassSharkAutoUpdater';

function normalizeIntervalMinutes(raw) {
  const n = Number(raw);
  if (ALLOWED_INTERVAL_MINUTES.has(n)) return n;
  return 120;
}

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildUpdaterTaskXml(wscriptExe, runVbsPath, workingDir) {
  return [
    '<?xml version="1.0" encoding="UTF-16"?>',
    '<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
    '  <Principals>',
    '    <Principal id="Author">',
    '      <LogonType>InteractiveToken</LogonType>',
    '      <RunLevel>HighestAvailable</RunLevel>',
    '    </Principal>',
    '  </Principals>',
    '  <Settings>',
    '    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>',
    '    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>',
    '    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>',
    '    <AllowHardTerminate>true</AllowHardTerminate>',
    '    <StartWhenAvailable>false</StartWhenAvailable>',
    '    <AllowStartOnDemand>true</AllowStartOnDemand>',
    '    <Enabled>true</Enabled>',
    '    <Hidden>true</Hidden>',
    '    <ExecutionTimeLimit>PT10M</ExecutionTimeLimit>',
    '  </Settings>',
    '  <Actions Context="Author">',
    '    <Exec>',
    `      <Command>${escapeXml(wscriptExe)}</Command>`,
    `      <Arguments>//B //NoLogo "${escapeXml(runVbsPath)}"</Arguments>`,
    `      <WorkingDirectory>${escapeXml(workingDir)}</WorkingDirectory>`,
    '    </Exec>',
    '  </Actions>',
    '</Task>',
  ].join('\r\n');
}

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

function execFilePromise(file, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      {
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024,
        timeout: options.timeout || 90000,
        cwd: options.cwd,
        env: options.env,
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

function findStagedAppRoot(dir, depth = 0) {
  if (depth > 3) return null;
  try {
    if (fs.existsSync(path.join(dir, 'GlassShark.exe'))) {
      return dir;
    }
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const ent of entries) {
      if (ent.isDirectory()) {
        const found = findStagedAppRoot(path.join(dir, ent.name), depth + 1);
        if (found) return found;
      }
    }
  } catch {
    // ignore unreadable directory
  }
  return null;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForFile(filePath, timeoutMs = 4000, pollMs = 150) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(filePath)) return true;
    await sleep(pollMs);
  }
  return fs.existsSync(filePath);
}

function stripTrailingSlash(p) {
  return String(p || '').replace(/[\\/]+$/, '');
}

function assertSafeBatchValue(name, value) {
  if (typeof value !== 'string' || !value || UNSAFE_BATCH_CHARS_RE.test(value)) {
    throw new Error(`Unsafe characters in updater path (${name}).`);
  }
  return value;
}

function createUpdater({ app, getCurrentVersion, checkIsAdmin }) {
  const configPath = path.join(app.getPath('userData'), 'updater-config.json');
  const updatesRootDir = path.join(app.getPath('userData'), 'updates');
  const logFilePath = path.join(updatesRootDir, 'last-update.log');
  let lastVerifiedAsset = null;

  function appendUpdateLog(line) {
    try {
      fs.mkdirSync(updatesRootDir, { recursive: true });
      const ts = new Date().toISOString().replace('T', ' ').slice(0, 19);
      fs.appendFileSync(logFilePath, `[${ts}] [app] ${line}\r\n`, 'utf8');
    } catch {
      // Ignore logging failure
    }
  }

  function resetUpdateLog() {
    try {
      fs.mkdirSync(updatesRootDir, { recursive: true });
      fs.writeFileSync(logFilePath, '', 'utf8');
    } catch {
      // Ignore logging failure
    }
  }

  function getInstallDiagnostics() {
    const installDir = path.dirname(process.execPath);
    const legacyLogPath = path.resolve(app.getPath('temp'), 'GlassShark-Updates', 'last-update.log');
    let lastUpdateLog = '';
    for (const candidate of [logFilePath, legacyLogPath]) {
      try {
        if (fs.existsSync(candidate)) {
          const content = fs.readFileSync(candidate, 'utf8').trim();
          if (content) {
            const lines = content.split(/\r?\n/);
            lastUpdateLog = lines.slice(-18).join('\n');
            break;
          }
        }
      } catch {
        // try next
      }
    }
    return { installDir, lastUpdateLog };
  }

  function getConfig() {
    const diag = getInstallDiagnostics();
    try {
      const raw = fs.readFileSync(configPath, 'utf8');
      const parsed = JSON.parse(raw);
      return {
        repo:
          typeof parsed.repo === 'string' && parsed.repo.trim()
            ? parsed.repo.trim()
            : DEFAULT_GITHUB_REPO,
        branch: typeof parsed.branch === 'string' && parsed.branch ? parsed.branch : 'main',
        autoCheckOnStartup:
          typeof parsed.autoCheckOnStartup === 'boolean' ? parsed.autoCheckOnStartup : true,
        checkIntervalMinutes: normalizeIntervalMinutes(parsed.checkIntervalMinutes),
        autoInstallUpdates:
          typeof parsed.autoInstallUpdates === 'boolean' ? parsed.autoInstallUpdates : false,
        lastCheckedAt: typeof parsed.lastCheckedAt === 'number' ? parsed.lastCheckedAt : null,
        ...diag,
      };
    } catch {
      return {
        repo: DEFAULT_GITHUB_REPO,
        branch: 'main',
        autoCheckOnStartup: true,
        checkIntervalMinutes: 120,
        autoInstallUpdates: false,
        lastCheckedAt: null,
        ...diag,
      };
    }
  }

  function saveConfig(patch) {
    const prev = getConfig();
    const next = {
      repo:
        patch.repo !== undefined
          ? normalizeRepo(patch.repo) || DEFAULT_GITHUB_REPO
          : prev.repo || DEFAULT_GITHUB_REPO,
      branch: patch.branch !== undefined ? normalizeBranch(patch.branch) : prev.branch,
      autoCheckOnStartup:
        patch.autoCheckOnStartup !== undefined
          ? Boolean(patch.autoCheckOnStartup)
          : prev.autoCheckOnStartup,
      checkIntervalMinutes:
        patch.checkIntervalMinutes !== undefined
          ? normalizeIntervalMinutes(patch.checkIntervalMinutes)
          : prev.checkIntervalMinutes,
      autoInstallUpdates:
        patch.autoInstallUpdates !== undefined
          ? Boolean(patch.autoInstallUpdates)
          : prev.autoInstallUpdates,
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

  async function extractZipInsideNode(zipPath, stageDir) {
    fs.mkdirSync(stageDir, { recursive: true });
    const sysRoot = process.env.SystemRoot || 'C:\\Windows';
    const tarExe = path.join(sysRoot, 'System32', 'tar.exe');

    // Primary: native Windows 10/11 tar.exe (fast C binary, zero PowerShell)
    if (fs.existsSync(tarExe)) {
      try {
        appendUpdateLog(`Extracting archive with native tar.exe to ${stageDir}`);
        await execFilePromise(tarExe, ['-xf', zipPath, '-C', stageDir], { timeout: 90000 });
        return;
      } catch (err) {
        appendUpdateLog(
          `tar.exe extraction failed (${err instanceof Error ? err.message : 'unknown'}); trying PowerShell fallback.`
        );
      }
    }

    // Fallback: PowerShell Expand-Archive executed synchronously while GlassShark is still open
    const psExe = path.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const psCmd =
      'Add-Type -AssemblyName System.IO.Compression.FileSystem; ' +
      '[System.IO.Compression.ZipFile]::ExtractToDirectory($env:GS_ZIP, $env:GS_STAGE)';
    await execFilePromise(
      psExe,
      ['-NoProfile', '-NonInteractive', '-Command', psCmd],
      {
        timeout: 90000,
        env: buildCleanChildEnv({ GS_ZIP: zipPath, GS_STAGE: stageDir }),
      }
    );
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

    resetUpdateLog();
    fs.mkdirSync(updatesRootDir, { recursive: true });
    appendUpdateLog(
      `Starting update from v${getCurrentVersion()} using ${baseName} in ${path.dirname(process.execPath)}`
    );

    const destPath = path.resolve(updatesRootDir, baseName);
    if (!destPath.startsWith(updatesRootDir + path.sep)) {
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
      appendUpdateLog(`ERROR: Download HTTP ${res.statusCode}`);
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
        outStream.on('close', resolve);
        res.pipe(outStream);
      });
    } catch (err) {
      outStream.destroy();
      fs.rmSync(destPath, { force: true });
      appendUpdateLog(`ERROR: Download failed: ${err instanceof Error ? err.message : 'unknown'}`);
      throw err;
    }

    const actualSha256 = hash.digest('hex').toLowerCase();
    // Fail-closed integrity check: never install an unsigned binary without a valid matching SHA-256 checksum
    if (!expectedSha256 || !/^[a-f0-9]{64}$/i.test(expectedSha256)) {
      fs.rmSync(destPath, { force: true });
      appendUpdateLog(
        'ERROR: Missing or invalid SHA-256 checksum in release SHA256SUMS.txt. Refusing unverified install.'
      );
      throw new Error(
        'Update checksum (SHA256SUMS.txt) is missing or invalid. Refusing to install an unverified download.'
      );
    }
    if (actualSha256 !== expectedSha256.toLowerCase()) {
      fs.rmSync(destPath, { force: true });
      appendUpdateLog(`ERROR: SHA-256 mismatch (expected ${expectedSha256}, got ${actualSha256})`);
      throw new Error('Update checksum verification failed. The download was discarded.');
    }
    appendUpdateLog(`Download complete (${receivedBytes} bytes). SHA-256 verified.`);

    if (baseName.toLowerCase().endsWith('.exe')) {
      if (typeof onProgress === 'function') {
        onProgress({
          phase: 'installing',
          percent: 100,
          receivedBytes,
          totalBytes: totalBytes || receivedBytes,
          sha256: actualSha256,
        });
      }
      const child = spawn(destPath, [], {
        detached: true,
        cwd: updatesRootDir,
        stdio: 'ignore',
        shell: false,
        env: buildCleanChildEnv({}),
      });
      child.unref();
      appendUpdateLog('Launched Setup .exe installer.');
      return { ok: true, action: 'launched-installer', sha256: actualSha256 };
    }

    // In-place ZIP update for ANY install directory (including custom folders launched from Task Scheduler)
    const appDir = stripTrailingSlash(path.dirname(process.execPath));
    if (!fs.existsSync(path.join(appDir, 'GlassShark.exe'))) {
      throw new Error('Cannot apply ZIP update in development mode. Run the packaged GlassShark.exe.');
    }

    // Verify we can write to appDir before extracting/exiting
    const probePath = path.join(appDir, `.glassshark-write-test-${Date.now()}.tmp`);
    try {
      fs.writeFileSync(probePath, 'ok', 'utf8');
      fs.rmSync(probePath, { force: true });
    } catch {
      appendUpdateLog(`ERROR: No write permission in ${appDir}`);
      throw new Error(
        `GlassShark does not have write permission to "${appDir}". Relaunch GlassShark as Administrator and try updating again.`
      );
    }

    // Extract the ZIP synchronously inside Node BEFORE exiting GlassShark so any failure surfaces in the UI
    if (typeof onProgress === 'function') {
      onProgress({
        phase: 'extracting',
        percent: 99,
        receivedBytes,
        totalBytes: totalBytes || receivedBytes,
        sha256: actualSha256,
      });
    }

    const stageDir = stripTrailingSlash(path.resolve(updatesRootDir, `stage-${Date.now()}`));
    let stageRoot = null;
    try {
      await extractZipInsideNode(destPath, stageDir);
      stageRoot = findStagedAppRoot(stageDir);
      if (!stageRoot || !fs.existsSync(path.join(stageRoot, 'resources', 'app.asar'))) {
        throw new Error('Extracted archive is missing GlassShark.exe or resources\\app.asar.');
      }
      stageRoot = stripTrailingSlash(stageRoot);
      const stagedAsar = fs.statSync(path.join(stageRoot, 'resources', 'app.asar'));
      appendUpdateLog(`Extracted cleanly to ${stageRoot} (app.asar ${stagedAsar.size} bytes).`);
    } catch (err) {
      fs.rmSync(stageDir, { recursive: true, force: true });
      appendUpdateLog(`ERROR: Extraction failed: ${err instanceof Error ? err.message : 'unknown'}`);
      throw new Error(
        `Failed to extract update package: ${err instanceof Error ? err.message : 'unknown error'}`
      );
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

    const scriptPath = path.resolve(updatesRootDir, 'apply-update.cmd');
    const runVbsPath = path.resolve(updatesRootDir, 'run-update.vbs');
    const relaunchVbsPath = path.resolve(updatesRootDir, 'relaunch.vbs');
    const taskXmlPath = path.resolve(updatesRootDir, 'updater-task.xml');
    const configFilePath = path.resolve(updatesRootDir, 'update-config.txt');
    const flagFilePath = path.resolve(updatesRootDir, 'started.flag');
    fs.rmSync(flagFilePath, { force: true });

    const sysRoot = process.env.SystemRoot || 'C:\\Windows';
    const explorerExe = path.join(sysRoot, 'explorer.exe');
    const wscriptExe = path.join(sysRoot, 'System32', 'wscript.exe');
    const schtasksExe = path.join(sysRoot, 'System32', 'schtasks.exe');
    const cmdExe = path.join(sysRoot, 'System32', 'cmd.exe');

    let isAdmin = false;
    if (typeof checkIsAdmin === 'function') {
      try {
        isAdmin = Boolean(await checkIsAdmin());
      } catch {
        isAdmin = false;
      }
    }

    const configLines = [
      `STAGE_DIR=${assertSafeBatchValue('STAGE_DIR', stageDir)}`,
      `STAGE_ROOT=${assertSafeBatchValue('STAGE_ROOT', stageRoot)}`,
      `APP_DIR=${assertSafeBatchValue('APP_DIR', appDir)}`,
      `APP_EXE=${assertSafeBatchValue('APP_EXE', process.execPath)}`,
      `ZIP_PATH=${assertSafeBatchValue('ZIP_PATH', destPath)}`,
      `LOG_FILE=${assertSafeBatchValue('LOG_FILE', logFilePath)}`,
      `FLAG_FILE=${assertSafeBatchValue('FLAG_FILE', flagFilePath)}`,
      `RELAUNCH_VBS=${assertSafeBatchValue('RELAUNCH_VBS', relaunchVbsPath)}`,
      `CLEANUP_TASK=${isAdmin ? UPDATER_TASK_NAME : ''}`,
      `PARENT_PID=${String(process.pid)}`,
    ];

    fs.writeFileSync(configFilePath, configLines.join('\r\n') + '\r\n', 'utf8');
    fs.writeFileSync(scriptPath, APPLY_ZIP_UPDATE_CMD, 'utf8');
    fs.writeFileSync(runVbsPath, RUN_UPDATE_VBS, 'utf8');
    fs.writeFileSync(relaunchVbsPath, RELAUNCH_VBS, 'utf8');

    // When running elevated (e.g. via Windows Task Scheduler), launching the silent VBScript via a
    // one-shot interactive HighestAvailable scheduled task runs outside our parent Job Object AND
    // preserves Administrator privileges on relaunch with ZERO UAC prompt and ZERO Command Prompt!
    const launchOrder = isAdmin
      ? ['schtasks', 'wscript', 'explorer-vbs', 'cmd']
      : ['explorer-vbs', 'wscript', 'cmd'];
    let helperStarted = false;

    for (const method of launchOrder) {
      try {
        if (method === 'schtasks') {
          if (!fs.existsSync(schtasksExe) || !fs.existsSync(wscriptExe)) continue;
          appendUpdateLog('Launching silent elevated updater via Task Scheduler (zero UAC)...');
          const taskXml = buildUpdaterTaskXml(wscriptExe, runVbsPath, updatesRootDir);
          const utf16Buf = Buffer.concat([
            Buffer.from([0xff, 0xfe]),
            Buffer.from(taskXml, 'utf16le'),
          ]);
          fs.writeFileSync(taskXmlPath, utf16Buf);
          await execFilePromise(
            schtasksExe,
            ['/Create', '/F', '/TN', UPDATER_TASK_NAME, '/XML', taskXmlPath],
            { timeout: 10000, env: buildCleanChildEnv({}) }
          );
          await execFilePromise(
            schtasksExe,
            ['/Run', '/TN', UPDATER_TASK_NAME],
            { timeout: 10000, env: buildCleanChildEnv({}) }
          );
        } else if (method === 'explorer-vbs') {
          appendUpdateLog('Launching run-update.vbs via explorer.exe (shell-detached, hidden)...');
          const child = spawn(explorerExe, [runVbsPath], {
            detached: true,
            cwd: updatesRootDir,
            stdio: 'ignore',
            shell: false,
            env: buildCleanChildEnv({}),
          });
          child.unref();
        } else if (method === 'wscript') {
          if (!fs.existsSync(wscriptExe)) continue;
          appendUpdateLog('Launching run-update.vbs via wscript.exe (hidden)...');
          const child = spawn(wscriptExe, ['//B', '//NoLogo', runVbsPath], {
            detached: true,
            cwd: updatesRootDir,
            stdio: 'ignore',
            shell: false,
            windowsHide: true,
            env: buildCleanChildEnv({}),
          });
          child.unref();
        } else {
          appendUpdateLog('Launching apply-update.cmd via hidden cmd.exe fallback...');
          const child = spawn(cmdExe, ['/d', '/c', scriptPath], {
            detached: true,
            cwd: updatesRootDir,
            stdio: 'ignore',
            shell: false,
            windowsHide: true,
            env: buildCleanChildEnv({}),
          });
          child.unref();
        }

        helperStarted = await waitForFile(flagFilePath, 4500, 150);
        if (helperStarted) {
          appendUpdateLog(`Updater helper confirmed running via ${method}. Exiting GlassShark now...`);
          break;
        }
        appendUpdateLog(`No startup heartbeat from ${method} within 4.5s.`);
      } catch (err) {
        appendUpdateLog(
          `Launch via ${method} failed: ${err instanceof Error ? err.message : 'unknown'}`
        );
      }
    }

    if (!helperStarted) {
      appendUpdateLog('ERROR: Updater helper failed to confirm startup. Keeping GlassShark open.');
      throw new Error(
        'Windows blocked the update helper from starting. Click "View last update log" below for details.'
      );
    }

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
