import React, { useEffect, useState } from 'react';
import { Check, NotebookPen, Trash2 } from 'lucide-react';
import type { DecisionNote, DecisionNoteKind } from '../types/desktop';

const MAX_TEXT_LENGTH = 2000;

interface DecisionNotePanelProps {
  note: DecisionNote | null;
  /** What GlassShark currently shows for this app, used to label a new note. */
  decision: DecisionNoteKind;
  /** Resolves to an error string, or null on success. */
  onSave: (text: string, decision: DecisionNoteKind) => Promise<string | null>;
  compact?: boolean;
}

function formatWhen(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '';
  try {
    return new Date(ms).toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return '';
  }
}

const DECISION_LABEL: Record<DecisionNoteKind, string> = {
  blocked: 'Blocked',
  allowed: 'Allowed',
  trusted: 'Trusted',
  noted: 'Noted',
};

export const DecisionNotePanel: React.FC<DecisionNotePanelProps> = ({
  note,
  decision,
  onSave,
  compact = false,
}) => {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(note?.text || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [justSaved, setJustSaved] = useState(false);

  // Switching to another app in the same drawer must not carry the draft over.
  useEffect(() => {
    setDraft(note?.text || '');
    setEditing(false);
    setError(null);
    setJustSaved(false);
  }, [note?.text, note?.updatedAt]);

  const commit = async (text: string) => {
    setSaving(true);
    setError(null);
    const err = await onSave(text, note?.decision || decision);
    setSaving(false);
    if (err) {
      setError(err);
      return;
    }
    setEditing(false);
    setJustSaved(true);
    window.setTimeout(() => setJustSaved(false), 2200);
  };

  const written = note ? formatWhen(note.updatedAt) : '';
  const edited = note && note.updatedAt !== note.createdAt;

  return (
    <div
      className={`rounded-lg border border-slate-200/90 bg-slate-50/90 dark:border-white/[0.09] dark:bg-slate-950/60 ${
        compact ? 'p-3' : 'p-4'
      }`}
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <NotebookPen className="h-3.5 w-3.5 shrink-0 text-slate-400" />
          <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
            Why you decided this
          </span>
          {note && (
            <span className="shrink-0 rounded-full border border-slate-300 bg-white px-1.5 py-px text-[10px] font-semibold uppercase tracking-wide text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
              {DECISION_LABEL[note.decision]}
            </span>
          )}
        </div>
        {justSaved && (
          <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
            <Check className="h-3 w-3" />
            Saved
          </span>
        )}
      </div>

      {!editing && note && (
        <>
          <p className="mt-2 whitespace-pre-wrap break-words text-xs leading-relaxed text-slate-700 dark:text-slate-300">
            {note.text}
          </p>
          <div className="mt-2 flex items-center gap-3">
            <button
              type="button"
              onClick={() => setEditing(true)}
              className="text-[11px] font-semibold text-sky-600 hover:underline dark:text-sky-400"
            >
              Edit
            </button>
            <button
              type="button"
              onClick={() => commit('')}
              disabled={saving}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-500 hover:text-red-600 disabled:opacity-50 dark:text-slate-400 dark:hover:text-red-400"
            >
              <Trash2 className="h-3 w-3" />
              Remove
            </button>
            {written && (
              <span className="ml-auto text-[11px] text-slate-400 dark:text-slate-500">
                {edited ? 'Updated' : 'Written'} {written}
              </span>
            )}
          </div>
        </>
      )}

      {!editing && !note && (
        <button
          type="button"
          onClick={() => setEditing(true)}
          className="mt-2 w-full rounded-md border border-dashed border-slate-300 px-3 py-2 text-left text-[11px] leading-relaxed text-slate-500 hover:border-sky-400 hover:text-sky-600 dark:border-slate-700 dark:text-slate-400 dark:hover:border-sky-500 dark:hover:text-sky-400"
        >
          Record why you allowed or blocked this, so the reason is still here when you have
          forgotten it.
        </button>
      )}

      {editing && (
        <div className="mt-2">
          <textarea
            value={draft}
            autoFocus
            rows={compact ? 3 : 4}
            maxLength={MAX_TEXT_LENGTH}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setDraft(note?.text || '');
                setEditing(false);
                setError(null);
              }
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                void commit(draft);
              }
            }}
            placeholder="e.g. Refused its firewall prompt on purpose — its web server has no authentication, and nothing outside this PC needs to reach it."
            className="w-full resize-y rounded-md border border-slate-300 bg-white px-2.5 py-2 text-xs leading-relaxed text-slate-800 outline-none placeholder:text-slate-400 focus:border-sky-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:placeholder:text-slate-600"
          />
          <div className="mt-1.5 flex items-center gap-2">
            <button
              type="button"
              onClick={() => void commit(draft)}
              disabled={saving}
              className="rounded-md bg-sky-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
            >
              {saving ? 'Saving...' : 'Save'}
            </button>
            <button
              type="button"
              onClick={() => {
                setDraft(note?.text || '');
                setEditing(false);
                setError(null);
              }}
              className="rounded-md px-2 py-1 text-[11px] font-semibold text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
            >
              Cancel
            </button>
            <span className="ml-auto text-[10px] tabular-nums text-slate-400 dark:text-slate-500">
              {draft.length} / {MAX_TEXT_LENGTH}
            </span>
          </div>
        </div>
      )}

      {error && (
        <p className="mt-2 rounded-md border border-red-500/30 bg-red-500/10 px-2 py-1.5 text-[11px] text-red-700 dark:text-red-300">
          {error}
        </p>
      )}
    </div>
  );
};
