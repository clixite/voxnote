/**
 * Seule porte d'entrée vers le stockage audio. Deux implémentations, choisies
 * par `AUDIO_STORAGE` : Vercel Blob (ci-dessous, via le SDK) ou le disque du
 * serveur (`./local.ts`). Les routes et la transcription ne voient que ces
 * fonctions ; les tests les doublent avec `vi.mock("@/lib/blob/store")`.
 *
 * Côté Vercel, le token est toujours injecté via `getBlobConfig()`, jamais le
 * repli implicite du SDK, dont le message d'erreur est anglais (voir `env.ts`).
 */
import { del, get, head, list } from "@vercel/blob";
import type { GetCommandOptions, HeadBlobResult } from "@vercel/blob";
import {
  handleUpload,
  type HandleUploadBody,
  type HandleUploadOptions,
} from "@vercel/blob/client";

import { getAudioStorageKind, getBlobConfig } from "./env";
import * as local from "./local";

function isLocal(): boolean {
  return getAudioStorageKind() === "local";
}

/** Ce que la transcription lit d'un segment, quel que soit le stockage. */
export interface AudioDownload {
  statusCode: number;
  stream: ReadableStream<Uint8Array> | null;
  blob: { contentType: string | null };
}

export interface BlobFile {
  url: string;
  pathname: string;
  uploadedAt: Date;
}

/**
 * Liste, page par page, les blobs dont le chemin commence par `prefix` (le
 * SDK pagine par lots de 1000 au plus). Un générateur plutôt qu'un tableau
 * accumulé : ça permet à l'appelant (voir `GET /api/cron/purge`) de traiter
 * — et supprimer — chaque page au fur et à mesure, sans perdre le travail
 * déjà fait si une page ultérieure échoue.
 */
export async function* listBlobPagesByPrefix(
  prefix: string,
): AsyncGenerator<BlobFile[]> {
  if (isLocal()) {
    yield* local.listSegmentPages(prefix);
    return;
  }
  const { token } = getBlobConfig();
  let cursor: string | undefined;

  do {
    const page = await list({ prefix, cursor, token });
    yield page.blobs.map((blob) => ({
      url: blob.url,
      pathname: blob.pathname,
      uploadedAt: blob.uploadedAt,
    }));
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
}

/**
 * Liste tous les blobs dont le chemin commence par `prefix`, toutes pages
 * accumulées. Convient à un préfixe borné (une seule note : quelques
 * segments au plus) — pour un préfixe potentiellement large (toutes les
 * notes, voir le cron de purge), préférer `listBlobPagesByPrefix` pour
 * traiter chaque page sans tout garder en mémoire ni tout perdre d'un coup
 * sur un échec tardif.
 */
export async function listBlobsByPrefix(prefix: string): Promise<BlobFile[]> {
  const files: BlobFile[] = [];
  for await (const page of listBlobPagesByPrefix(prefix)) {
    files.push(...page);
  }
  return files;
}

// Le SDK envoie tout le tableau d'URL en un seul appel HTTP à `del()`, sans
// borne connue côté service. Sur une liste large (purge de plusieurs
// milliers de blobs orphelins après un incident), un seul appel géant est un
// point de défaillance unique évitable : on le découpe en lots.
const DELETE_BATCH_SIZE = 250;

/**
 * Supprime les blobs donnés, par lots de `DELETE_BATCH_SIZE`. No-op si la
 * liste est vide (pas d'appel réseau inutile). Un lot qui échoue fait
 * rejeter la promesse — les lots précédents, eux, ont déjà été supprimés
 * pour de vrai : c'est à l'appelant de décider quoi faire de ce succès
 * partiel (voir `GET /api/cron/purge`, qui l'accepte délibérément plutôt que
 * de le masquer derrière un échec total).
 */
export async function deleteBlobs(urls: string[]): Promise<void> {
  if (urls.length === 0) return;
  if (isLocal()) return local.deleteSegments(urls);
  const { token } = getBlobConfig();

  for (let i = 0; i < urls.length; i += DELETE_BATCH_SIZE) {
    const batch = urls.slice(i, i + DELETE_BATCH_SIZE);
    await del(batch, { token });
  }
}

/**
 * Passe-plat vers `handleUpload` (génération de jeton d'upload client), avec
 * le token injecté explicitement. C'est la route `upload-token` qui porte
 * toute la logique métier (`onBeforeGenerateToken`) ; cette fonction ne fait
 * que garantir qu'on ne dépend jamais du repli implicite du SDK sur le token.
 */
export async function generateUploadToken(
  options: Omit<HandleUploadOptions, "token">,
): ReturnType<typeof handleUpload> {
  // `async` délibéré (plutôt que renvoyer directement la promesse de
  // `handleUpload`) : ça garantit qu'un `BlobConfigError` levé par
  // `getBlobConfig` devient toujours un rejet de promesse, jamais une
  // exception synchrone — la route appelante peut alors traiter toutes les
  // erreurs de cette fonction de la même façon, avec un seul `try/await`.
  const { token } = getBlobConfig();
  return handleUpload({ ...options, token });
}

/**
 * Écrit un segment reçu par le serveur. Stockage local uniquement : avec Vercel
 * Blob, le client téléverse lui-même (voir `generateUploadToken`). Renvoie la
 * référence à repasser à la transcription.
 */
export async function saveSegment(
  noteId: string,
  seq: number,
  bytes: Uint8Array,
): Promise<string> {
  return local.writeSegment(noteId, seq, bytes);
}

/** Chemin logique (`audio/{noteId}/{seq}`) d'un segment existant. */
export async function headBlob(
  urlOrPathname: string,
): Promise<Partial<HeadBlobResult> & { pathname: string }> {
  if (isLocal()) return local.headSegment(urlOrPathname);
  const { token } = getBlobConfig();
  return head(urlOrPathname, { token });
}

/**
 * Contenu d'un segment, `null` s'il n'existe pas. `access: "private"` est fixé
 * ici, jamais paramétrable : tous les blobs audio de VoxNote sont privés.
 */
export async function getBlobStream(
  urlOrPathname: string,
  options?: Omit<GetCommandOptions, "access" | "token">,
): Promise<AudioDownload | null> {
  if (isLocal()) {
    const bytes = await local.readSegment(urlOrPathname);
    if (!bytes) return null;
    return {
      statusCode: 200,
      stream: new Response(bytes).body,
      // Le type réel est celui annoncé par la requête de transcription.
      blob: { contentType: "application/octet-stream" },
    };
  }
  const { token } = getBlobConfig();
  return get(urlOrPathname, { ...options, access: "private", token });
}

export type { HandleUploadBody };
