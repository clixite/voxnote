/**
 * Où ce serveur veut-il recevoir l'audio ? Demandé à l'exécution (jamais une
 * variable `NEXT_PUBLIC_*`, figée au build et à garder synchrone à la main).
 *
 * La question est posée à la route d'envoi local elle-même, par un `PUT` sans
 * corps qui ne peut rien écrire : elle répond 400 `BAD_REQUEST` en stockage
 * local, 404 `BAD_REQUEST` sinon, et 500 `SERVER_MISCONFIGURED` si
 * `AUDIO_STORAGE` est invalide. C'est donc la valeur que le serveur applique
 * réellement. Toute autre réponse est un échec : aucun mode par défaut.
 */
import { ApiRequestError, isApiErrorBody } from "./errors";

export type AudioStorageMode = "vercel" | "local";

export const STORAGE_PROBE_URL = "/api/audio/probe/0";

/** Réponse gardée le temps de la page ; un échec n'est jamais gardé. */
let cached: Promise<AudioStorageMode> | undefined;

export function forgetAudioStorageMode(): void {
  cached = undefined;
}

async function probe(): Promise<AudioStorageMode> {
  const response = await fetch(STORAGE_PROBE_URL, { method: "PUT", cache: "no-store" });
  const body: unknown = await response.json().catch(() => undefined);
  if (isApiErrorBody(body)) {
    if (body.error === "BAD_REQUEST" && response.status === 400) return "local";
    if (body.error === "BAD_REQUEST" && response.status === 404) return "vercel";
    throw new ApiRequestError(body);
  }
  throw new Error(`Mode de stockage inconnu : le serveur a répondu ${response.status}.`);
}

/**
 * La requête est partagée entre les envois simultanés : le `signal` d'un appelant
 * le libère sans interrompre la question posée pour les autres.
 */
export function getAudioStorageMode(signal?: AbortSignal): Promise<AudioStorageMode> {
  if (!cached) {
    const pending = probe();
    cached = pending;
    pending.catch(() => {
      if (cached === pending) cached = undefined;
    });
  }
  const shared = cached;
  if (!signal) return shared;

  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) return abort();
    signal.addEventListener("abort", abort, { once: true });
    shared.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}
