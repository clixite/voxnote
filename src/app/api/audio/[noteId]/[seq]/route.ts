/**
 * `PUT /api/audio/[noteId]/[seq]` — upload direct d'un segment quand le
 * stockage est local (`AUDIO_STORAGE=local`). Le corps est le binaire brut,
 * `Content-Type` son type MIME, `Content-Length` sa taille.
 *
 * Sur notre serveur, la limite de ~4,5 Mo des fonctions Vercel n'existe pas :
 * ni jeton, ni stockage externe. La session est exigée par `src/middleware.ts`.
 *
 * Attention : quand un middleware est actif, Next tronque SANS ERREUR les corps
 * au-delà de `experimental.proxyClientMaxBodySize` (10 Mo par défaut). D'où le
 * contrôle strict de la taille reçue : un segment incomplet n'est jamais écrit.
 */

import { NextResponse } from "next/server";

import { getClientIp } from "@/lib/auth/ip";
import { BlobConfigError, getAudioStorageKind } from "@/lib/blob/env";
import { isRateLimited, recordRequest } from "@/lib/blob/rateLimit";
import { saveSegment } from "@/lib/blob/store";
import { UploadValidationError, validateUploadFields } from "@/lib/blob/validation";
import { MAX_SEGMENT_BYTES, type ApiErrorBody, type ApiErrorCode } from "@/types/api";

export const runtime = "nodejs";

function errorResponse(
  error: ApiErrorCode,
  message: string,
  retryable: boolean,
  status: number,
): NextResponse {
  const body: ApiErrorBody = { error, message, retryable };
  return NextResponse.json(body, { status });
}

/** Lit exactement `expected` octets ; `null` si le corps est plus court ou plus long. */
async function readExactly(
  request: Request,
  expected: number,
): Promise<Uint8Array<ArrayBuffer> | null> {
  if (!request.body) return null;
  const bytes = new Uint8Array(expected);
  const reader = request.body.getReader();
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (received + value.byteLength > expected) {
      await reader.cancel();
      return null;
    }
    bytes.set(value, received);
    received += value.byteLength;
  }
  return received === expected ? bytes : null;
}

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ noteId: string; seq: string }> },
): Promise<NextResponse> {
  try {
    if (getAudioStorageKind() !== "local") {
      return errorResponse(
        "BAD_REQUEST",
        "Cet envoi n'est pas disponible sur ce serveur. Recharge la page.",
        false,
        404,
      );
    }

    const ip = getClientIp(request);
    if (isRateLimited(ip)) {
      return errorResponse(
        "RATE_LIMITED",
        "Trop de demandes d'upload. Réessaie dans quelques minutes.",
        true,
        429,
      );
    }
    recordRequest(ip);

    const { noteId, seq } = await params;
    const declaredSize = Number(request.headers.get("content-length") ?? Number.NaN);
    if (declaredSize > MAX_SEGMENT_BYTES) {
      return errorResponse(
        "PAYLOAD_TOO_LARGE",
        "Ce fichier audio est trop volumineux pour un segment.",
        false,
        413,
      );
    }

    const payload = validateUploadFields({
      noteId,
      // `Number` seul accepterait "1e3", "0x1" ou " 1".
      seq: /^(0|[1-9]\d*)$/.test(seq) ? Number(seq) : Number.NaN,
      mimeType: request.headers.get("content-type"),
      sizeBytes: declaredSize,
    });

    const bytes = await readExactly(request, payload.sizeBytes).catch(() => null);
    if (!bytes) {
      console.error(
        `[audio] note=${payload.noteId} seq=${payload.seq} corps incomplet (${payload.sizeBytes} octets annoncés). ` +
          "Si cela se répète, vérifie experimental.proxyClientMaxBodySize.",
      );
      return errorResponse(
        "BAD_REQUEST",
        "L'envoi de l'audio est incomplet. Réessaie.",
        true,
        400,
      );
    }

    const blobUrl = await saveSegment(payload.noteId, payload.seq, bytes);
    return NextResponse.json({ blobUrl });
  } catch (error) {
    if (error instanceof UploadValidationError) {
      return errorResponse("BAD_REQUEST", error.message, false, 400);
    }
    if (error instanceof BlobConfigError) {
      return errorResponse("SERVER_MISCONFIGURED", error.message, false, 500);
    }
    console.error("[audio] échec d'écriture du segment :", error);
    return errorResponse(
      "PROVIDER_UNAVAILABLE",
      "Impossible d'enregistrer l'audio sur le serveur pour le moment. Réessaie dans un instant.",
      true,
      503,
    );
  }
}
