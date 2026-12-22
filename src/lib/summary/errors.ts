/**
 * Erreurs du résumé : même principe que `src/lib/transcription/errors.ts`.
 * `message` est affichable tel quel, `detail` est réservé aux logs serveur,
 * `retryable` pilote le réessai côté serveur puis côté client.
 */

import type { ApiErrorCode } from "@/types/api";

export type SummaryErrorCode = Extract<
  ApiErrorCode,
  "PAYLOAD_TOO_LARGE" | "PROVIDER_QUOTA" | "PROVIDER_UNAVAILABLE" | "SERVER_MISCONFIGURED"
>;

export class SummaryError extends Error {
  constructor(
    readonly code: SummaryErrorCode,
    message: string,
    readonly retryable: boolean,
    readonly detail?: string,
    /** Attente demandée par le fournisseur (en-tête `retry-after`). */
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = "SummaryError";
  }
}

export function tooLargeError(message: string, detail?: string): SummaryError {
  return new SummaryError("PAYLOAD_TOO_LARGE", message, false, detail);
}

export function truncatedError(detail?: string): SummaryError {
  return tooLargeError(
    "Le résumé n'a pas pu être généré en entier, donc je ne te montre pas un résumé incomplet. Découpe ta note en deux, puis résume chaque moitié.",
    detail,
  );
}

export function quotaError(
  retryable: boolean,
  detail?: string,
  retryAfterMs?: number,
): SummaryError {
  return new SummaryError(
    "PROVIDER_QUOTA",
    retryable
      ? "Le service de résumé est momentanément saturé. Réessaie dans quelques minutes."
      : "Le quota du service de résumé est épuisé pour le moment. Réessaie plus tard (au plus tard demain).",
    retryable,
    detail,
    retryAfterMs,
  );
}

export function unavailableError(detail?: string): SummaryError {
  return new SummaryError(
    "PROVIDER_UNAVAILABLE",
    "Le service de résumé est momentanément inaccessible. Réessaie dans quelques instants.",
    true,
    detail,
  );
}

export function misconfiguredError(detail?: string): SummaryError {
  return new SummaryError(
    "SERVER_MISCONFIGURED",
    "Configuration du serveur invalide. Contacte l'administrateur.",
    false,
    detail,
  );
}
