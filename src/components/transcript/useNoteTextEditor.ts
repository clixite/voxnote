"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { NoteNotFoundError } from "@/lib/store/errors";
import type { NoteStore } from "@/types/notes";

import { clearDraft, readDraft, writeDraft } from "./draftJournal";

export const SAVE_DEBOUNCE_MS = 500;

export type SaveState = "idle" | "saving" | "saved" | "error";

/**
 * Brouillon du texte édité, persisté avec un debounce. L'écriture en attente
 * est aussi forcée quand la page est masquée, quittée ou démontée : sinon les
 * dernières frappes seraient perdues. Elle est d'abord journalisée de façon
 * synchrone (voir draftJournal.ts), pour survivre à un rechargement immédiat.
 */
export function useNoteTextEditor(store: NoteStore, noteId: string, debounceMs: number) {
  // Saisie qu'un déchargement précédent n'a pas laissé le temps d'écrire.
  const [restored] = useState(() => readDraft(noteId));
  const [draft, setDraft] = useState<string | null>(restored);
  const [saveState, setSaveState] = useState<SaveState>(restored === null ? "idle" : "saving");
  const pendingRef = useRef<string | null>(restored);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Les écritures sont chaînées : une ancienne ne doit pas doubler une récente.
  const chainRef = useRef<Promise<void>>(Promise.resolve());

  const flush = useCallback(() => {
    clearTimeout(timerRef.current);
    const text = pendingRef.current;
    if (text === null) return;
    pendingRef.current = null;
    writeDraft(noteId, text);
    chainRef.current = chainRef.current.then(async () => {
      try {
        await store.updateNote(noteId, { text, textEdited: true });
        clearDraft(noteId, text);
        setSaveState("saved");
      } catch (error) {
        // Note supprimée : son texte ne doit pas lui survivre.
        if (error instanceof NoteNotFoundError) clearDraft(noteId);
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
    if (restored !== null) flush();
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onHide);
      flush();
    };
  }, [flush, restored]);

  return { draft, saveState, edit, flush };
}
