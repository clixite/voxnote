"use client";

import type { RecorderState } from "@/lib/recorder/machine";

export interface PauseResumeButtonProps {
  state: RecorderState;
  onPause: () => void;
  onResume: () => void;
}

/**
 * Contrôle pause/reprise, visuellement secondaire par rapport au bouton
 * d'arrêt (RecordButton) : le parent ne le rend que pendant une session
 * active (`recording` ou `paused`).
 */
export default function PauseResumeButton({ state, onPause, onResume }: PauseResumeButtonProps) {
  const isPaused = state === "paused";
  const label = isPaused ? "Reprendre l'enregistrement" : "Mettre en pause";

  return (
    <button
      type="button"
      onClick={isPaused ? onResume : onPause}
      className={`btn min-h-tap-lg text-body min-w-64 self-center ${isPaused ? "btn-primary" : "btn-secondary"}`}
    >
      {label}
    </button>
  );
}
