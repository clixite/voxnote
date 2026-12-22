"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { NoteStore } from "@/types/notes";

export const SAVE_DEBOUNCE_MS = 500;

export type SaveState = "idle" | "saving" | "saved" | "error";

/**
 * Brouillon du texte édité, persisté avec un debounce. L'écriture en attente
 * est aussi forcée quand la page est masquée, quittée ou démontée : sinon les
 * dernières frappes seraient perdues.
 */
export function useNoteTextEditor(store: NoteStore, noteId: string, debounceMs: number) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const pendingRef = useRef<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Les écritures sont chaînées : une ancienne ne doit pas doubler une récente.
  const chainRef = useRef<Promise<void>>(Promise.resolve());

  const flush = useCallback(() => {
    clearTimeout(timerRef.current);
    const text = pendingRef.current;
    if (text === null) return;
    pendingRef.current = null;
    chainRef.current = chainRef.current.then(async () => {
      try {
        await store.updateNote(noteId, { text, textEdited: true });
        setSaveState("saved");
      } catch {
        // Gardé pour le prochain essai, sauf si une frappe plus récente l'a remplacé.
        pendingRef.current ??= text;
        setSaveState("error");
      }
    });
  }, [store, noteId]);

  const edit = useCallback(
    (text: string) => {
      setDraft(text);
      setSaveState("saving");
      pendingRef.current = text;
      clearTimeout(timerRef.current);
      timerRef.current = setTimeout(flush, debounceMs);
    },
    [flush, debounceMs],
  );

  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onHide);
      flush();
    };
  }, [flush]);

  return { draft, saveState, edit, flush };
}
