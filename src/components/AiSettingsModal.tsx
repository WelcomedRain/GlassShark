import React, { useEffect, useState } from 'react';
import { CheckCircle2, KeyRound, Lock, ShieldCheck, Sparkles, Trash2, X } from 'lucide-react';
import type { AiAnalystConfig, AiProviderId } from '../types/desktop';

interface AiSettingsModalProps {
  open: boolean;
  onClose: () => void;
  onConfigSaved?: (cfg: AiAnalystConfig) => void;
}

const PROVIDER_META: {
  id: AiProviderId;
  name: string;
  tagline: string;
  models: string[];
  placeholder: string;
}[] = [
  {
    id: 'gemini',
    name: 'Google Gemini',
    tagline: 'Fast & generous free tier',
    models: ['gemini-2.5-flash', 'gemini-2.5-pro'],
    placeholder: 'AIzaSy...',
  },
  {
    id: 'openai',
    name: 'OpenAI',
    tagline: 'GPT-4o mini / GPT-4o',
    models: ['gpt-4o-mini', 'gpt-4o'],
    placeholder: 'sk-...',
  },
  {
    id: 'claude',
    name: 'Anthropic Claude',
    tagline: 'Haiku / Sonnet',
    models: ['claude-3-5-haiku-latest', 'claude-3-7-sonnet-latest'],
    placeholder: 'sk-ant-...',
  },
  {
    id: 'ollama',
    name: 'Local Ollama',
    tagline: '100% offline on your PC',
    models: ['llama3.2', 'qwen2.5:7b', 'mistral'],
    placeholder: '',
  },
];

export const AiSettingsModal: React.FC<AiSettingsModalProps> = ({
  open,
  onClose,
  onConfigSaved,
}) => {
  const desktopApi =
    typeof window !== 'undefined' && window.glasssharkDesktop?.isDesktop
      ? window.glasssharkDesktop
      : null;

  const [enabled, setEnabled] = useState(false);
  const [provider, setProvider] = useState<AiProviderId>('gemini');
  const [model, setModel] = useState('gemini-2.5-flash');
  const [apiKeyDraft, setApiKeyDraft] = useState('');
  const [hasSavedKey, setHasSavedKey] = useState(false);
  const [encryptionAvailable, setEncryptionAvailable] = useState(true);
  const [ollamaUrl, setOllamaUrl] = useState('http://127.0.0.1:11434');
  const [redactSensitive, setRedactSensitive] = useState(true);
  const [macOuiOnly, setMacOuiOnly] = useState(true);

  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{
    tone: 'neutral' | 'success' | 'error';
    text: string;
  } | null>(null);

  useEffect(() => {
    if (!open) return;
    setApiKeyDraft('');
    setStatusMessage(null);
    if (desktopApi?.aiGetConfig) {
      desktopApi
        .aiGetConfig()
        .then((cfg) => {
          setEnabled(cfg.enabled);
          setProvider(cfg.provider);
          setModel(cfg.model);
          setOllamaUrl(cfg.ollamaUrl || 'http://127.0.0.1:11434');
          setRedactSensitive(cfg.redactSensitive);
          setMacOuiOnly(cfg.macOuiOnly);
          setHasSavedKey(cfg.hasApiKey);
          setEncryptionAvailable(cfg.encryptionAvailable);
        })
        .catch(() => {});
    }
  }, [open, desktopApi]);

  if (!open) return null;

  const activeProviderMeta =
    PROVIDER_META.find((p) => p.id === provider) ?? PROVIDER_META[0];

  const handleSelectProvider = (next: AiProviderId) => {
    setProvider(next);
    const meta = PROVIDER_META.find((p) => p.id === next);
    if (meta && meta.models.length > 0) {
      setModel(meta.models[0]);
    }
    setStatusMessage(null);
  };

  const handleSave = async () => {
    if (!desktopApi?.aiSaveConfig) {
      setStatusMessage({
        tone: 'error',
        text: 'AI settings require the GlassShark Windows desktop app.',
      });
      return;
    }
    setSaving(true);
    setStatusMessage(null);
    try {
      const saved = await desktopApi.aiSaveConfig({
        enabled,
        provider,
        model: model.trim() || activeProviderMeta.models[0],
        ollamaUrl: ollamaUrl.trim() || 'http://127.0.0.1:11434',
        redactSensitive,
        macOuiOnly,
        ...(apiKeyDraft.trim() ? { apiKey: apiKeyDraft.trim() } : {}),
      });
      setHasSavedKey(saved.hasApiKey);
      setApiKeyDraft('');
      onConfigSaved?.(saved);
      setStatusMessage({
        tone: 'success',
        text: saved.enabled
          ? 'Saved! AI Threat Analyst is ready for on-demand alert evaluations.'
          : 'Saved (currently disabled).',
      });
    } catch (err) {
      setStatusMessage({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to save AI settings.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleClearKey = async () => {
    if (!desktopApi?.aiSaveConfig) return;
    const saved = await desktopApi.aiSaveConfig({ clearApiKey: true });
    setHasSavedKey(saved.hasApiKey);
    setApiKeyDraft('');
    onConfigSaved?.(saved);
    setStatusMessage({ tone: 'neutral', text: 'Saved API key removed.' });
  };

  const handleTest = async () => {
    if (!desktopApi?.aiTestConnection) {
      setStatusMessage({
        tone: 'error',
        text: 'Connection test requires the GlassShark Windows desktop app.',
      });
      return;
    }
    setTesting(true);
    setStatusMessage({ tone: 'neutral', text: `Testing ${activeProviderMeta.name}...` });
    try {
      const res = await desktopApi.aiTestConnection({
        provider,
        model: model.trim() || activeProviderMeta.models[0],
        ollamaUrl: ollamaUrl.trim() || 'http://127.0.0.1:11434',
        ...(apiKeyDraft.trim() ? { apiKey: apiKeyDraft.trim() } : {}),
      });
      if (res.ok) {
        setStatusMessage({
          tone: 'success',
          text: res.message || 'Connected successfully.',
        });
      } else {
        setStatusMessage({
          tone: 'error',
          text: res.error || 'Connection test failed.',
        });
      }
    } catch (err) {
      setStatusMessage({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Connection test failed.',
      });
    } finally {
      setTesting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="AI Threat Analyst Settings"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl rounded-xl border border-slate-200 bg-white text-slate-900 shadow-2xl dark:border-white/15 dark:bg-[#0D1322] dark:text-slate-100 overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-4 dark:border-white/10">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-sky-500/15 text-sky-600 dark:text-sky-400">
              <Sparkles className="h-4 w-4" />
            </span>
            <div>
              <h2 className="text-sm font-semibold">AI Threat Analyst</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                On-demand second opinion for unknown traffic &amp; LAN devices — never sends background telemetry
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-slate-200"
            aria-label="Close AI settings"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="max-h-[76vh] overflow-y-auto p-5 space-y-5">
          {/* Master Enable Switch */}
          <div className="flex items-center justify-between gap-4 rounded-lg border border-slate-200 bg-slate-50/80 px-4 py-3 dark:border-white/10 dark:bg-white/[0.03]">
            <div>
              <div className="text-xs font-semibold">Enable AI Threat Evaluation</div>
              <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                Off by default. Data is only sent when you explicitly click "Evaluate with AI" on an alert.
              </div>
            </div>
            <label className="inline-flex items-center gap-2 cursor-pointer text-xs font-semibold">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
                className="h-4 w-4 accent-sky-600 rounded"
              />
              <span>{enabled ? 'Enabled' : 'Off'}</span>
            </label>
          </div>

          {/* Provider Selector */}
          <div>
            <div className="mb-2 text-xs font-semibold">AI Provider</div>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              {PROVIDER_META.map((p) => {
                const active = provider === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => handleSelectProvider(p.id)}
                    className={`rounded-lg border p-3 text-left transition-all ${
                      active
                        ? 'border-sky-500 bg-sky-500/10 ring-1 ring-sky-500/40'
                        : 'border-slate-200 bg-white hover:border-sky-400/60 dark:border-white/10 dark:bg-white/[0.02]'
                    }`}
                  >
                    <div className="text-xs font-semibold">{p.name}</div>
                    <div
                      className={`mt-0.5 text-[11px] ${
                        p.id === 'ollama'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      {p.tagline}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Credentials + Model */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {provider === 'ollama' ? (
              <div>
                <label className="mb-1 block text-xs font-medium">Local Ollama Endpoint</label>
                <input
                  type="text"
                  value={ollamaUrl}
                  onChange={(e) => setOllamaUrl(e.target.value)}
                  placeholder="http://127.0.0.1:11434"
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs focus:border-sky-500 focus:outline-none dark:border-white/15 dark:bg-slate-900"
                />
              </div>
            ) : (
              <div>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-1.5 text-xs font-medium">
                    <KeyRound className="h-3.5 w-3.5 text-slate-400" />
                    API Key
                    {encryptionAvailable && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-normal text-emerald-600 dark:text-emerald-400">
                        <Lock className="h-3 w-3" /> DPAPI Encrypted
                      </span>
                    )}
                  </label>
                  {hasSavedKey && (
                    <button
                      type="button"
                      onClick={handleClearKey}
                      className="inline-flex items-center gap-1 text-[11px] text-red-600 hover:underline dark:text-red-400"
                    >
                      <Trash2 className="h-3 w-3" /> Clear saved
                    </button>
                  )}
                </div>
                <input
                  type="password"
                  value={apiKeyDraft}
                  onChange={(e) => setApiKeyDraft(e.target.value)}
                  placeholder={
                    hasSavedKey
                      ? 'Saved securely (enter new key to replace)'
                      : activeProviderMeta.placeholder
                  }
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs focus:border-sky-500 focus:outline-none dark:border-white/15 dark:bg-slate-900"
                />
              </div>
            )}

            <div>
              <label className="mb-1 block text-xs font-medium">Model</label>
              <input
                type="text"
                list="ai-model-suggestions"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs focus:border-sky-500 focus:outline-none dark:border-white/15 dark:bg-slate-900"
              />
              <datalist id="ai-model-suggestions">
                {activeProviderMeta.models.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            </div>
          </div>

          {/* Privacy Guardrails */}
          <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4 space-y-2.5 dark:border-white/10 dark:bg-white/[0.02]">
            <div className="flex items-center gap-1.5 text-xs font-semibold">
              <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
              Privacy Guardrails (Applied Before Sending)
            </div>
            <label className="flex items-start gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={redactSensitive}
                onChange={(e) => setRedactSensitive(e.target.checked)}
                className="mt-0.5 h-3.5 w-3.5 accent-sky-600"
              />
              <span>Redact Windows usernames/local user paths and mask my public IP address</span>
            </label>
            <label className="flex items-start gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={macOuiOnly}
                onChange={(e) => setMacOuiOnly(e.target.checked)}
                className="mt-0.5 h-3.5 w-3.5 accent-sky-600"
              />
              <span>
                Send only the 3-byte MAC vendor prefix (e.g. <span className="font-mono">EC:30:DD</span>) instead of full device MAC addresses
              </span>
            </label>
            <label className="flex items-start gap-2 text-xs text-slate-500 dark:text-slate-400">
              <input type="checkbox" checked disabled className="mt-0.5 h-3.5 w-3.5 accent-sky-600" />
              <span>Never send packet payloads, browsing URLs, or automatic background traffic (always enforced)</span>
            </label>
          </div>

          {statusMessage && (
            <div
              className={`flex items-center gap-2 rounded-lg border px-3.5 py-2.5 text-xs ${
                statusMessage.tone === 'success'
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : statusMessage.tone === 'error'
                    ? 'border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300'
                    : 'border-slate-200 bg-slate-50 text-slate-600 dark:border-white/10 dark:bg-white/5 dark:text-slate-300'
              }`}
            >
              {statusMessage.tone === 'success' && <CheckCircle2 className="h-4 w-4 shrink-0" />}
              <span>{statusMessage.text}</span>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50/70 px-5 py-3.5 dark:border-white/10 dark:bg-white/[0.02]">
          <button
            type="button"
            onClick={handleTest}
            disabled={testing}
            className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-white/15 dark:bg-white/5 dark:text-slate-200 dark:hover:bg-white/10"
          >
            {testing ? 'Testing...' : 'Test Connection'}
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-200 px-3.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/5"
            >
              Close
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className="rounded-lg bg-sky-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
            >
              {saving ? 'Saving...' : 'Save Settings'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
