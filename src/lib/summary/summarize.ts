/**
 * Orchestration : une passe si le transcript tient dans une requête, sinon
 * notes par partie puis synthèse. Si ça ne tient pas dans le temps de la
 * fonction, refus explicite AVANT de consommer du quota. Jamais de troncature.
 *
 * La limite qui mord n'est pas la fenêtre de contexte (131 072 tokens pour
 * gpt-oss-120b) mais le quota de tokens par minute du compte Groq : 8 000 sur
 * l'offre gratuite, et une requête qui le dépasse à elle seule est rejetée.
 * `SUMMARY_TOKENS_PER_MINUTE` permet de le relever sur une offre payante.
 */

import type { LangSetting } from "@/types/notes";

import { splitTranscript } from "./chunk";
import { misconfiguredError, tooLargeError, truncatedError } from "./errors";
import { withSummaryRetry, type SummaryRetryOptions } from "./retry";
import { buildNotesPrompt, buildSummaryPrompt, wrapNotes, wrapTranscript } from "./templates";
import type { SummaryProvider, SummaryTemplateId } from "./types";

export const DEFAULT_TOKENS_PER_MINUTE = 8000;
/** Sous la fenêtre de contexte, avec marge pour l'imprécision de l'estimation. */
const MAX_REQUEST_TOKENS = 100_000;
/** Volontairement pessimiste (le français tourne autour de 3,5 à 4). */
const CHARS_PER_TOKEN = 3;
const FINAL_OUTPUT_TOKENS = 2500;
const NOTES_OUTPUT_TOKENS = 1500;
/** Taille attendue des notes d'une partie, une fois rédigées. */
const NOTES_ESTIMATED_TOKENS = 1000;
const MARGIN_TOKENS = 200;
const SECONDS_PER_CALL = 10;

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

function tokensPerMinute(): number {
  const raw = process.env.SUMMARY_TOKENS_PER_MINUTE;
  if (!raw) return DEFAULT_TOKENS_PER_MINUTE;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < DEFAULT_TOKENS_PER_MINUTE) {
    throw misconfiguredError(
      `SUMMARY_TOKENS_PER_MINUTE="${raw}" invalide : entier d'au moins ${DEFAULT_TOKENS_PER_MINUTE}.`,
    );
  }
  return value;
}

export interface SummarizeInput {
  provider: SummaryProvider;
  text: string;
  template: SummaryTemplateId;
  lang: LangSetting;
  /** Instant (ms epoch) auquel tout doit être terminé. */
  deadline: number;
  sleep?: SummaryRetryOptions["sleep"];
}

export async function summarize({
  provider,
  text,
  template,
  lang,
  deadline,
  sleep,
}: SummarizeInput): Promise<{ summary: string; parts: number }> {
  const tpm = tokensPerMinute();
  const budget = Math.min(tpm, MAX_REQUEST_TOKENS);
  const finalPrompt = buildSummaryPrompt(template, lang);
  const finalInputMax =
    budget - FINAL_OUTPUT_TOKENS - estimateTokens(finalPrompt) - MARGIN_TOKENS;

  const call = (system: string, user: string, maxOutputTokens: number) =>
    withSummaryRetry(
      () =>
        provider.complete({
          system,
          user,
          maxOutputTokens,
          signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())),
        }),
      { deadline, sleep },
    );

  if (estimateTokens(text) <= finalInputMax) {
    const summary = await call(finalPrompt, wrapTranscript(text), FINAL_OUTPUT_TOKENS);
    return { summary, parts: 1 };
  }

  const notesPrompt = buildNotesPrompt(template, lang);
  const chunkTokens =
    budget - NOTES_OUTPUT_TOKENS - estimateTokens(notesPrompt) - MARGIN_TOKENS;
  const chunks = splitTranscript(text, chunkTokens * CHARS_PER_TOKEN);

  const requestedTokens =
    chunks.length * budget +
    estimateTokens(finalPrompt) +
    chunks.length * NOTES_ESTIMATED_TOKENS +
    FINAL_OUTPUT_TOKENS;
  const estimatedSeconds =
    (Math.max(0, requestedTokens - tpm) / tpm) * 60 +
    (chunks.length + 1) * SECONDS_PER_CALL;

  if (
    chunks.length * NOTES_ESTIMATED_TOKENS > finalInputMax ||
    estimatedSeconds * 1000 > deadline - Date.now()
  ) {
    const words = text.trim().split(/\s+/).length;
    throw tooLargeError(
      `Ce transcript est trop long pour être résumé en une fois (environ ${words} mots). Découpe ta note en plusieurs parties plus courtes et résume-les une par une.`,
      `${chunks.length} parties, ${Math.round(estimatedSeconds)} s estimées à ${tpm} tokens/min.`,
    );
  }

  // Séquentiel : en parallèle, les parties se disputeraient le même quota.
  const notes: string[] = [];
  for (const chunk of chunks) {
    notes.push(await call(notesPrompt, wrapTranscript(chunk), NOTES_OUTPUT_TOKENS));
  }

  const combined = wrapNotes(notes);
  if (estimateTokens(combined) > finalInputMax) {
    throw truncatedError(`Notes trop volumineuses pour la synthèse (${notes.length} parties).`);
  }
  const summary = await call(finalPrompt, combined, FINAL_OUTPUT_TOKENS);
  return { summary, parts: chunks.length };
}
