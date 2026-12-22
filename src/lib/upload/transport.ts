/**
 * Implémentations réseau par défaut de la file d'upload (src/lib/upload/queue.ts) :
 * l'envoi d'un segment (Vercel Blob ou disque du serveur, selon le mode annoncé
 * à l'exécution, voir `storageMode.ts`) et l'appel à `/api/transcribe`. Isolées
 * ici pour que `queue.ts` reste de la logique pure, injectable en test — voir
 * `UploadQueueOptions.uploadSegment` / `transcribeSegment`. Les formes viennent
 * du contrat figé de `src/types/api.ts`.
 */
import { upload } from "@vercel/blob/client";

import {
  MAX_SEGMENT_BYTES,
  type TranscribeRequestBody,
  type TranscribeResponseBody,
  type UploadTokenPayload,
} from "@/types/api";
import type { LangSetting } from "@/types/notes";

import { ApiRequestError, isApiErrorBody } from "./errors";
import { forgetAudioStorageMode, getAudioStorageMode } from "./storageMode";

export interface SegmentUploadInput {
  noteId: string;
  seq: number;
  blob: Blob;
  mimeType: string;
  /** Annulation (suppression de la note). */
  signal?: AbortSignal;
}

/**
 * Chemin du blob, contractuel (voir api.ts) : `audio/{noteId}/{seq}` — c'est
 * ce préfixe qui permet à la suppression et au cron de purge de retrouver les
 * blobs d'une note sans base de données. Ne JAMAIS le faire dériver
 * autrement.
 */
export function blobPathnameFor(noteId: string, seq: number): string {
  return `audio/${noteId}/${seq}`;
}

/**
 * Envoie un segment par le chemin que le serveur attend et renvoie la référence
 * à repasser telle quelle à `transcribeSegmentBlob`.
 */
export async function uploadSegmentBlob(input: SegmentUploadInput): Promise<string> {
  // Vérifié ici aussi : un corps trop gros peut être coupé en route, ce que le
  // navigateur voit comme une panne réseau, donc réessayée sans fin.
  if (input.blob.size > MAX_SEGMENT_BYTES) {
    throw tooLarge();
  }

  const mode = await getAudioStorageMode(input.signal);
  input.signal?.throwIfAborted();
  if (mode === "local") return uploadSegmentToServer(input);

  try {
    return await uploadSegmentToVercel(input);
  } catch (error) {
    // Le SDK avale la réponse de la route de jeton : impossible de savoir si le
    // serveur a changé de mode. On le redemandera au prochain essai.
    forgetAudioStorageMode();
    throw error;
  }
}

function tooLarge(): ApiRequestError {
  return new ApiRequestError({
    error: "PAYLOAD_TOO_LARGE",
    message:
      "Ce passage est trop volumineux pour être envoyé. Il reste enregistré sur cet appareil.",
    retryable: false,
  });
}

/** Stockage local : le binaire brut part vers notre route, sans jeton. */
async function uploadSegmentToServer(input: SegmentUploadInput): Promise<string> {
  const pathname = blobPathnameFor(input.noteId, input.seq);
  const response = await fetch(`/api/${pathname}`, {
    method: "PUT",
    headers: { "content-type": input.mimeType },
    body: input.blob,
    signal: input.signal,
  });
  const parsed: unknown = await response.json().catch(() => undefined);

  if (!response.ok) {
    if (response.status === 404) forgetAudioStorageMode();
    if (isApiErrorBody(parsed)) throw new ApiRequestError(parsed);
    // 413 d'un proxy placé devant l'application, sans notre corps d'erreur.
    if (response.status === 413) throw tooLarge();
    throw new Error(`L'envoi a répondu ${response.status} sans corps exploitable.`);
  }

  // Une réponse 200 qui ne vient pas de notre route ne doit pas faire passer le
  // segment pour envoyé.
  const expected = `local:${pathname}`;
  if ((parsed as { blobUrl?: unknown } | null | undefined)?.blobUrl !== expected) {
    throw new Error("L'envoi a répondu sans la référence attendue.");
  }
  return expected;
}

/**
 * Stockage Vercel : téléverse un segment directement vers Vercel Blob via le handshake de jeton
 * de `@vercel/blob/client`. Renvoie l'URL du blob, à transmettre telle quelle
 * à `transcribeSegment` — jamais le binaire lui-même par la suite (skill
 * audio-web + api.ts : sur Vercel, l'audio ne transite jamais par une route API).
 *
 * Le blob est privé (architecture.md : « Blob privé, non énumérable ») :
 * l'accès en lecture par le pipeline de transcription se fait côté serveur,
 * jamais par une URL publique devinable.
 *
 * `signal` : `upload()` (@vercel/blob 2.8.0) ne le transmet PAS à la requête de
 * jeton, qui va donc au bout ; il est transmis au `PUT` de l'audio, qui ne part
 * pas si le signal est déjà déclenché (voir cancel-upload.test.ts).
 */
async function uploadSegmentToVercel(input: SegmentUploadInput): Promise<string> {
  const payload: UploadTokenPayload = {
    noteId: input.noteId,
    seq: input.seq,
    mimeType: input.mimeType,
    sizeBytes: input.blob.size,
  };
  const result = await upload(blobPathnameFor(input.noteId, input.seq), input.blob, {
    access: "private",
    handleUploadUrl: "/api/blob/upload-token",
    clientPayload: JSON.stringify(payload),
    abortSignal: input.signal,
  });
  return result.url;
}

export interface SegmentTranscribeInput {
  noteId: string;
  seq: number;
  blobUrl: string;
  mimeType: string;
  lang: LangSetting;
  signal?: AbortSignal;
}

/**
 * Appelle `/api/transcribe` pour UN segment déjà présent dans Blob. Ne
 * transmet jamais de binaire (contrat api.ts) : uniquement l'URL renvoyée par
 * `uploadSegmentBlob`.
 *
 * Sur une réponse d'erreur bien formée, rejette avec `ApiRequestError` — le
 * seul cas où `classifyUploadError` (errors.ts) peut suivre `retryable` sans
 * deviner. Sur une réponse d'erreur mal formée (route pas encore déployée,
 * corps inattendu), rejette avec une erreur générique : `classifyUploadError`
 * la traite alors comme ambiguë plutôt que de supposer un sens à un champ
 * absent.
 */
export async function transcribeSegmentBlob(
  input: SegmentTranscribeInput,
): Promise<TranscribeResponseBody> {
  const body: TranscribeRequestBody = {
    noteId: input.noteId,
    seq: input.seq,
    blobUrl: input.blobUrl,
    mimeType: input.mimeType,
    lang: input.lang,
  };

  const response = await fetch("/api/transcribe", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: input.signal,
  });

  if (!response.ok) {
    const parsed: unknown = await response.json().catch(() => undefined);
    if (isApiErrorBody(parsed)) {
      throw new ApiRequestError(parsed);
    }
    throw new Error(`/api/transcribe a répondu ${response.status} sans corps exploitable.`);
  }

  return (await response.json()) as TranscribeResponseBody;
}
