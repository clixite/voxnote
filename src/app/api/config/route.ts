/**
 * `GET /api/config` — ce que le client doit savoir de la configuration du
 * serveur, lu à l'exécution. La session est exigée par `src/middleware.ts`.
 *
 * Jamais de valeur de repli : une configuration invalide répond 500, sinon le
 * client enverrait l'audio au mauvais endroit. Et jamais de mise en cache
 * (`no-store` ici, `NetworkOnly` dans `src/app/sw.ts`).
 */

import { NextResponse } from "next/server";

import { BlobConfigError, getAudioDir, getAudioStorageKind } from "@/lib/blob/env";
import type { ApiErrorBody } from "@/types/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const HEADERS = { "cache-control": "no-store" };

export function GET(): NextResponse {
  try {
    const audioStorage = getAudioStorageKind();
    // Un stockage local sans dossier refuserait chaque envoi : autant le dire ici.
    if (audioStorage === "local") getAudioDir();
    return NextResponse.json({ audioStorage }, { headers: HEADERS });
  } catch (error) {
    if (!(error instanceof BlobConfigError)) throw error;
    console.error(`[config] ${error.message}`);
    const body: ApiErrorBody = {
      error: "SERVER_MISCONFIGURED",
      message: error.message,
      retryable: false,
    };
    return NextResponse.json(body, { status: 500, headers: HEADERS });
  }
}
