import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  KeyRound,
  Lock,
  LogOut,
  Mail,
  RefreshCw,
  Router,
  ShieldCheck,
  Wifi,
  X,
} from 'lucide-react';
import type { EeroNodeInfo, EeroStatus, EeroSyncResult } from '../types/desktop';
import { ThemeTokens } from '../types/theme';
import { formatRelativeTime } from '../utils/format';

interface EeroConnectModalProps {
  open: boolean;
  tokens: ThemeTokens;
  isWindowsDesktop?: boolean;
  eeroStatus: EeroStatus | null;
  eeroNodes: EeroNodeInfo[];
  eeroSyncing: boolean;
  eeroError: string | null;
  onClose: () => void;
  onStartLogin: (identifier: string) => Promise<EeroSyncResult>;
  onVerifyLogin: (code: string) => Promise<EeroSyncResult>;
  onSyncNow: () => Promise<EeroSyncResult>;
  onDisconnect: () => Promise<void>;
  onClearError: () => void;
}

export const EeroConnectModal: React.FC<EeroConnectModalProps> = ({
  open,
  tokens,
  isWindowsDesktop = false,
  eeroStatus,
  eeroNodes,
  eeroSyncing,
  eeroError,
  onClose,
  onStartLogin,
  onVerifyLogin,
  onSyncNow,
  onDisconnect,
  onClearError,
}) => {
  const [step, setStep] = useState<'identifier' | 'verify'>('identifier');
  const [identifier, setIdentifier] = useState(eeroStatus?.identifier || '');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setLocalError(null);
    setInfoMessage(null);
    if (eeroStatus?.identifier && !identifier) {
      setIdentifier(eeroStatus.identifier);
    }
    if (eeroStatus?.pendingVerification && !eeroStatus.connected) {
      setStep('verify');
    } else if (!eeroStatus?.connected) {
      setStep('identifier');
    }
  }, [open, eeroStatus?.connected, eeroStatus?.pendingVerification, eeroStatus?.identifier]);

  if (!open) return null;

  const isConnected = Boolean(eeroStatus?.connected);
  const activeError = localError || eeroError;

  const handleRequestCode = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = identifier.trim();
    if (!trimmed) {
      setLocalError('Enter the email address or phone number on your eero account.');
      return;
    }
    setBusy(true);
    setLocalError(null);
    setInfoMessage(null);
    onClearError();
    try {
      const res = await onStartLogin(trimmed);
      if (res.ok) {
        setStep('verify');
        setInfoMessage(
          res.message || `Verification code sent to ${trimmed}. Check your inbox or SMS.`
        );
      } else {
        setLocalError(res.error || 'Could not request an eero verification code.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyCode = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = code.trim();
    if (!trimmed) {
      setLocalError('Enter the verification code from eero.');
      return;
    }
    setBusy(true);
    setLocalError(null);
    setInfoMessage(null);
    onClearError();
    try {
      const res = await onVerifyLogin(trimmed);
      if (res.ok) {
        setCode('');
        setInfoMessage('Connected to eero and synced your device list.');
      } else {
        setLocalError(res.error || 'Verification code was not accepted.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = async () => {
    setBusy(true);
    setLocalError(null);
    setInfoMessage(null);
    try {
      await onDisconnect();
      setStep('identifier');
      setCode('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className={`w-full max-w-lg rounded-xl border shadow-2xl ${tokens.surface} overflow-hidden`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className={`flex items-center justify-between border-b ${tokens.border} px-5 py-4`}>
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-sky-500/30 bg-sky-500/10 text-sky-500">
              <Router className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold">eero Mesh Router Sync</h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Import device nicknames, Wired/Wi-Fi bands, mesh node locations &amp; usage
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-slate-200"
            aria-label="Close eero sync dialog"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4">
          {!isWindowsDesktop ? (
            <div className={`rounded-lg border ${tokens.border} ${tokens.surfaceSubtle} p-4 text-xs leading-relaxed text-slate-600 dark:text-slate-300 space-y-2`}>
              <div className="font-semibold text-slate-900 dark:text-slate-100">
                Available in the GlassShark Windows Desktop App
              </div>
              <p>
                eero Cloud sign-in runs inside the Windows desktop process so your session token stays encrypted locally via Windows DPAPI and is never exposed to a browser tab.
              </p>
            </div>
          ) : isConnected ? (
            <>
              {/* Connected Network Summary */}
              <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/[0.07] p-3.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-semibold text-emerald-700 dark:text-emerald-300">
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                    <span>
                      Connected{eeroStatus?.networkName ? ` · ${eeroStatus.networkName}` : ''}
                    </span>
                  </div>
                  <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                    {eeroStatus?.lastSyncedAt
                      ? `Synced ${formatRelativeTime(eeroStatus.lastSyncedAt)}`
                      : 'Ready'}
                  </span>
                </div>
                <div className="mt-1.5 text-[11px] text-slate-600 dark:text-slate-300">
                  Account: <span className="font-mono">{eeroStatus?.identifier || 'Signed in'}</span>
                  {' · '}
                  <span className="font-mono tabular-nums">{eeroStatus?.deviceCount || 0}</span>{' '}
                  active clients reported by eero
                </div>
              </div>

              {/* eero Mesh Nodes List */}
              {eeroNodes.length > 0 && (
                <div className="space-y-2">
                  <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    eero Mesh Nodes ({eeroNodes.length})
                  </div>
                  <div className={`divide-y ${tokens.divider} rounded-lg border ${tokens.border}`}>
                    {eeroNodes.map((node) => (
                      <div
                        key={node.id}
                        className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <Wifi className="h-3.5 w-3.5 shrink-0 text-sky-500" />
                          <div className="min-w-0">
                            <div className="font-medium truncate">
                              {node.location}
                              {node.isGateway && (
                                <span className="ml-1.5 text-[10px] font-normal text-sky-600 dark:text-sky-400">
                                  · Gateway
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                              {node.model}
                              {node.ip ? ` · ${node.ip}` : ''}
                            </div>
                          </div>
                        </div>
                        <div className="text-right font-mono text-[11px] tabular-nums text-slate-600 dark:text-slate-300 shrink-0">
                          {node.connectedClientsCount} clients
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {activeError && (
                <div className="flex items-start gap-2 rounded-lg border border-red-500/35 bg-red-500/[0.07] p-3 text-xs text-red-700 dark:text-red-300">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{activeError}</span>
                </div>
              )}

              {infoMessage && (
                <div className="rounded-lg border border-sky-500/30 bg-sky-500/[0.07] p-3 text-xs text-sky-800 dark:text-sky-300">
                  {infoMessage}
                </div>
              )}

              <div className="flex items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleDisconnect}
                  disabled={busy || eeroSyncing}
                  className="inline-flex items-center gap-1.5 rounded-md border border-red-500/40 px-3 py-1.5 text-xs font-medium text-red-600 hover:bg-red-500/10 disabled:opacity-50 dark:text-red-400"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  Disconnect
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setLocalError(null);
                    setInfoMessage(null);
                    onSyncNow();
                  }}
                  disabled={busy || eeroSyncing}
                  className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-60 dark:bg-sky-600 dark:hover:bg-sky-500"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${eeroSyncing ? 'animate-spin' : ''}`} />
                  {eeroSyncing ? 'Syncing...' : 'Sync Now'}
                </button>
              </div>
            </>
          ) : (
            <>
              <div className={`rounded-lg border ${tokens.border} ${tokens.surfaceSubtle} p-3 text-[11px] leading-relaxed text-slate-600 dark:text-slate-300 space-y-1.5`}>
                <div className="flex items-center gap-1.5 font-medium text-slate-800 dark:text-slate-100">
                  <ShieldCheck className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
                  Read-only local sync using your direct eero email login
                </div>
                <p>
                  GlassShark signs in directly to eero&apos;s API (<span className="font-mono">api-user.e2ro.com</span>) with a one-time email verification code. It only reads your device names, Wired/Wi-Fi bands, which eero node each device uses, and usage stats—it never changes router settings.
                </p>
                <div className="flex items-center gap-1.5 text-[10.5px] text-slate-500 dark:text-slate-400">
                  <Lock className="h-3 w-3 shrink-0" />
                  {eeroStatus?.encryptionAvailable !== false
                    ? 'Session token is encrypted on this PC with Windows DPAPI.'
                    : 'Session is kept in memory only for this run (not saved to disk).'}
                </div>
              </div>

              {activeError && (
                <div className="flex items-start gap-2 rounded-lg border border-red-500/35 bg-red-500/[0.07] p-3 text-xs text-red-700 dark:text-red-300">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{activeError}</span>
                </div>
              )}

              {infoMessage && (
                <div className="rounded-lg border border-sky-500/30 bg-sky-500/[0.07] p-3 text-xs text-sky-800 dark:text-sky-300">
                  {infoMessage}
                </div>
              )}

              {step === 'identifier' ? (
                <form onSubmit={handleRequestCode} className="space-y-3">
                  <div>
                    <label
                      htmlFor="eero-identifier"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-200"
                    >
                      eero Account Email or Phone
                    </label>
                    <div className="relative mt-1.5">
                      <Mail className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                      <input
                        id="eero-identifier"
                        type="text"
                        value={identifier}
                        onChange={(e) => setIdentifier(e.target.value)}
                        placeholder="you@example.com"
                        autoComplete="email"
                        className={`w-full rounded-md border py-2 pl-9 pr-3 text-xs focus:border-sky-500 focus:outline-none ${tokens.inputBg}`}
                        autoFocus
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={onClose}
                      className={`rounded-md border ${tokens.border} px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-white/5`}
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={busy}
                      className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-60 dark:bg-sky-600 dark:hover:bg-sky-500"
                    >
                      <Mail className="h-3.5 w-3.5" />
                      {busy ? 'Sending Code...' : 'Send Verification Code'}
                    </button>
                  </div>
                </form>
              ) : (
                <form onSubmit={handleVerifyCode} className="space-y-3">
                  <div>
                    <label
                      htmlFor="eero-verify-code"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-200"
                    >
                      Verification Code from eero
                    </label>
                    <div className="relative mt-1.5">
                      <KeyRound className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                      <input
                        id="eero-verify-code"
                        type="text"
                        inputMode="numeric"
                        value={code}
                        onChange={(e) => setCode(e.target.value)}
                        placeholder="Enter 6-digit code"
                        className={`w-full rounded-md border py-2 pl-9 pr-3 font-mono text-xs tracking-wider focus:border-sky-500 focus:outline-none ${tokens.inputBg}`}
                        autoFocus
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setStep('identifier');
                        setCode('');
                        setLocalError(null);
                      }}
                      className="text-xs font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
                    >
                      Use a different email
                    </button>
                    <button
                      type="submit"
                      disabled={busy}
                      className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-60 dark:bg-sky-600 dark:hover:bg-sky-500"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      {busy ? 'Verifying & Syncing...' : 'Verify & Sync eero'}
                    </button>
                  </div>
                </form>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
