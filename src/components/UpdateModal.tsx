import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  GitBranch,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import type {
  UpdateCheckResult,
  UpdaterConfig,
  UpdateProgress,
} from '../types/desktop';
import { formatBytes } from '../utils/format';

interface UpdateModalProps {
  open: boolean;
  onClose: () => void;
  onUpdateAvailabilityChange?: (available: boolean, latestVersion?: string) => void;
  onConfigChanged?: (cfg: Partial<UpdaterConfig>) => void;
}

const WEB_PREVIEW_REPO_KEY = 'glassshark_github_repo_v1';
const WEB_PREVIEW_BRANCH_KEY = 'glassshark_github_branch_v1';
const WEB_PREVIEW_INTERVAL_KEY = 'glassshark_update_interval_v1';
const WEB_PREVIEW_AUTOINSTALL_KEY = 'glassshark_update_autoinstall_v1';

const CHECK_INTERVAL_OPTIONS = [
  { minutes: 60, label: 'Every 1 hour' },
  { minutes: 120, label: 'Every 2 hours (Recommended)' },
  { minutes: 360, label: 'Every 6 hours' },
  { minutes: 1440, label: 'Every 24 hours' },
  { minutes: 0, label: 'Manual only' },
] as const;

export const UpdateModal: React.FC<UpdateModalProps> = ({
  open,
  onClose,
  onUpdateAvailabilityChange,
  onConfigChanged,
}) => {
  const desktopApi =
    typeof window !== 'undefined' && window.glasssharkDesktop?.isDesktop
      ? window.glasssharkDesktop
      : null;

  const [repo, setRepo] = useState('WelcomedRain/GlassShark');
  const [branch, setBranch] = useState('main');
  const [autoCheckOnStartup, setAutoCheckOnStartup] = useState(true);
  const [checkIntervalMinutes, setCheckIntervalMinutes] = useState(120);
  const [autoInstallUpdates, setAutoInstallUpdates] = useState(false);
  const [currentVersion, setCurrentVersion] = useState('1.0.25');
  const [installDir, setInstallDir] = useState('');
  const [lastUpdateLog, setLastUpdateLog] = useState('');
  const [showUpdateLog, setShowUpdateLog] = useState(false);
  const [checking, setChecking] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [progress, setProgress] = useState<UpdateProgress | null>(null);
  const [result, setResult] = useState<UpdateCheckResult | null>(null);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    if (!open) return;
    let current = true;
    setError(null);
    setSavedNotice(false);

    if (desktopApi) {
      desktopApi
        .getUpdaterConfig()
        .then((cfg: UpdaterConfig) => {
          setRepo(cfg.repo || 'WelcomedRain/GlassShark');
          setBranch(cfg.branch || 'main');
          setAutoCheckOnStartup(cfg.autoCheckOnStartup);
          setCheckIntervalMinutes(
            typeof cfg.checkIntervalMinutes === 'number' ? cfg.checkIntervalMinutes : 120
          );
          setAutoInstallUpdates(Boolean(cfg.autoInstallUpdates));
          setCurrentVersion(cfg.currentVersion || '1.0.25');
          setInstallDir(cfg.installDir || '');
          setLastUpdateLog(cfg.lastUpdateLog || '');
        })
        .catch(() => {});

      // Ask afresh on every opening. This panel stays mounted while closed, so
      // it used to reopen on its previous answer: "up to date", minutes after a
      // release. Checking here never saves settings, which have yet to load.
      if (!installing) {
        setResult(null);
        setChecking(true);
        desktopApi
          .checkForUpdates()
          .then((res) => {
            if (!current) return;
            setResult(res);
            setCheckedAt(Date.now());
            if (!res.ok && res.error) setError(res.error);
            onUpdateAvailabilityChange?.(Boolean(res.updateAvailable), res.latestVersion);
          })
          .catch((err) => {
            if (current) setError(err instanceof Error ? err.message : 'Unable to reach GitHub.');
          })
          .finally(() => {
            if (current) setChecking(false);
          });
      }
    } else {
      try {
        setRepo(localStorage.getItem(WEB_PREVIEW_REPO_KEY) || 'WelcomedRain/GlassShark');
        setBranch(localStorage.getItem(WEB_PREVIEW_BRANCH_KEY) || 'main');
        const storedInt = Number(localStorage.getItem(WEB_PREVIEW_INTERVAL_KEY));
        if ([0, 60, 120, 360, 1440].includes(storedInt)) {
          setCheckIntervalMinutes(storedInt);
        }
        setAutoInstallUpdates(localStorage.getItem(WEB_PREVIEW_AUTOINSTALL_KEY) === 'true');
      } catch {
        // ignore
      }
    }
    return () => {
      current = false;
    };
  }, [open, desktopApi]);

  useEffect(() => {
    if (!desktopApi) return;
    return desktopApi.onUpdateProgress((p) => {
      setProgress(p);
    });
  }, [desktopApi]);

  if (!open) return null;

  // Code reaches GitHub minutes before the installer built from it, and pressing
  // the button in between looked like the check was broken.
  const pushed = /^v(\d+)\.(\d+)\.(\d+)\b/.exec(result?.latestCommit?.message ?? '');
  const installed = (result?.currentVersion ?? '').split('.').map(Number);
  const ahead = pushed ? pushed.slice(1).map(Number).map((n, i) => n - (installed[i] ?? 0)).find((n) => n !== 0) ?? 0 : 0;
  const onItsWay = result && !result.updateAvailable && pushed && ahead > 0 ? pushed[0] : null;

  const cleanRepoInput = (val: string) =>
    val
      .trim()
      .replace(/^https?:\/\/github\.com\//i, '')
      .replace(/\.git$/i, '')
      .replace(/^\/+|\/+$/g, '');

  const persistAutomationPref = async (
    patch: Partial<Pick<UpdaterConfig, 'autoCheckOnStartup' | 'checkIntervalMinutes' | 'autoInstallUpdates'>>
  ) => {
    setError(null);
    if (desktopApi) {
      try {
        const saved = await desktopApi.saveUpdaterConfig(patch);
        onConfigChanged?.(saved);
        setSavedNotice(true);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to save update preference.');
      }
    } else {
      try {
        if (patch.checkIntervalMinutes !== undefined) {
          localStorage.setItem(WEB_PREVIEW_INTERVAL_KEY, String(patch.checkIntervalMinutes));
        }
        if (patch.autoInstallUpdates !== undefined) {
          localStorage.setItem(WEB_PREVIEW_AUTOINSTALL_KEY, String(patch.autoInstallUpdates));
        }
        onConfigChanged?.(patch);
        setSavedNotice(true);
      } catch {
        // ignore
      }
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSavedNotice(false);
    const normalizedRepo = cleanRepoInput(repo);
    const normalizedBranch = branch.trim() || 'main';

    if (desktopApi) {
      try {
        const saved = await desktopApi.saveUpdaterConfig({
          repo: normalizedRepo,
          branch: normalizedBranch,
          autoCheckOnStartup,
          checkIntervalMinutes,
          autoInstallUpdates,
        });
        setRepo(saved.repo);
        setBranch(saved.branch);
        onConfigChanged?.(saved);
        setSavedNotice(true);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to save update settings.');
      }
    } else {
      try {
        localStorage.setItem(WEB_PREVIEW_REPO_KEY, normalizedRepo);
        localStorage.setItem(WEB_PREVIEW_BRANCH_KEY, normalizedBranch);
        localStorage.setItem(WEB_PREVIEW_INTERVAL_KEY, String(checkIntervalMinutes));
        localStorage.setItem(WEB_PREVIEW_AUTOINSTALL_KEY, String(autoInstallUpdates));
        setRepo(normalizedRepo);
        setBranch(normalizedBranch);
        onConfigChanged?.({
          repo: normalizedRepo,
          branch: normalizedBranch,
          autoCheckOnStartup,
          checkIntervalMinutes,
          autoInstallUpdates,
        });
        setSavedNotice(true);
      } catch {
        setError('Unable to save settings in browser storage.');
      }
    }
  };

  const handleCheckUpdates = async () => {
    setError(null);
    setSavedNotice(false);
    setChecking(true);
    const normalizedRepo = cleanRepoInput(repo);
    const normalizedBranch = branch.trim() || 'main';

    try {
      if (desktopApi) {
        if (normalizedRepo) {
          const saved = await desktopApi.saveUpdaterConfig({
            repo: normalizedRepo,
            branch: normalizedBranch,
            autoCheckOnStartup,
            checkIntervalMinutes,
            autoInstallUpdates,
          });
          onConfigChanged?.(saved);
        }
        const checkRes = await desktopApi.checkForUpdates(normalizedRepo);
        setResult(checkRes);
        setCheckedAt(Date.now());
        if (!checkRes.ok && checkRes.error) {
          setError(checkRes.error);
        }
        onUpdateAvailabilityChange?.(
          Boolean(checkRes.updateAvailable),
          checkRes.latestVersion
        );
      } else {
        if (!normalizedRepo || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(normalizedRepo)) {
          setError('Enter a GitHub repository in owner/repo format (e.g. yourname/glassshark).');
          return;
        }
        const relResp = await fetch(
          `https://api.github.com/repos/${normalizedRepo}/releases/latest`,
          { headers: { Accept: 'application/vnd.github+json' } }
        );
        if (relResp.status === 404) {
          setResult({
            ok: true,
            configured: true,
            repo: normalizedRepo,
            branch: normalizedBranch,
            currentVersion,
            updateAvailable: false,
            hasRelease: false,
            message:
              'Repository reachable, but no GitHub Release has been published yet. Push a version tag (e.g. v1.0.1) or run the Windows Release workflow in GitHub Actions.',
          });
        } else if (!relResp.ok) {
          setError(`GitHub returned HTTP ${relResp.status}. Confirm the repository is public and spelled correctly.`);
        } else {
          const data = await relResp.json();
          const latestVersion = String(data.tag_name || data.name || '1.0.0').replace(/^v/i, '');
          const isNewer = latestVersion !== currentVersion;
          setResult({
            ok: true,
            configured: true,
            repo: normalizedRepo,
            branch: normalizedBranch,
            currentVersion,
            latestVersion,
            updateAvailable: isNewer,
            hasRelease: true,
            publishedAt: data.published_at || null,
            releaseNotes: typeof data.body === 'string' ? data.body.slice(0, 1200) : '',
          });
          onUpdateAvailabilityChange?.(isNewer, latestVersion);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach GitHub.');
    } finally {
      setChecking(false);
    }
  };

  const handleInstallUpdate = async () => {
    if (!desktopApi || !result?.asset) return;
    setError(null);
    setInstalling(true);
    setProgress({ phase: 'downloading', percent: 0, receivedBytes: 0, totalBytes: result.asset.size });
    try {
      const res = await desktopApi.downloadAndInstallUpdate({
        downloadUrl: result.asset.downloadUrl,
        assetName: result.asset.name,
        expectedSha256: result.asset.expectedSha256,
      });
      if (!res.ok) {
        setError(res.error || 'Update installation failed.');
        setInstalling(false);
        desktopApi
          .getUpdaterConfig()
          .then((cfg: UpdaterConfig) => {
            if (cfg.lastUpdateLog) setLastUpdateLog(cfg.lastUpdateLog);
          })
          .catch(() => {});
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to download or install update.');
      setInstalling(false);
      desktopApi
        .getUpdaterConfig()
        .then((cfg: UpdaterConfig) => {
          if (cfg.lastUpdateLog) setLastUpdateLog(cfg.lastUpdateLog);
        })
        .catch(() => {});
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="GlassShark GitHub Auto-Updater"
    >
      <div
        className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-xl border border-slate-200 bg-white text-slate-900 shadow-2xl dark:border-white/10 dark:bg-[#0E131D] dark:text-slate-100"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4 dark:border-white/10">
          <div>
            <h2 className="text-base font-semibold tracking-tight">
              GitHub Auto-Updates
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Current version{' '}
              <span className="font-mono font-medium tabular-nums text-slate-700 dark:text-slate-200">
                v{currentVersion}
              </span>{' '}
              · Pulls verified Windows releases directly from your GitHub repository
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-white"
            aria-label="Close update settings"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-5 p-6 text-xs">
          {/* GitHub Repository Config Form */}
          <form onSubmit={handleSaveSettings} className="space-y-3.5">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
              <div className="sm:col-span-8">
                <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                  GitHub Repository (owner/repo)
                </label>
                <input
                  type="text"
                  value={repo}
                  onChange={(e) => setRepo(e.target.value)}
                  placeholder="your-username/glassshark"
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-sky-500 focus:outline-none dark:border-white/15 dark:bg-slate-900 dark:text-slate-100"
                />
              </div>

              <div className="sm:col-span-4">
                <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                  Tracked Branch
                </label>
                <input
                  type="text"
                  value={branch}
                  onChange={(e) => setBranch(e.target.value)}
                  placeholder="main"
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-sky-500 focus:outline-none dark:border-white/15 dark:bg-slate-900 dark:text-slate-100"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 border-t border-slate-200/80 pt-3.5 sm:grid-cols-12 dark:border-white/10">
              <div className="sm:col-span-5">
                <label
                  htmlFor="updater-check-interval"
                  className="block text-[11px] font-medium text-slate-600 dark:text-slate-400"
                >
                  Background Check Schedule
                </label>
                <select
                  id="updater-check-interval"
                  value={checkIntervalMinutes}
                  onChange={(e) => {
                    const nextVal = Number(e.target.value);
                    setCheckIntervalMinutes(nextVal);
                    persistAutomationPref({ checkIntervalMinutes: nextVal });
                  }}
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-900 focus:border-sky-500 focus:outline-none dark:border-white/15 dark:bg-slate-900 dark:text-slate-100"
                >
                  {CHECK_INTERVAL_OPTIONS.map((opt) => (
                    <option key={opt.minutes} value={opt.minutes}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="sm:col-span-7 flex flex-col justify-center gap-2 pt-1 sm:pt-4">
                <label className="inline-flex items-center gap-2 text-slate-700 dark:text-slate-300 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={autoCheckOnStartup}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setAutoCheckOnStartup(next);
                      persistAutomationPref({ autoCheckOnStartup: next });
                    }}
                    className="h-3.5 w-3.5 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                  />
                  Check GitHub automatically when GlassShark starts
                </label>

                <label className="inline-flex items-start gap-2 text-slate-700 dark:text-slate-300 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={autoInstallUpdates}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setAutoInstallUpdates(next);
                      persistAutomationPref({ autoInstallUpdates: next });
                    }}
                    className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 text-sky-600 focus:ring-sky-500"
                  />
                  <span>
                    <span className="font-medium text-slate-900 dark:text-slate-100">
                      Prompt to install verified updates automatically
                    </span>
                    <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                      Notifies you when a release is ready so you can update &amp; restart now (with SHA-256 check) or delay until later
                    </span>
                  </span>
                </label>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="text-[11px] text-emerald-600 dark:text-emerald-400">
                {savedNotice ? 'Update preferences saved.' : ''}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="submit"
                  className="rounded-md border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-white/15 dark:text-slate-200 dark:hover:bg-white/10"
                >
                  Save Repo
                </button>
                <button
                  type="button"
                  onClick={handleCheckUpdates}
                  disabled={checking || installing}
                  className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-60"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${checking ? 'animate-spin' : ''}`} />
                  {checking ? 'Checking GitHub...' : 'Check for Updates'}
                </button>
              </div>
            </div>
          </form>

          {error && (
            <div className="flex items-start gap-2 rounded-lg border border-red-500/35 bg-red-500/10 px-3.5 py-2.5 text-red-700 dark:text-red-300">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Check Result Panel */}
          {result && result.ok && (
            <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4 space-y-3 dark:border-white/10 dark:bg-white/[0.03]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  {result.updateAvailable ? (
                    <Download className="h-4 w-4 text-sky-500" />
                  ) : (
                    <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                  )}
                  <span className="text-sm font-semibold">
                    {result.updateAvailable
                      ? `Update Ready: v${result.latestVersion}`
                      : result.hasRelease
                        ? `Up to Date (v${result.currentVersion})`
                        : 'Repository Connected'}
                  </span>
                  {checkedAt !== null && (
                    <span className="text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                      checked {new Date(checkedAt).toLocaleTimeString()}
                    </span>
                  )}
                </div>

                {result.publishedAt && (
                  <span className="font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                    Released {new Date(result.publishedAt).toLocaleDateString()}
                  </span>
                )}
              </div>

              {onItsWay && (
                <p className="leading-relaxed text-slate-700 dark:text-slate-200">
                  {onItsWay} is on its way. Its installer is not published yet, which usually takes about five minutes.
                </p>
              )}

              {result.message && (
                <p className="leading-relaxed text-slate-600 dark:text-slate-300">
                  {result.message}
                </p>
              )}

              {result.latestCommit && (
                <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                  <GitBranch className="h-3.5 w-3.5 shrink-0" />
                  <span className="font-mono">{result.branch}</span>
                  <span>·</span>
                  <span className="font-mono text-slate-700 dark:text-slate-200">
                    {result.latestCommit.sha}
                  </span>
                  <span className="truncate">{result.latestCommit.message}</span>
                </div>
              )}

              {result.releaseNotes && (
                <div className="max-h-36 overflow-y-auto rounded-md border border-slate-200/80 bg-white p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-slate-700 dark:border-white/10 dark:bg-slate-950/60 dark:text-slate-300">
                  {result.releaseNotes}
                </div>
              )}

              {result.updateAvailable && result.asset && (
                <div className="space-y-3 border-t border-slate-200/80 pt-3 dark:border-white/10">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-400">
                    <span className="font-mono">
                      {result.asset.name} ({formatBytes(result.asset.size)})
                    </span>
                    <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                      <ShieldCheck className="h-3.5 w-3.5" />
                      {result.asset.expectedSha256
                        ? 'SHA-256 verification enabled'
                        : 'HTTPS GitHub Release download'}
                    </span>
                  </div>

                  {progress && (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between font-mono text-[11px] tabular-nums">
                        <span>
                          {progress.phase === 'installing'
                            ? 'Applying update and restarting GlassShark...'
                            : progress.phase === 'extracting'
                              ? 'Extracting verified update package...'
                              : 'Downloading update from GitHub...'}
                        </span>
                        <span>{progress.percent}%</span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                        <div
                          className="h-full bg-sky-500 transition-all duration-150"
                          style={{ width: `${progress.percent}%` }}
                        />
                      </div>
                    </div>
                  )}

                  {desktopApi ? (
                    <button
                      type="button"
                      onClick={handleInstallUpdate}
                      disabled={installing}
                      className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-60"
                    >
                      <Download className="h-3.5 w-3.5" />
                      {installing
                        ? 'Installing Update...'
                        : `Download & Install v${result.latestVersion}`}
                    </button>
                  ) : (
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      One-click self-installation runs automatically inside the installed Windows 11 GlassShark desktop app.
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Concise Setup Summary & Install Path */}
          <div className="border-t border-slate-200 pt-4 text-[11px] leading-relaxed text-slate-500 dark:border-white/10 dark:text-slate-400 space-y-2">
            {installDir && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200/80 bg-slate-50/70 px-3 py-2 dark:border-white/10 dark:bg-white/[0.02]">
                <div className="min-w-0">
                  <span className="font-medium text-slate-700 dark:text-slate-300">
                    Active Install Folder:{' '}
                  </span>
                  <span className="font-mono break-all text-slate-600 dark:text-slate-400">
                    {installDir}
                  </span>
                </div>
                {lastUpdateLog && (
                  <button
                    type="button"
                    onClick={() => setShowUpdateLog((v) => !v)}
                    className="shrink-0 font-medium text-sky-600 hover:underline dark:text-sky-400"
                  >
                    {showUpdateLog ? 'Hide last update log' : 'View last update log'}
                  </button>
                )}
              </div>
            )}

            {showUpdateLog && lastUpdateLog && (
              <pre className="max-h-36 overflow-auto rounded-md border border-slate-200/80 bg-white p-2.5 font-mono text-[10px] leading-relaxed text-slate-700 dark:border-white/10 dark:bg-slate-950/70 dark:text-slate-300">
                {lastUpdateLog}
              </pre>
            )}

            <div className="font-semibold text-slate-700 dark:text-slate-200">
              How Automatic GitHub Updates Work
            </div>
            <p>
              GlassShark updates your exact active install folder silently in place from your GitHub Release{' '}
              <span className="font-mono">.zip</span> package, verifies the SHA-256 checksum, and automatically
              relaunches with no lingering Command Prompt. When GlassShark is started elevated (for example via
              Windows Task Scheduler), updates also apply and relaunch with no Windows UAC prompt.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
