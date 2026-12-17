import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DecisionNote, DecisionNoteKind } from '../types/desktop';
import type { NetworkApp } from '../types/network';
import { getTrustedAppKey } from './windowsLiveAdapter';

/**
 * Why you allowed or blocked an application, in your own words.
 *
 * Keyed by `getTrustedAppKey`, the same identity the firewall rule uses, so a
 * memo is exactly as durable as the rule it annotates and survives an app
 * updating into a new versioned folder. Notes attach to any application
 * GlassShark has seen, not only ones GlassShark itself ruled on — most
 * decisions worth recording are answers to Windows' own prompts, where there
 * is no GlassShark rule to hang anything on.
 *
 * Off the desktop (browser preview) notes live in memory for the session, so
 * the surface can be exercised without a backing file.
 */

export function appNoteKey(app: Pick<NetworkApp, 'path' | 'binaryName'> | null): string {
  if (!app) return '';
  return getTrustedAppKey(app.path, app.binaryName);
}

export interface DecisionNotesApi {
  notes: Record<string, DecisionNote>;
  loadError: string | null;
  /** The memo for this app, or null. */
  getNote: (app: Pick<NetworkApp, 'path' | 'binaryName'> | null) => DecisionNote | null;
  /** Empty text removes the memo. Resolves to an error string, or null on success. */
  saveNote: (
    app: Pick<NetworkApp, 'path' | 'binaryName' | 'name'> | null,
    text: string,
    decision?: DecisionNoteKind
  ) => Promise<string | null>;
  /** How many applications currently carry a memo. */
  count: number;
}

export function useDecisionNotes(): DecisionNotesApi {
  const desktopApi =
    typeof window !== 'undefined' && window.glasssharkDesktop?.isDesktop
      ? window.glasssharkDesktop
      : null;

  const [notes, setNotes] = useState<Record<string, DecisionNote>>({});
  const [loadError, setLoadError] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!desktopApi?.decisionNotesGetAll) return undefined;
    let cancelled = false;
    desktopApi
      .decisionNotesGetAll()
      .then((res) => {
        if (cancelled || !mountedRef.current) return;
        setNotes(res?.notes || {});
        setLoadError(res?.loadError ?? null);
      })
      .catch(() => {});

    // A note written in the main window must show up in a Focus widget too.
    const unsubscribe = desktopApi.onDecisionNotesChanged?.((payload) => {
      if (!mountedRef.current) return;
      setNotes(payload?.notes || {});
    });

    return () => {
      cancelled = true;
      if (typeof unsubscribe === 'function') unsubscribe();
    };
  }, [desktopApi]);

  const getNote = useCallback(
    (app: Pick<NetworkApp, 'path' | 'binaryName'> | null) => {
      const key = appNoteKey(app);
      if (!key) return null;
      return notes[key] || null;
    },
    [notes]
  );

  const saveNote = useCallback(
    async (
      app: Pick<NetworkApp, 'path' | 'binaryName' | 'name'> | null,
      text: string,
      decision: DecisionNoteKind = 'noted'
    ): Promise<string | null> => {
      const key = appNoteKey(app);
      if (!key || !app) return 'GlassShark could not identify this application.';
      const body = String(text || '').trim();

      if (!desktopApi?.decisionNotesSet) {
        // Preview: keep it in memory so the surface still behaves.
        setNotes((prev) => {
          const next = { ...prev };
          if (!body) {
            delete next[key];
            return next;
          }
          const now = Date.now();
          next[key] = {
            text: body,
            appName: app.name || '',
            path: app.path || '',
            decision,
            createdAt: prev[key]?.createdAt ?? now,
            updatedAt: now,
          };
          return next;
        });
        return null;
      }

      try {
        const res = await desktopApi.decisionNotesSet(key, {
          text: body,
          appName: app.name || '',
          path: app.path || '',
          decision,
        });
        if (!res?.ok) return res?.error || 'Could not save the note.';
        // The main process broadcasts the new set to every window, including
        // this one, so there is nothing to patch in locally.
        return null;
      } catch (err) {
        return err instanceof Error ? err.message : 'Could not save the note.';
      }
    },
    [desktopApi]
  );

  const count = useMemo(() => Object.keys(notes).length, [notes]);

  return { notes, loadError, getNote, saveNote, count };
}
