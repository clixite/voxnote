/**
 * `POST /api/summary` : résume le transcript d'une note selon un template.
 *
 * La session est exigée par le middleware global (`src/middleware.ts`), dont
 * cette route n'est pas exclue. Le serveur reste sans état : le texte arrive
 * dans la requête, rien n'est conservé, et il n'est jamais journalisé.
 */

import { NextResponse } from "next/server";

import { getClientIp } from "@/lib/auth/ip";
import { isValidNoteId } from "@/lib/blob/validation";
import { SummaryError, type SummaryErrorCode } from "@/lib/summary/errors";
import { isSummaryRateLimited } from "@/lib/summary/rate-limit";
import { getSummaryProvider } from "@/lib/summary/registry";
import { summarize } from "@/lib/summary/summarize";
import {
  SUMMARY_TEMPLATE_IDS,
  type SummaryRequestBody,
  type SummaryResponseBody,
} from "@/lib/summary/types";
import type { ApiErrorBody, ApiErrorCode } from "@/types/api";

export const runtime = "nodejs";

// Maximum de l'offre Hobby avec Fluid compute. Un long transcript attend entre
// ses parties que le quota par minute se reconstitue.
export const maxDuration = 300;
/** On répond avant que la plateforme ne coupe la fonction. */
const TIME_BUDGET_MS = (maxDuration - 20) * 1000;

/** Très au-delà de 2 h de parole ; borne seulement la mémoire. */
const MAX_BODY_BYTES = 1024 * 1024;

const STATUS: Record<SummaryErrorCode, number> = {
  PAYLOAD_TOO_LARGE: 413,
  PROVIDER_QUOTA: 429,
  PROVIDER_UNAVAILABLE: 503,
  SERVER_MISCONFIGURED: 500,
};

function errorResponse(
  error: ApiErrorCode,
  message: string,
  retryable: boolean,
  status: number,
): NextResponse {
  const body: ApiErrorBody = { error, message, retryable };
  return NextResponse.json(body, { status });
}

/** Lit le corps en le bornant pendant la lecture (`Content-Length` est falsifiable). */
async function readBoundedBody(request: Request): Promise<string | undefined> {
  if (!request.body) return "";
  const decoder = new TextDecoder();
  const reader = request.body.getReader();
  let text = "";
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    received += value.byteLength;
    if (received > MAX_BODY_BYTES) {
      await reader.cancel();
      return undefined;
    }
    text += decoder.decode(value, { stream: true });
  }
}

function parseBody(raw: string): SummaryRequestBody | undefined {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof json !== "object" || json === null) return undefined;
  const { noteId, text, template, lang } = json as Record<string, unknown>;
  if (
    typeof noteId !== "string" ||
    !isValidNoteId(noteId) ||
    typeof text !== "string" ||
    text.trim() === "" ||
    !(SUMMARY_TEMPLATE_IDS as readonly unknown[]).includes(template) ||
    !["auto", "fr", "nl", "en"].includes(lang as string)
  ) {
    return undefined;
  }
  return { noteId, text, template, lang } as SummaryRequestBody;
}

export async function POST(request: Request): Promise<NextResponse> {
  const deadline = Date.now() + TIME_BUDGET_MS;

  const raw = await readBoundedBody(request);
  if (raw === undefined) {
    return errorResponse(
      "PAYLOAD_TOO_LARGE",
      "Ce texte est trop long pour être résumé. Découpe ta note en plusieurs parties.",
      false,
      413,
    );
  }
  const body = parseBody(raw);
  if (!body) {
    return errorResponse(
      "BAD_REQUEST",
      "Impossible de résumer : la demande est incomplète ou la note est vide.",
      false,
      400,
    );
  }
  if (isSummaryRateLimited(getClientIp(request))) {
    return errorResponse(
      "RATE_LIMITED",
      "Tu as demandé beaucoup de résumés en peu de temps. Réessaie dans quelques minutes.",
      true,
      429,
    );
  }

  const { noteId, text, template, lang } = body;
  try {
    const provider = getSummaryProvider();
    const { summary, parts } = await summarize({ provider, text, template, lang, deadline });
    const response: SummaryResponseBody = {
      noteId,
      template,
      summary,
      lang,
      provider: provider.id,
      model: provider.model,
      parts,
    };
    return NextResponse.json(response, { status: 200 });
  } catch (error) {
    if (error instanceof SummaryError) {
      console.error(`[summary] note=${noteId} ${error.code}: ${error.detail ?? error.message}`);
      return errorResponse(error.code, error.message, error.retryable, STATUS[error.code]);
    }
    console.error(`[summary] note=${noteId} erreur inattendue :`, error);
    return errorResponse(
      "SERVER_MISCONFIGURED",
      "Configuration du serveur invalide. Contacte l'administrateur.",
      false,
      500,
    );
  }
}
