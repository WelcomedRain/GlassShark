import React, { useState } from 'react';
import { ChevronDown, ChevronUp, Send, Settings, Sparkles } from 'lucide-react';
import type { AiEvaluationMessage, AiEvaluationResult } from '../types/desktop';
import { getSuggestedFollowUpChips, requestAiAlertEvaluation } from '../utils/aiAnalyst';

interface AiEvaluationCardProps {
  alertType: string;
  payload: Record<string, unknown>;
  compact?: boolean;
  onOpenAiSettings?: () => void;
  onContinueInAlerts?: () => void;
  initialResult?: AiEvaluationResult | null;
  onResultChange?: (result: AiEvaluationResult) => void;
}

export const AiEvaluationCard: React.FC<AiEvaluationCardProps> = ({
  alertType,
  payload,
  compact = false,
  onOpenAiSettings,
  onContinueInAlerts,
  initialResult = null,
  onResultChange,
}) => {
  const [result, setResult] = useState<AiEvaluationResult | null>(initialResult);
  const [loading, setLoading] = useState(false);
  const [showPayload, setShowPayload] = useState(false);
  const [thread, setThread] = useState<AiEvaluationMessage[]>([]);
  const [followUpInput, setFollowUpInput] = useState('');
  const [askingFollowUp, setAskingFollowUp] = useState(false);

  const runInitialEvaluation = async () => {
    setLoading(true);
    const res = await requestAiAlertEvaluation({ payload });
    setResult(res);
    onResultChange?.(res);
    setLoading(false);
  };

  // Auto-run if mounted without a cached result
  React.useEffect(() => {
    if (!result && !loading) {
      runInitialEvaluation();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleAskFollowUp = async (question: string) => {
    const clean = question.trim();
    if (!clean || askingFollowUp) return;
    setAskingFollowUp(true);
    setFollowUpInput('');

    const prior: AiEvaluationMessage[] = [
      ...(result?.summary ? [{ role: 'assistant' as const, content: result.summary }] : []),
      ...thread,
    ];
    setThread((prev) => [...prev, { role: 'user', content: clean }]);

    const res = await requestAiAlertEvaluation({
      payload,
      followUpQuestion: clean,
      priorMessages: prior,
    });

    setThread((prev) => [
      ...prev,
      {
        role: 'assistant',
        content: res.ok && res.replyText ? res.replyText : res.error || 'Unable to answer follow-up.',
      },
    ]);
    setAskingFollowUp(false);
  };

  if (loading) {
    return (
      <div className="rounded-lg border border-sky-500/30 bg-sky-500/[0.05] px-4 py-3 text-xs text-slate-600 dark:text-slate-300 flex items-center gap-2.5">
        <span className="inline-block h-3.5 w-3.5 rounded-full border-2 border-sky-500 border-t-transparent animate-spin shrink-0" />
        <span>Evaluating sanitized metadata with AI Threat Analyst...</span>
      </div>
    );
  }

  if (!result) return null;

  if (!result.ok) {
    return (
      <div className="rounded-lg border border-amber-500/30 bg-amber-500/[0.07] px-4 py-3 text-xs flex flex-wrap items-center justify-between gap-3">
        <span className="text-amber-800 dark:text-amber-200">{result.error}</span>
        <div className="flex items-center gap-2">
          {result.needsSetup && onOpenAiSettings && (
            <button
              type="button"
              onClick={onOpenAiSettings}
              className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3 py-1.5 font-semibold text-white hover:bg-sky-500"
            >
              <Settings className="h-3.5 w-3.5" />
              Configure AI Settings
            </button>
          )}
          <button
            type="button"
            onClick={runInitialEvaluation}
            className="rounded-md border border-slate-300 px-2.5 py-1.5 font-medium text-slate-700 hover:bg-white dark:border-white/15 dark:text-slate-200 dark:hover:bg-white/10"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  const verdictBadge =
    result.verdict === 'high-risk'
      ? { label: '● High Risk', cls: 'bg-red-500/15 text-red-600 dark:text-red-400' }
      : result.verdict === 'likely-benign'
        ? { label: '● Likely Benign', cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400' }
        : { label: '● Needs Investigation', cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-400' };

  const chips = getSuggestedFollowUpChips(alertType);

  return (
    <div
      className={`rounded-lg border border-sky-500/30 bg-slate-50/90 text-xs text-slate-700 dark:bg-slate-950/65 dark:text-slate-300 ${
        compact ? 'p-3 space-y-2.5' : 'p-4 space-y-3.5'
      }`}
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 pb-2 dark:border-white/10">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 font-semibold ${verdictBadge.cls}`}>
            {verdictBadge.label}
          </span>
          <span className="inline-flex items-center gap-1 font-semibold text-slate-900 dark:text-slate-100">
            <Sparkles className="h-3.5 w-3.5 text-sky-500" />
            AI Assessment
          </span>
          {result.confidence && (
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              · Confidence: {result.confidence}
            </span>
          )}
          {result.model && (
            <span className="font-mono text-[10.5px] text-slate-400">
              ({result.model})
            </span>
          )}
        </div>

        <div className="flex items-center gap-3">
          {compact && onContinueInAlerts && (
            <button
              type="button"
              onClick={onContinueInAlerts}
              className="text-sky-600 hover:underline dark:text-sky-400 font-medium"
            >
              Ask follow-up in Alerts →
            </button>
          )}
          {!compact && (
            <button
              type="button"
              onClick={() => setShowPayload((v) => !v)}
              className="inline-flex items-center gap-1 text-[11px] text-sky-600 hover:underline dark:text-sky-400"
            >
              View redacted data sent
              {showPayload ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
            </button>
          )}
        </div>
      </div>

      {/* Collapsible Redacted Payload Transparency */}
      {showPayload && !compact && (
        <pre className="rounded-md border border-slate-200 bg-white p-2.5 font-mono text-[11px] text-slate-600 overflow-x-auto dark:border-white/10 dark:bg-slate-900 dark:text-slate-300">
          {JSON.stringify(payload, null, 2)}
        </pre>
      )}

      {/* Plain-English Summary */}
      <p className="leading-relaxed text-slate-800 dark:text-slate-100">{result.summary}</p>

      {/* Structured Signals & Recommended Steps (Full Alerts view) */}
      {!compact && ((result.redFlags?.length ?? 0) > 0 || (result.recommendedSteps?.length ?? 0) > 0 || (result.benignSignals?.length ?? 0) > 0) && (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {(result.redFlags?.length ?? 0) > 0 ? (
            <div className="rounded-md border border-slate-200/80 bg-white/80 p-3 dark:border-white/10 dark:bg-white/[0.02]">
              <div className="font-semibold text-red-600 dark:text-red-400">Red Flags</div>
              <ul className="mt-1 list-disc pl-4 space-y-1 text-slate-600 dark:text-slate-300">
                {result.redFlags!.map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            </div>
          ) : (result.benignSignals?.length ?? 0) > 0 ? (
            <div className="rounded-md border border-slate-200/80 bg-white/80 p-3 dark:border-white/10 dark:bg-white/[0.02]">
              <div className="font-semibold text-emerald-700 dark:text-emerald-400">Benign Signals</div>
              <ul className="mt-1 list-disc pl-4 space-y-1 text-slate-600 dark:text-slate-300">
                {result.benignSignals!.map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            </div>
          ) : null}

          {(result.recommendedSteps?.length ?? 0) > 0 && (
            <div className="rounded-md border border-slate-200/80 bg-white/80 p-3 dark:border-white/10 dark:bg-white/[0.02]">
              <div className="font-semibold text-sky-700 dark:text-sky-400">Recommended Next Steps</div>
              <ul className="mt-1 list-disc pl-4 space-y-1 text-slate-600 dark:text-slate-300">
                {result.recommendedSteps!.map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {/* Follow-Up Thread + Quick Chips (Alerts view only; keeps Live Popup compact) */}
      {!compact && (
        <div className="border-t border-slate-200/80 pt-3 space-y-2.5 dark:border-white/10">
          {thread.length > 0 && (
            <div className="space-y-2">
              {thread.map((msg, idx) => (
                <div
                  key={idx}
                  className={`rounded-md border px-3 py-2 leading-relaxed ${
                    msg.role === 'user'
                      ? 'border-slate-200 bg-white font-medium text-slate-900 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-100'
                      : 'border-sky-500/20 bg-sky-500/[0.04] text-slate-700 dark:text-slate-200'
                  }`}
                >
                  <span className="font-semibold mr-1.5">
                    {msg.role === 'user' ? 'You:' : 'AI:'}
                  </span>
                  {msg.content}
                </div>
              ))}
            </div>
          )}

          {/* One-Click Quick Follow-Up Chips */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-slate-500 dark:text-slate-400 mr-1">
              Quick follow-ups:
            </span>
            {chips.map((chip) => (
              <button
                key={chip}
                type="button"
                disabled={askingFollowUp}
                onClick={() => handleAskFollowUp(chip)}
                className="rounded-full border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:border-sky-500/60 hover:text-sky-700 disabled:opacity-50 dark:border-white/15 dark:bg-white/[0.04] dark:text-slate-200 dark:hover:text-sky-300"
              >
                {chip}
              </button>
            ))}
          </div>

          {/* Single-Line Follow-Up Input */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleAskFollowUp(followUpInput);
            }}
            className="flex items-center gap-2"
          >
            <input
              type="text"
              value={followUpInput}
              onChange={(e) => setFollowUpInput(e.target.value)}
              disabled={askingFollowUp}
              placeholder="Ask a follow-up about this alert..."
              className="flex-1 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs focus:border-sky-500 focus:outline-none dark:border-white/15 dark:bg-slate-900"
            />
            <button
              type="submit"
              disabled={askingFollowUp || !followUpInput.trim()}
              className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
            >
              <Send className="h-3 w-3" />
              {askingFollowUp ? 'Asking...' : 'Ask'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
};
