/**
 * Retry propre au résumé. `withRetry` (transcription) attend quelques centaines
 * de millisecondes : inutile face à une limite de tokens par minute, où le
 * fournisseur indique lui-même combien patienter. On respecte `retry-after`,
 * et on renonce tout de suite si l'attente dépasserait le temps imparti à la
 * fonction : mieux vaut une erreur claire qu'un 504 muet.
 */

import { SummaryError } from "./errors";

export interface SummaryRetryOptions {
  /** Instant (ms epoch) au-delà duquel on ne doit plus attendre. */
  deadline: number;
  attempts?: number;
  baseDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export async function withSummaryRetry<T>(
  fn: () => Promise<T>,
  {
    deadline,
    attempts = 3,
    baseDelayMs = 500,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  }: SummaryRetryOptions,
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      if (!(error instanceof SummaryError) || !error.retryable || attempt >= attempts) {
        throw error;
      }
      const delayMs = error.retryAfterMs ?? baseDelayMs * 2 ** (attempt - 1);
      if (Date.now() + delayMs >= deadline) throw error;
      await sleep(delayMs);
    }
  }
}
