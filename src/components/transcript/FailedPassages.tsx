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
              className="flex flex-col gap-2 rounded-lg border border-red-500/60 bg-red-950 px-4 py-3 text-sm text-red-100"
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
                className="min-h-14 self-start rounded-full border border-red-400 px-5 font-medium disabled:opacity-60"
              >
                Réessayer
              </button>
            </li>
          ))}
          {!onRetry && (
            <li className="text-sm text-slate-300">
              Tu pourras réessayer dès que l&apos;enregistrement dans l&apos;autre onglet sera terminé.
            </li>
          )}
        </ul>
      )}
    </>
  );
}
