import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  GitBranch,
  Info,
  Lock,
  Router,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { EeroNodeInfo, EeroStatus, UpdaterConfig } from '../types/desktop';
import { ThemeTokens } from '../types/theme';
import { formatRelativeTime } from '../utils/format';

export type RouterSyncProvider = 'none' | 'eero';

interface AboutModalProps {
  open: boolean;
  onClose: () => void;
  tokens: ThemeTokens;
  isWindowsDesktop: boolean;
  isAdmin: boolean;
  updateBadgeVersion: string | null;
  routerProvider: RouterSyncProvider;
  eeroStatus: EeroStatus | null;
  eeroNodes: EeroNodeInfo[];
  onOpenUpdates: () => void;
  onOpenRouterSync: () => void;
}

const FALLBACK_VERSION = '1.0.19';

function formatCheckInterval(minutes: number): string {
  if (minutes <= 0) return 'Manual only';
  if (minutes === 60) return 'Every 1 hour';
  if (minutes === 120) return 'Every 2 hours';
  if (minutes === 360) return 'Every 6 hours';
  if (minutes === 1440) return 'Every 24 hours';
  return `Every ${minutes} min`;
}

export const AboutModal: React.FC<AboutModalProps> = ({
  open,
  onClose,
  tokens,
  isWindowsDesktop,
  isAdmin,
  updateBadgeVersion,
  routerProvider,
  eeroStatus,
  eeroNodes,
  onOpenUpdates,
  onOpenRouterSync,
}) => {
  const [updaterCfg, setUpdaterCfg] = useState<UpdaterConfig | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open) return;
    setCopied(false);

    const api = window.glasssharkDesktop;
    if (api?.isDesktop) {
      api
        .getUpdaterConfig()
        .then((cfg) => setUpdaterCfg(cfg))
        .catch(() => {});
    } else {
      try {
        const storedInt = Number(localStorage.getItem('glassshark_update_interval_v1'));
        setUpdaterCfg({
          repo: localStorage.getItem('glassshark_github_repo_v1') || 'WelcomedRain/GlassShark',
          branch: localStorage.getItem('glassshark_github_branch_v1') || 'main',
          autoCheckOnStartup: true,
          checkIntervalMinutes: [0, 60, 120, 360, 1440].includes(storedInt) ? storedInt : 120,
          autoInstallUpdates:
            localStorage.getItem('glassshark_update_autoinstall_v1') === 'true',
          lastCheckedAt: null,
          currentVersion: FALLBACK_VERSION,
        });
      } catch {
        setUpdaterCfg(null);
      }
    }
  }, [open]);

  if (!open) return null;

  const currentVersion = updaterCfg?.currentVersion || FALLBACK_VERSION;
  const isAutoUpdateMode = Boolean(updaterCfg?.autoInstallUpdates);
  const checkIntervalMin =
    typeof updaterCfg?.checkIntervalMinutes === 'number'
      ? updaterCfg.checkIntervalMinutes
      : 120;
  const repoLabel = updaterCfg?.repo || 'Not configured';
  const branchLabel = updaterCfg?.branch || 'main';
  const installDir = updaterCfg?.installDir || '';

  const routerSummary =
    eeroStatus?.connected
      ? `eero Mesh · Connected${eeroStatus.networkName ? ` (${eeroStatus.networkName})` : ''}${
          eeroNodes.length > 0 ? ` · ${eeroNodes.length} nodes` : ''
        }`
      : routerProvider === 'eero'
        ? 'eero Mesh · Not signed in'
        : 'Standard LAN Discovery (Any Router)';

  const handleCopyDiagnostics = async () => {
    const lines = [
      `GlassShark v${currentVersion}`,
      `Environment: ${isWindowsDesktop ? 'Windows 11 Desktop App' : 'Web Preview'}`,
      `Privileges: ${isWindowsDesktop ? (isAdmin ? 'Administrator' : 'Standard User') : 'Browser Sandbox'}`,
      `Update Mode: ${isAutoUpdateMode ? 'Automatic' : 'Manual'} (${formatCheckInterval(checkIntervalMin)})`,
      `Update Status: ${updateBadgeVersion ? `v${updateBadgeVersion} available` : 'Up to date'}`,
      `GitHub Repository: ${repoLabel} (branch: ${branchLabel})`,
      `Router Sync: ${routerSummary}`,
      installDir ? `Install Folder: ${installDir}` : null,
    ].filter(Boolean);

    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard unavailable
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="About GlassShark"
    >
      <div
        className={`w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-xl border shadow-2xl ${tokens.surface}`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className={`flex items-center justify-between border-b ${tokens.border} px-6 py-4`}>
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-sky-500/30 bg-sky-500/10 text-sky-600 dark:text-sky-400">
              <Info className="h-4.5 w-4.5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-semibold tracking-tight">GlassShark</h2>
                <span className="font-mono text-xs font-medium tabular-nums text-sky-600 dark:text-sky-400">
                  v{currentVersion}
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Real-Time Network Monitor, LAN Topology &amp; Windows 11 Host Firewall
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-white"
            aria-label="Close About GlassShark"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className={`divide-y ${tokens.divider} px-6 py-2 text-xs`}>
          {/* Section 1: Version & Updates */}
          <div className="py-4 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-800 dark:text-slate-100">
                Version &amp; Updates
              </span>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenUpdates();
                }}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-sky-600 hover:underline dark:text-sky-400"
              >
                <Download className="h-3.5 w-3.5" />
                {updateBadgeVersion ? `Install v${updateBadgeVersion}` : 'Check for Updates'}
              </button>
            </div>

            <dl className="grid grid-cols-1 gap-y-2 sm:grid-cols-2 sm:gap-x-6">
              <div>
                <dt className="text-[11px] text-slate-500 dark:text-slate-400">Installed Build</dt>
                <dd className="mt-0.5 font-mono font-medium tabular-nums text-slate-900 dark:text-slate-100">
                  v{currentVersion}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] text-slate-500 dark:text-slate-400">Update Status</dt>
                <dd
                  className={`mt-0.5 font-medium ${
                    updateBadgeVersion
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-slate-900 dark:text-slate-100'
                  }`}
                >
                  {updateBadgeVersion
                    ? `Update v${updateBadgeVersion} ready`
                    : 'Up to date'}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] text-slate-500 dark:text-slate-400">Update Mode</dt>
                <dd className="mt-0.5 text-slate-900 dark:text-slate-100">
                  {isAutoUpdateMode ? 'Automatic' : 'Manual'} ·{' '}
                  <span className="text-slate-500 dark:text-slate-400">
                    {formatCheckInterval(checkIntervalMin)}
                  </span>
                </dd>
              </div>
              <div>
                <dt className="text-[11px] text-slate-500 dark:text-slate-400">Last Checked</dt>
                <dd className="mt-0.5 font-mono tabular-nums text-slate-700 dark:text-slate-300">
                  {updaterCfg?.lastCheckedAt
                    ? formatRelativeTime(updaterCfg.lastCheckedAt)
                    : 'Not checked yet'}
                </dd>
              </div>
            </dl>
          </div>

          {/* Section 2: GitHub Release Source */}
          <div className="py-4 space-y-2.5">
            <div className="flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-100">
              <GitBranch className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400" />
              GitHub Release Channel
            </div>

            <dl className="grid grid-cols-1 gap-y-2 sm:grid-cols-2 sm:gap-x-6">
              <div>
                <dt className="text-[11px] text-slate-500 dark:text-slate-400">Repository</dt>
                <dd className="mt-0.5 font-mono text-slate-900 dark:text-slate-100 break-all">
                  {repoLabel}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] text-slate-500 dark:text-slate-400">Tracked Branch</dt>
                <dd className="mt-0.5 font-mono text-slate-900 dark:text-slate-100">
                  {branchLabel}
                </dd>
              </div>
              <div className="sm:col-span-2">
                <dt className="text-[11px] text-slate-500 dark:text-slate-400">
                  Package Verification
                </dt>
                <dd className="mt-0.5 text-slate-700 dark:text-slate-300">
                  HTTPS GitHub Releases with SHA-256 checksum validation and silent in-place updates
                </dd>
              </div>
              {installDir && (
                <div className="sm:col-span-2">
                  <dt className="text-[11px] text-slate-500 dark:text-slate-400">
                    Active Install Folder
                  </dt>
                  <dd className="mt-0.5 font-mono text-[11px] text-slate-700 dark:text-slate-300 break-all">
                    {installDir}
                  </dd>
                </div>
              )}
            </dl>
          </div>

          {/* Section 3: Environment & Integrations */}
          <div className="py-4 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-800 dark:text-slate-100">
                System &amp; Integrations
              </span>
              {routerProvider === 'eero' && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenRouterSync();
                  }}
                  className="inline-flex items-center gap-1 text-xs font-medium text-sky-600 hover:underline dark:text-sky-400"
                >
                  <Router className="h-3.5 w-3.5" />
                  Manage Router Sync
                </button>
              )}
            </div>

            <dl className="grid grid-cols-1 gap-y-2 sm:grid-cols-2 sm:gap-x-6">
              <div>
                <dt className="text-[11px] text-slate-500 dark:text-slate-400">Runtime</dt>
                <dd className="mt-0.5 text-slate-900 dark:text-slate-100">
                  {isWindowsDesktop ? 'Windows 11 Desktop App' : 'Browser Preview'}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] text-slate-500 dark:text-slate-400">
                  Firewall Enforcement
                </dt>
                <dd className="mt-0.5 inline-flex items-center gap-1.5 text-slate-900 dark:text-slate-100">
                  <ShieldCheck
                    className={`h-3.5 w-3.5 ${
                      isWindowsDesktop && isAdmin
                        ? 'text-emerald-500'
                        : 'text-slate-400'
                    }`}
                  />
                  {isWindowsDesktop
                    ? isAdmin
                      ? 'Windows Defender Firewall (Elevated)'
                      : 'Standard User (Elevation needed to edit rules)'
                    : 'Simulated Preview'}
                </dd>
              </div>
              <div className="sm:col-span-2">
                <dt className="text-[11px] text-slate-500 dark:text-slate-400">
                  Router Integration
                </dt>
                <dd className="mt-0.5 text-slate-900 dark:text-slate-100">{routerSummary}</dd>
              </div>
              <div className="sm:col-span-2">
                <dt className="text-[11px] text-slate-500 dark:text-slate-400">
                  Privacy &amp; Local Storage
                </dt>
                <dd className="mt-0.5 flex items-start gap-1.5 text-slate-600 dark:text-slate-300 leading-relaxed">
                  <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
                  <span>
                    All traffic telemetry, device labels, alerts, and firewall rules remain locally
                    on this PC. Optional router session tokens are encrypted with Windows DPAPI and
                    never sent to third-party servers.
                  </span>
                </dd>
              </div>
            </dl>
          </div>
        </div>

        {/* Footer */}
        <div
          className={`flex flex-wrap items-center justify-between gap-2 border-t ${tokens.border} px-6 py-3.5`}
        >
          <button
            type="button"
            onClick={handleCopyDiagnostics}
            className={`inline-flex items-center gap-1.5 rounded-md border ${tokens.border} px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/10`}
          >
            {copied ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-500" />
                Copied Summary
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" />
                Copy Info
              </>
            )}
          </button>

          <button
            type="button"
            onClick={onClose}
            className="rounded-md bg-slate-900 px-4 py-1.5 text-xs font-medium text-white hover:bg-slate-800 dark:bg-sky-600 dark:hover:bg-sky-500"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
