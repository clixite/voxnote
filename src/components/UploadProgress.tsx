"use client";

import type { NoteProgress } from "@/lib/upload/noteRollup";
import type { QueueGlobalStatus } from "@/lib/upload/queue";

export interface UploadProgressProps {
  /** `undefined` : pas encore de note à suivre, ou aucun segment (rien à afficher). */
  progress: NoteProgress | undefined;
  globalStatus: QueueGlobalStatus;
  onRetry: (segmentId: string) => void;
}

const STATUS_LABEL: Record<QueueGlobalStatus, string> = {
  idle: "Terminé",
  syncing: "Envoi en cours",
  offline: "En pause (hors ligne)",
  error: "En erreur",
};

const STATUS_TONE: Record<QueueGlobalStatus, string> = {
  idle: "tone-ok",
  syncing: "tone-info",
  offline: "tone-warn",
  error: "tone-danger",
};

/**
 * Progression d'envoi/transcription d'une note (ticket P3-5) : combien de
 * segments envoyés, combien transcrits, sur combien au total, plus un état
 * global lisible d'un coup d'œil et le détail des erreurs avec un bouton
 * « Réessayer ». Volontairement statique (pas d'`aria-live`) : la progression
 * change trop souvent pour être annoncée à chaque changement — voir
 * RecorderScreen, qui annonce séparément les seuls changements d'état
 * significatifs.
 */
export default function UploadProgress({ progress, globalStatus, onRetry }: UploadProgressProps) {
  if (!progress || progress.total === 0) return null;

  return (
    <div data-testid="upload-progress" className="card text-meta text-ink-muted flex flex-col gap-2 px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-ink font-semibold">Envoi et transcription</span>
        <span className={`badge ${STATUS_TONE[globalStatus]}`}>{STATUS_LABEL[globalStatus]}</span>
      </div>

      <dl className="flex flex-wrap gap-x-6 gap-y-1">
        <div className="flex gap-2">
          <dt>Envoyés</dt>
          <dd className="text-ink tabular-nums">
            {progress.uploadedCount} / {progress.total}
          </dd>
        </div>
        <div className="flex gap-2">
          <dt>Transcrits</dt>
          <dd className="text-ink tabular-nums">
            {progress.transcribedCount} / {progress.total}
          </dd>
        </div>
      </dl>

      {progress.errorSegments.length > 0 && (
        <ul className="flex flex-col gap-2">
          {progress.errorSegments.map((segment) => (
            <li key={segment.segmentId} className="notice tone-danger">
              <p>
                <span className="font-semibold">Passage {segment.seq + 1} : </span>
                {segment.message}
              </p>
              <button
                type="button"
                onClick={() => onRetry(segment.segmentId)}
                className="btn btn-secondary self-start"
              >
                Réessayer
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
