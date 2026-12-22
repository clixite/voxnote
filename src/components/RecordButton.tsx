"use client";

import type { RecorderState } from "@/lib/recorder/machine";

export interface RecordButtonProps {
  state: RecorderState;
  /** `true` si aucun mimeType audio n'est supporté par ce navigateur. */
  disabled?: boolean;
  onStart: () => void;
  onStop: () => void;
}

const ACTIVE_STATES: ReadonlySet<RecorderState> = new Set(["recording", "paused"]);

/**
 * Bouton principal de l'écran : démarre l'enregistrement, puis devient le
 * contrôle d'arrêt (y compris pendant une pause — c'est le bouton
 * pause/reprise, visuellement secondaire, qui gère l'autre aller-retour).
 * Le nom accessible change avec l'état : `getByRole("button", { name: /enregistrer/i })`
 * ne matche qu'à l'arrêt, `/arrêter/i` pendant l'enregistrement ou la pause.
 *
 * Les trois états diffèrent par la forme autant que par la couleur : disque
 * plein et micro (prêt), anneau épais et carré (en cours), contour pointillé
 * et carré (pause).
 */
export default function RecordButton({ state, disabled, onStart, onStop }: RecordButtonProps) {
  const isActive = ACTIVE_STATES.has(state);
  const label = isActive ? "Arrêter l'enregistrement" : "Enregistrer";
  const disc =
    state === "recording"
      ? "border-rec bg-surface text-rec ring-8 ring-rec/30"
      : state === "paused"
        ? "border-dashed border-control bg-surface text-ink"
        : "border-transparent bg-rec text-on-rec shadow-lg";

  return (
    <button
      type="button"
      onClick={isActive ? onStop : onStart}
      disabled={disabled}
      className="rounded-card flex w-full cursor-pointer flex-col items-center gap-3 pt-2 transition-[transform,opacity] active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100"
    >
      <span className={`flex size-24 items-center justify-center rounded-full border-4 ${disc}`}>
        {isActive ? <StopIcon className="size-12" /> : <MicIcon className="size-12" />}
      </span>
      <span className="text-body text-ink font-semibold">{label}</span>
    </button>
  );
}

function MicIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
    >
      <rect x="9" y="2" width="6" height="12" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0" />
      <line x1="12" y1="18" x2="12" y2="22" />
      <line x1="8" y1="22" x2="16" y2="22" />
    </svg>
  );
}

function StopIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
      <rect x="6" y="6" width="12" height="12" rx="2" />
    </svg>
  );
}
