import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Clock,
  Download,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { UpdateProgress, UpdateStatusEvent } from '../types/desktop';
import { formatBytes } from '../utils/format';

interface UpdatePromptModalProps {
  prompt: UpdateStatusEvent | null;
  onDelay: () => void;
  onInstallStarted?: (version: string) => void;
  onInstallFailed?: () => void;
}

export const UpdatePromptModal: React.FC<UpdatePromptModalProps> = ({
  prompt,
  onDelay,
  onInstallStarted,
  onInstallFailed,
}) => {
  const [installing, setInstalling] = useState(false);
  const [progress, setProgress] = useState<UpdateProgress | null>(null);
  const [error, setError] = useState<string | null>(null);

  const desktopApi =
    typeof window !== 'undefined' && window.glasssharkDesktop?.isDesktop
      ? window.glasssharkDesktop
      : null;

  useEffect(() => {
    setInstalling(false);
    setProgress(null);
    setError(null);
  }, [prompt?.latestVersion]);

  useEffect(() => {
    if (!desktopApi || !prompt) return;
    return desktopApi.onUpdateProgress((p) => {
      setProgress(p);
    });
  }, [desktopApi, prompt]);

  if (!prompt || !prompt.latestVersion || !prompt.asset) return null;

  const { latestVersion, currentVersion, releaseNotes, publishedAt, asset } = prompt;

  const handleInstallNow = async () => {
    if (!desktopApi || installing) return;
    setError(null);
    setInstalling(true);
    setProgress({
      phase: 'downloading',
      percent: 0,
      receivedBytes: 0,
      totalBytes: asset.size,
    });
    onInstallStarted?.(latestVersion);
    try {
      const res = await desktopApi.downloadAndInstallUpdate({
        downloadUrl: asset.downloadUrl,
        assetName: asset.name,
        expectedSha256: asset.expectedSha256,
      });
      if (!res.ok) {
        setError(res.error || 'Update installation failed.');
        setInstalling(false);
        onInstallFailed?.();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to download or install update.');
      setInstalling(false);
      onInstallFailed?.();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-sm"
      onClick={installing ? undefined : onDelay}
      role="dialog"
      aria-modal="true"
      aria-label="GlassShark Update Available"
    >
      <div
        className="w-full max-w-lg overflow-hidden rounded-xl border border-slate-200 bg-white text-slate-900 shadow-2xl dark:border-white/10 dark:bg-[#0E131D] dark:text-slate-100"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4 dark:border-white/10">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-sky-500/15 text-sky-600 dark:text-sky-400">
              <Download className="h-4 w-4" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold tracking-tight">
                  GlassShark Update Available
                </h2>
                <span className="rounded-full bg-sky-500/15 px-2 py-0.5 font-mono text-[11px] font-semibold text-sky-700 tabular-nums dark:text-sky-300">
                  {currentVersion ? `v${currentVersion} → ` : ''}v{latestVersion}
                </span>
              </div>
              <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                {publishedAt
                  ? `Released ${new Date(publishedAt).toLocaleDateString()} · `
                  : ''}
                {asset.name} ({formatBytes(asset.size)})
              </p>
            </div>
          </div>

          {!installing && (
            <button
              type="button"
              onClick={onDelay}
              className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-white"
              aria-label="Delay update"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        {/* Body */}
        <div className="space-y-4 p-5 text-xs">
          <div className="flex items-start gap-2.5 rounded-lg border border-sky-500/25 bg-sky-500/[0.07] px-3.5 py-2.5 text-slate-700 dark:text-slate-200">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-sky-600 dark:text-sky-400" />
            <p className="leading-relaxed">
              Continuing will download and verify this update (SHA-256),{' '}
              <span className="font-semibold">briefly close GlassShark</span>, and restart it
              automatically once installed. You can also delay and install later from the header.
            </p>
          </div>

          {releaseNotes && (
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                What&apos;s New in v{latestVersion}
              </div>
              <div className="max-h-44 overflow-y-auto rounded-lg border border-slate-200/80 bg-slate-50/80 p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-slate-700 dark:border-white/10 dark:bg-slate-950/60 dark:text-slate-300">
                {releaseNotes}
              </div>
            </div>
          )}

          {error && (
            <div className="flex items-start gap-2 rounded-lg border border-red-500/35 bg-red-500/10 px-3.5 py-2.5 text-red-700 dark:text-red-300">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {installing && progress && (
            <div className="space-y-1.5 rounded-lg border border-slate-200/80 bg-slate-50 p-3 dark:border-white/10 dark:bg-white/[0.03]">
              <div className="flex items-center justify-between font-mono text-[11px] tabular-nums">
                <span className="font-medium text-slate-700 dark:text-slate-200">
                  {progress.phase === 'installing'
                    ? 'Applying update and restarting GlassShark...'
                    : progress.phase === 'extracting'
                      ? 'Verifying SHA-256 & extracting package...'
                      : 'Downloading update from GitHub...'}
                </span>
                <span className="font-semibold text-sky-600 dark:text-sky-400">
                  {progress.percent}%
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                <div
                  className="h-full bg-sky-500 transition-all duration-150"
                  style={{ width: `${progress.percent}%` }}
                />
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2.5 border-t border-slate-200 bg-slate-50/70 px-5 py-3.5 dark:border-white/10 dark:bg-white/[0.02]">
          <button
            type="button"
            onClick={onDelay}
            disabled={installing}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-white/15 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-white/10"
          >
            <Clock className="h-3.5 w-3.5" />
            Delay (Later)
          </button>
          <button
            type="button"
            onClick={handleInstallNow}
            disabled={installing}
            className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-70"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${installing ? 'animate-spin' : ''}`} />
            {installing ? 'Updating & Restarting...' : 'Update & Restart Now'}
          </button>
        </div>
      </div>
    </div>
  );
};
