"use client";

import { useState } from "react";

import { LocalCleanupError, UnconfirmedDeletionError } from "@/components/deleteNote";

export interface DeleteNoteActionProps {
  noteId: string;
  /** Injectable pour les tests ; en production, `createDeleteNote(store)`. */
  onDelete: (noteId: string) => Promise<void>;
  /** Appelé après une suppression réussie, pour que le parent nettoie son état. */
  onDeleted: (noteId: string) => void;
}

type Phase = "idle" | "confirming" | "deleting" | "error";

const FALLBACK_ERROR_MESSAGE =
  "Impossible de supprimer cette note pour le moment. Réessaie dans un instant.";

/**
 * Action de suppression d'une note (C1) : irréversible, donc jamais en un
 * seul tap — un premier appui révèle une confirmation explicite avant toute
 * action. `onDelete` porte l'ordre contractuel serveur-puis-local (voir
 * deleteNote.ts) : si elle rejette, cette action l'affiche en erreur plutôt
 * que de faire disparaître la note. Avec `LocalCleanupError` ou
 * `UnconfirmedDeletionError`, l'audio est (peut-être) déjà supprimé : le message
 * ne doit pas prétendre le contraire.
 */
export default function DeleteNoteAction({ noteId, onDelete, onDeleted }: DeleteNoteActionProps) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [errorMessage, setErrorMessage] = useState<string | undefined>(undefined);

  const [maybeDeleted, setMaybeDeleted] = useState(false);

  async function handleConfirm() {
    setPhase("deleting");
    setErrorMessage(undefined);
    try {
      await onDelete(noteId);
      onDeleted(noteId);
    } catch (rawError) {
      setPhase("error");
      setMaybeDeleted(
        rawError instanceof LocalCleanupError || rawError instanceof UnconfirmedDeletionError,
      );
      setErrorMessage(rawError instanceof Error ? rawError.message : FALLBACK_ERROR_MESSAGE);
    }
  }

  if (phase === "idle") {
    return (
      <button
        type="button"
        onClick={() => setPhase("confirming")}
        className="btn text-danger hover:bg-danger-soft self-end"
      >
        Supprimer cette note
      </button>
    );
  }

  if (phase === "error") {
    return (
      <div
        role="alert"
        className="notice tone-danger gap-3"
      >
        <p>
          <span className="font-semibold">Erreur : </span>
          {errorMessage}
        </p>
        {!maybeDeleted && (
          <p>
            Rien n&apos;a été supprimé : la note et son audio restent intacts.
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={handleConfirm}
            className="btn bg-danger text-danger-soft"
          >
            Réessayer
          </button>
          <button
            type="button"
            onClick={() => setPhase("idle")}
            className="btn btn-secondary"
          >
            {maybeDeleted ? "Fermer" : "Annuler"}
          </button>
        </div>
      </div>
    );
  }

  // "confirming" ou "deleting"
  const isDeleting = phase === "deleting";
  return (
    <div className="notice tone-danger gap-3 py-4">
      <p>
        <strong className="font-semibold">Supprimer définitivement cette note ?</strong>{" "}
        L&apos;audio (sur le serveur) et le texte (sur cet appareil) seront
        effacés. Cette action est irréversible.
      </p>
      {/* Toujours présente : une région ajoutée déjà remplie n'est pas annoncée. */}
      <p role="status" className="text-ink flex items-center gap-2 font-medium empty:hidden">
        {isDeleting && (
          <>
            <span
              aria-hidden="true"
              className="size-4 shrink-0 rounded-full border-2 border-ink border-t-transparent motion-safe:animate-spin"
            />
            Suppression en cours. Cela peut prendre quelques secondes : garde VoxNote ouverte.
          </>
        )}
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={handleConfirm}
          disabled={isDeleting}
          className="btn bg-danger text-danger-soft"
        >
          {isDeleting ? "Suppression…" : "Confirmer la suppression"}
        </button>
        <button
          type="button"
          onClick={() => setPhase("idle")}
          disabled={isDeleting}
          className="btn btn-secondary"
        >
          Annuler
        </button>
      </div>
    </div>
  );
}
