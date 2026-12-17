import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Monitor, Pin, Power, ShieldCheck, X } from 'lucide-react';
import type { DesktopIntegrationStatus } from '../types/desktop';

const EMPTY_STATUS: DesktopIntegrationStatus = {
  hasDesktopShortcut: false,
  startWithWindows: false,
  desktopShortcutPath: '',
  isPackaged: true,
  isAdmin: false,
  elevatedStartupSupported: false,
  elevatedStartup: false,
  elevatedStartupTaskName: 'GlassShark',
  elevatedStartupTaskCommand: null,
  elevatedStartupPathMatches: false,
  executablePath: '',
};

interface DesktopSetupModalProps {
  open: boolean;
  isFirstLaunch?: boolean;
  onClose: () => void;
}

export const DesktopSetupModal: React.FC<DesktopSetupModalProps> = ({
  open,
  isFirstLaunch = false,
  onClose,
}) => {
  const desktopApi =
    typeof window !== 'undefined' && window.glasssharkDesktop?.isDesktop
      ? window.glasssharkDesktop
      : null;

  const [status, setStatus] = useState<DesktopIntegrationStatus | null>(null);
  const [creatingShortcut, setCreatingShortcut] = useState(false);
  const [togglingStartup, setTogglingStartup] = useState(false);
  const [togglingElevated, setTogglingElevated] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (!open || !desktopApi?.getDesktopIntegrationStatus) return;
    setFeedback(null);
    desktopApi
      .getDesktopIntegrationStatus()
      .then((res) => setStatus(res))
      .catch(() => {});
  }, [open, desktopApi]);

  if (!open) return null;

  const handleCreateShortcut = async () => {
    if (!desktopApi?.createDesktopShortcut) return;
    setCreatingShortcut(true);
    setFeedback(null);
    try {
      const res = await desktopApi.createDesktopShortcut();
      if (res.ok) {
        setStatus((prev) => ({
          ...(prev || EMPTY_STATUS),
          hasDesktopShortcut: true,
          desktopShortcutPath: res.path || prev?.desktopShortcutPath || '',
        }));
        setFeedback({ tone: 'success', text: 'GlassShark shortcut added to your Desktop!' });
      } else {
        setFeedback({
          tone: 'error',
          text: res.error || 'Could not create the Desktop shortcut.',
        });
      }
    } catch (err) {
      setFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Could not create the Desktop shortcut.',
      });
    } finally {
      setCreatingShortcut(false);
    }
  };

  const handleToggleStartup = async (nextEnabled: boolean) => {
    if (!desktopApi?.setStartWithWindows) return;
    setTogglingStartup(true);
    setFeedback(null);
    try {
      const res = await desktopApi.setStartWithWindows(nextEnabled);
      if (res.ok) {
        // Turning this on clears the elevated task, so re-read rather than
        // patching one field and leaving the panel showing both as on.
        const fresh = await desktopApi.getDesktopIntegrationStatus?.().catch(() => null);
        setStatus((prev) =>
          fresh || { ...(prev || EMPTY_STATUS), startWithWindows: res.startWithWindows }
        );
        setFeedback({
          tone: 'success',
          text: res.startWithWindows
            ? 'GlassShark will launch when you sign in. It will start without Administrator rights, so per-app traffic will be estimated rather than measured.'
            : 'Removed GlassShark from Windows startup.',
        });
      } else {
        setFeedback({
          tone: 'error',
          text: res.error || 'Could not update Windows startup setting.',
        });
      }
    } catch (err) {
      setFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Could not update Windows startup setting.',
      });
    } finally {
      setTogglingStartup(false);
    }
  };

  const handleToggleElevatedStartup = async (nextEnabled: boolean) => {
    if (!desktopApi?.setElevatedStartup) return;
    setTogglingElevated(true);
    setFeedback(null);
    try {
      const res = await desktopApi.setElevatedStartup(nextEnabled);
      const fresh = await desktopApi.getDesktopIntegrationStatus?.().catch(() => null);
      if (fresh) setStatus(fresh);
      if (res.ok) {
        setFeedback({
          tone: 'success',
          text: res.enabled
            ? 'GlassShark will start with Administrator rights when you sign in, with no prompt. Per-app traffic will be measured from the start.'
            : 'Removed the elevated startup task.',
        });
      } else {
        setFeedback({
          tone: 'error',
          text: res.error || 'Could not update the elevated startup task.',
        });
      }
    } catch (err) {
      setFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Could not update the elevated startup task.',
      });
    } finally {
      setTogglingElevated(false);
    }
  };

  const handleRelaunchAsAdmin = async () => {
    if (!desktopApi?.relaunchAsAdmin) return;
    try {
      await desktopApi.relaunchAsAdmin();
    } catch (err) {
      setFeedback({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Could not relaunch as Administrator.',
      });
    }
  };

  const elevatedSupported = Boolean(status?.elevatedStartupSupported);
  const isAdmin = Boolean(status?.isAdmin);
  const elevatedOn = Boolean(status?.elevatedStartup);
  const stalePath = elevatedOn && !status?.elevatedStartupPathMatches;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="Desktop Shortcut and Taskbar Setup"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-xl border border-slate-200 bg-white text-slate-900 shadow-2xl dark:border-white/15 dark:bg-[#0D1322] dark:text-slate-100 overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-4 dark:border-white/10">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-sky-500/15 text-sky-600 dark:text-sky-400">
              <Monitor className="h-4 w-4" />
            </span>
            <div>
              <h2 className="text-sm font-semibold">
                {isFirstLaunch ? 'Welcome to GlassShark' : 'Desktop Shortcut & Startup'}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Quick Windows 11 shortcuts for easy access
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-slate-200"
            aria-label="Close setup dialog"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-3.5">
          {/* 1. Desktop Shortcut */}
          <div className="flex items-center justify-between gap-4 rounded-lg border border-slate-200 bg-slate-50/80 p-3.5 dark:border-white/10 dark:bg-white/[0.03]">
            <div className="min-w-0">
              <div className="text-xs font-semibold">Desktop Shortcut</div>
              <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                Places a <span className="font-mono">GlassShark</span> shortcut directly on your Windows Desktop.
              </p>
            </div>
            {status?.hasDesktopShortcut ? (
              <span className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                <CheckCircle2 className="h-3.5 w-3.5" />
                On Desktop
              </span>
            ) : (
              <button
                type="button"
                onClick={handleCreateShortcut}
                disabled={creatingShortcut || !desktopApi}
                className="shrink-0 rounded-md bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
              >
                {creatingShortcut ? 'Adding...' : 'Add to Desktop'}
              </button>
            )}
          </div>

          {/* 2. Pin to Taskbar (Honest Windows 11 1-Step Tip) */}
          <div className="flex items-start gap-3 rounded-lg border border-slate-200 bg-slate-50/80 p-3.5 dark:border-white/10 dark:bg-white/[0.03]">
            <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-sky-500/12 text-sky-600 dark:text-sky-400">
              <Pin className="h-3.5 w-3.5" />
            </span>
            <div className="min-w-0">
              <div className="text-xs font-semibold">Pin to Windows Taskbar</div>
              <p className="mt-0.5 text-[11px] leading-relaxed text-slate-600 dark:text-slate-300">
                Windows 11 restricts apps from pinning themselves automatically. To pin GlassShark right now,{' '}
                <strong className="font-semibold text-slate-900 dark:text-slate-100">
                  right-click the GlassShark icon on your taskbar
                </strong>{' '}
                and choose{' '}
                <strong className="font-semibold text-slate-900 dark:text-slate-100">
                  Pin to taskbar
                </strong>
                .
              </p>
            </div>
          </div>

          {/* 3. Start with Windows */}
          <div className="flex items-center justify-between gap-4 rounded-lg border border-slate-200 bg-slate-50/80 p-3.5 dark:border-white/10 dark:bg-white/[0.03]">
            <div className="flex items-start gap-2.5 min-w-0">
              <Power className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
              <div className="min-w-0">
                <div className="text-xs font-semibold">Start with Windows</div>
                <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                  Automatically launch GlassShark when you sign in so monitoring stays active.
                </p>
              </div>
            </div>
            <label className="inline-flex shrink-0 items-center gap-2 cursor-pointer text-xs font-medium">
              <input
                type="checkbox"
                checked={Boolean(status?.startWithWindows)}
                disabled={togglingStartup || !desktopApi}
                onChange={(e) => handleToggleStartup(e.target.checked)}
                className="h-4 w-4 accent-sky-600 rounded"
              />
              <span>{status?.startWithWindows ? 'On' : 'Off'}</span>
            </label>
          </div>

          {/* 4. Start with Windows as Administrator (Scheduled Task) */}
          {elevatedSupported && (
            <div className="rounded-lg border border-slate-200 bg-slate-50/80 p-3.5 dark:border-white/10 dark:bg-white/[0.03]">
              <div className="flex items-center justify-between gap-4">
                <div className="flex items-start gap-2.5 min-w-0">
                  <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold">Start with Windows as Administrator</div>
                    <p className="mt-0.5 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                      Measuring per-app bytes needs Administrator, and Windows will not grant that
                      to an ordinary startup entry without prompting you every sign-in. This
                      registers a Task Scheduler entry named{' '}
                      <span className="font-mono">{status?.elevatedStartupTaskName}</span> instead,
                      which starts GlassShark elevated with no prompt.
                    </p>
                  </div>
                </div>
                <label
                  className={`inline-flex shrink-0 items-center gap-2 text-xs font-medium ${
                    isAdmin ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={elevatedOn}
                    disabled={togglingElevated || !desktopApi || !isAdmin}
                    onChange={(e) => handleToggleElevatedStartup(e.target.checked)}
                    className="h-4 w-4 accent-sky-600 rounded"
                  />
                  <span>{elevatedOn ? 'On' : 'Off'}</span>
                </label>
              </div>

              {!isAdmin && (
                <div className="mt-2.5 flex items-center justify-between gap-3 rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-2">
                  <span className="text-[11px] text-amber-700 dark:text-amber-300">
                    GlassShark is not running as Administrator, so it cannot change this.
                  </span>
                  <button
                    type="button"
                    onClick={handleRelaunchAsAdmin}
                    className="shrink-0 rounded-md bg-amber-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-amber-500"
                  >
                    Relaunch as Administrator
                  </button>
                </div>
              )}

              {stalePath && (
                <div className="mt-2.5 flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-2">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                  <div className="min-w-0 text-[11px] text-amber-700 dark:text-amber-300">
                    The startup task launches a different copy of GlassShark:{' '}
                    <span className="font-mono break-all">{status?.elevatedStartupTaskCommand}</span>
                    . Turn this off and on again to point it at the copy you are running.
                  </div>
                </div>
              )}

              {elevatedOn && !stalePath && (
                <p className="mt-2.5 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                  GlassShark then runs with full privileges from sign-in onward. Anything able to
                  overwrite{' '}
                  <span className="font-mono break-all">{status?.executablePath}</span> would inherit
                  those privileges, so keep that folder to accounts you trust.
                </p>
              )}
            </div>
          )}

          {feedback && (
            <div
              className={`rounded-lg border px-3 py-2 text-xs ${
                feedback.tone === 'success'
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : 'border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300'
              }`}
            >
              {feedback.text}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-3 border-t border-slate-200 bg-slate-50/70 px-5 py-3 dark:border-white/10 dark:bg-white/[0.02]">
          <span className="text-[11px] text-slate-500 dark:text-slate-400">
            You can reopen this anytime in Settings.
          </span>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-slate-900 px-4 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-sky-600 dark:hover:bg-sky-500"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
