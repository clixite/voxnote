/**
 * Où ce serveur veut-il recevoir l'audio ? Demandé à `GET /api/config` à
 * l'exécution (jamais une variable `NEXT_PUBLIC_*`, figée au build et à garder
 * synchrone à la main). Toute réponse autre qu'un mode connu est un échec :
 * aucun mode par défaut.
 */
import { ApiRequestError, isApiErrorBody } from "./errors";

export type AudioStorageMode = "vercel" | "local";

export const CONFIG_URL = "/api/config";

/** Réponse gardée le temps de la page ; un échec n'est jamais gardé. */
let cached: Promise<AudioStorageMode> | undefined;

export function forgetAudioStorageMode(): void {
  cached = undefined;
}

async function fetchMode(): Promise<AudioStorageMode> {
  const response = await fetch(CONFIG_URL, { cache: "no-store" });
  const body: unknown = await response.json().catch(() => undefined);
  if (response.ok) {
    const mode = (body as { audioStorage?: unknown } | null | undefined)?.audioStorage;
    if (mode === "local" || mode === "vercel") return mode;
  } else if (isApiErrorBody(body)) {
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
    const pending = fetchMode();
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
