'use strict';

/**
 * Start GlassShark at sign-in with Administrator rights.
 *
 * Windows will not silently auto-elevate a HKCU\...\Run entry, and GlassShark's
 * manifest is `highestAvailable`, so `app.setLoginItemSettings` cannot deliver
 * an elevated start: on an admin account it prompts at every sign-in. A
 * Scheduled Task registered with RunLevel HighestAvailable and a logon trigger
 * is the mechanism Windows provides for this, and it is what comparable tools
 * (LibreHardwareMonitor among them) use.
 *
 * The task is registered from XML rather than from schtasks' own flags, because
 * the flag defaults are wrong for a monitor that is meant to stay running:
 * schtasks defaults to stopping the task on battery and to a three-day
 * ExecutionTimeLimit, after which the Scheduler terminates the app. Both are
 * set explicitly below, along with IgnoreNew so the Scheduler never starts a
 * second copy.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const IS_WINDOWS = process.platform === 'win32';
const SYSTEM_ROOT = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
const SCHTASKS_EXE = path.join(SYSTEM_ROOT, 'System32', 'schtasks.exe');

/**
 * Deliberately the bare product name. A user who already made this task by hand
 * almost certainly called it this, and adopting it is better than registering a
 * second logon task that launches the same app twice.
 */
const TASK_NAME = 'GlassShark';

const EXEC_TIMEOUT_MS = 15000;

/** Windows absolute path to an .exe, nothing else. */
const WIN_EXE_RE = /^[A-Za-z]:\\[^<>:"/|?*\r\n\0]+\.exe$/i;

function execFileAsync(binary, args, options = {}) {
  return new Promise((resolve) => {
    execFile(
      binary,
      args,
      {
        shell: false,
        windowsHide: true,
        timeout: options.timeout || EXEC_TIMEOUT_MS,
        maxBuffer: 4 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        resolve({
          ok: !error,
          code: error && typeof error.code === 'number' ? error.code : error ? 1 : 0,
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
          message: error ? String(error.message || '') : '',
        });
      }
    );
  });
}

function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** DOMAIN\user, falling back to the bare account name. */
function currentUserId() {
  const domain = process.env.USERDOMAIN || process.env.COMPUTERNAME || '';
  let user = process.env.USERNAME || '';
  if (!user) {
    try {
      user = os.userInfo().username;
    } catch {
      user = '';
    }
  }
  if (!user) return '';
  return domain ? `${domain}\\${user}` : user;
}

function validateExePath(rawPath) {
  if (typeof rawPath !== 'string') return null;
  const trimmed = rawPath.trim();
  if (trimmed.length < 6 || trimmed.length > 320) return null;
  // Check the raw value: normalize() resolves `..` away, so testing after it
  // silently accepts traversal instead of rejecting it.
  if (trimmed.includes('..')) return null;
  const normalized = path.win32.normalize(trimmed);
  if (normalized.includes('..')) return null;
  if (!WIN_EXE_RE.test(normalized)) return null;
  return normalized;
}

function buildTaskXml(exePath, userId) {
  const command = escapeXml(exePath);
  const workingDir = escapeXml(path.win32.dirname(exePath));
  const user = escapeXml(userId);
  return [
    '<?xml version="1.0" encoding="UTF-16"?>',
    '<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
    '  <RegistrationInfo>',
    '    <Author>GlassShark</Author>',
    '    <Description>Starts GlassShark when you sign in, with Administrator rights so per-app byte measurement is available. Created by GlassShark; remove it from the app, or delete this task.</Description>',
    `    <URI>\\${TASK_NAME}</URI>`,
    '  </RegistrationInfo>',
    '  <Triggers>',
    '    <LogonTrigger>',
    '      <Enabled>true</Enabled>',
    `      <UserId>${user}</UserId>`,
    '    </LogonTrigger>',
    '  </Triggers>',
    '  <Principals>',
    '    <Principal id="Author">',
    `      <UserId>${user}</UserId>`,
    '      <LogonType>InteractiveToken</LogonType>',
    '      <RunLevel>HighestAvailable</RunLevel>',
    '    </Principal>',
    '  </Principals>',
    '  <Settings>',
    // Never let the Scheduler itself start a second copy.
    '    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>',
    // A network monitor on a laptop must keep monitoring on battery.
    '    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>',
    '    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>',
    '    <AllowHardTerminate>false</AllowHardTerminate>',
    '    <StartWhenAvailable>false</StartWhenAvailable>',
    '    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>',
    '    <IdleSettings>',
    '      <StopOnIdleEnd>false</StopOnIdleEnd>',
    '      <RestartOnIdle>false</RestartOnIdle>',
    '    </IdleSettings>',
    '    <AllowStartOnDemand>true</AllowStartOnDemand>',
    '    <Enabled>true</Enabled>',
    '    <Hidden>false</Hidden>',
    '    <RunOnlyIfIdle>false</RunOnlyIfIdle>',
    '    <WakeToRun>false</WakeToRun>',
    // PT0S means no limit. The default is three days, after which the
    // Scheduler would terminate GlassShark mid-session.
    '    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>',
    '    <Priority>7</Priority>',
    '  </Settings>',
    '  <Actions Context="Author">',
    '    <Exec>',
    `      <Command>${command}</Command>`,
    `      <WorkingDirectory>${workingDir}</WorkingDirectory>`,
    '    </Exec>',
    '  </Actions>',
    '</Task>',
    '',
  ].join('\r\n');
}

/** schtasks reads /XML as UTF-16LE when the declaration says so. */
function writeTaskXmlFile(dir, xml) {
  const file = path.join(dir, 'glassshark-startup-task.xml');
  const buf = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(xml, 'utf16le')]);
  fs.writeFileSync(file, buf);
  return file;
}

/** Pull <Command> out of the registered task's XML. */
function parseTaskCommand(xml) {
  const m = /<Command>([\s\S]*?)<\/Command>/i.exec(String(xml || ''));
  if (!m) return null;
  return m[1]
    .trim()
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function parseRunLevel(xml) {
  const m = /<RunLevel>([\s\S]*?)<\/RunLevel>/i.exec(String(xml || ''));
  return m ? m[1].trim() : null;
}

function samePath(a, b) {
  if (!a || !b) return false;
  return path.win32.normalize(a).toLowerCase() === path.win32.normalize(b).toLowerCase();
}

/**
 * Read-only. Needs no elevation, so the UI can always show the true state.
 */
async function getStatus(exePath) {
  if (!IS_WINDOWS) {
    return { supported: false, enabled: false, elevated: false, taskCommand: null, pathMatches: false };
  }
  const res = await execFileAsync(SCHTASKS_EXE, ['/Query', '/TN', TASK_NAME, '/XML', 'ONE']);
  if (!res.ok) {
    // Exit 1 with "cannot find" is the ordinary "not registered" answer.
    return { supported: true, enabled: false, elevated: false, taskCommand: null, pathMatches: false };
  }
  const taskCommand = parseTaskCommand(res.stdout);
  const runLevel = parseRunLevel(res.stdout);
  const current = validateExePath(exePath) || exePath;
  return {
    supported: true,
    enabled: true,
    elevated: String(runLevel || '').toLowerCase() === 'highestavailable',
    taskCommand,
    pathMatches: samePath(taskCommand, current),
  };
}

/**
 * Register or remove the task. Registering needs Administrator; the caller is
 * expected to check first and say so rather than letting this fail opaquely.
 * Always re-reads the task afterwards, so the returned state is what Windows
 * actually holds rather than what we asked for.
 */
async function setEnabled(enabled, exePath, scratchDir) {
  if (!IS_WINDOWS) {
    return { ok: false, enabled: false, error: 'Windows startup tasks require Windows.' };
  }

  if (!enabled) {
    const del = await execFileAsync(SCHTASKS_EXE, ['/Delete', '/TN', TASK_NAME, '/F']);
    const after = await getStatus(exePath);
    if (after.enabled) {
      return {
        ok: false,
        enabled: true,
        error: del.stderr.trim() || del.message || 'Windows would not remove the startup task.',
      };
    }
    return { ok: true, enabled: false };
  }

  const validated = validateExePath(exePath);
  if (!validated) {
    return { ok: false, enabled: false, error: 'GlassShark could not determine its own program path.' };
  }
  if (!fs.existsSync(validated)) {
    return { ok: false, enabled: false, error: `GlassShark is not at ${validated}.` };
  }
  const userId = currentUserId();
  if (!userId) {
    return { ok: false, enabled: false, error: 'Windows did not report the signed-in account.' };
  }

  let xmlFile = null;
  try {
    xmlFile = writeTaskXmlFile(scratchDir || os.tmpdir(), buildTaskXml(validated, userId));
  } catch (err) {
    return {
      ok: false,
      enabled: false,
      error: err instanceof Error ? err.message : 'Could not write the task definition.',
    };
  }

  try {
    const res = await execFileAsync(SCHTASKS_EXE, ['/Create', '/TN', TASK_NAME, '/XML', xmlFile, '/F']);
    const after = await getStatus(validated);
    if (!after.enabled) {
      const detail = (res.stderr || res.stdout || res.message || '').trim();
      return {
        ok: false,
        enabled: false,
        error: /access is denied/i.test(detail)
          ? 'Creating a startup task needs Administrator. Relaunch GlassShark as Administrator and try again.'
          : detail || 'Windows would not register the startup task.',
      };
    }
    return { ok: true, enabled: true, elevated: after.elevated, pathMatches: after.pathMatches };
  } finally {
    try {
      if (xmlFile) fs.unlinkSync(xmlFile);
    } catch {
      // The definition names only this app's own path; leaving it is harmless.
    }
  }
}

module.exports = {
  getStatus,
  setEnabled,
  TASK_NAME,
  _buildTaskXml: buildTaskXml,
  _parseTaskCommand: parseTaskCommand,
  _parseRunLevel: parseRunLevel,
  _validateExePath: validateExePath,
  _samePath: samePath,
  _currentUserId: currentUserId,
};
