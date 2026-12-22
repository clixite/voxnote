"use client";

import { useState } from "react";

import type { Segment } from "@/types/notes";

export interface FailedPassagesProps {
  segments: readonly Segment[];
  /** `undefined` : la file ne tourne pas dans cet onglet. */
  onRetry: ((segmentId: string) => void) | undefined;
}

/** Passages en erreur d'une note, chacun avec son bouton « Réessayer ». */
export default function FailedPassages({ segments, onRetry }: FailedPassagesProps) {
  const [announcement, setAnnouncement] = useState("");
  const failed = segments.filter((segment) => segment.status === "error");

  return (
    <>
      {/* Toujours présent : un nouvel échec rapide ne change rien d'autre à l'écran. */}
      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>
      {failed.length > 0 && (
        <ul aria-label="Passages en erreur" className="flex flex-col gap-2">
          {failed.map((segment) => (
            <li
              key={segment.id}
              className="notice tone-danger"
            >
              <p>
                <span className="font-semibold">Passage {segment.seq + 1} : </span>
                {segment.error || "Le texte n'a pas pu être obtenu."}
              </p>
              <button
                type="button"
                disabled={!onRetry}
                aria-label={`Réessayer le passage ${segment.seq + 1}`}
                onClick={() => {
                  onRetry?.(segment.id);
                  setAnnouncement(`Nouvel essai lancé pour le passage ${segment.seq + 1}.`);
                }}
                className="btn btn-secondary self-start"
              >
                Réessayer
              </button>
            </li>
          ))}
          {!onRetry && (
            <li className="text-meta text-ink-muted">
              Tu pourras réessayer dès que l&apos;enregistrement dans l&apos;autre onglet sera terminé.
            </li>
          )}
        </ul>
      )}
    </>
  );
}
