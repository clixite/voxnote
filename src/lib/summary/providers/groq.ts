/**
 * Résumé via Groq (`/chat/completions`, compatible OpenAI), avec la même clé
 * `GROQ_API_KEY` que la transcription : aucun nouveau destinataire de données.
 *
 * Le modèle est configurable par `SUMMARY_MODEL` : le catalogue Groq change
 * vite (les modèles Llama ont été retirés le 16/08/2026).
 */

import {
  misconfiguredError,
  quotaError,
  SummaryError,
  tooLargeError,
  truncatedError,
  unavailableError,
} from "../errors";
import type { CompletionInput, SummaryProvider } from "../types";

export const DEFAULT_GROQ_SUMMARY_MODEL = "openai/gpt-oss-120b";

const ENDPOINT = "https://api.groq.com/openai/v1/chat/completions";

interface GroqErrorBody {
  error?: { message?: string; type?: string; code?: string };
}

interface GroqCompletionBody {
  choices?: { finish_reason?: string; message?: { content?: string | null } }[];
}

async function translateHttpError(response: Response, model: string): Promise<SummaryError> {
  let body: GroqErrorBody | undefined;
  try {
    body = (await response.json()) as GroqErrorBody;
  } catch {
    body = undefined;
  }
  const code = body?.error?.code ?? "";
  const message = body?.error?.message ?? "";
  const detail = `groq (${model}) a répondu ${response.status} ${code} : ${message.slice(0, 300)}`;

  if (response.status === 401 || response.status === 403) {
    return misconfiguredError(detail);
  }
  if (response.status === 404 || /model_(not_found|decommissioned)/.test(code)) {
    return misconfiguredError(`Modèle indisponible, vérifie SUMMARY_MODEL. ${detail}`);
  }
  // 413 : la requête dépasse à elle seule la limite de tokens par minute.
  if (response.status === 413 || code === "context_length_exceeded") {
    return tooLargeError(
      "Ce texte est trop long pour le service de résumé. Découpe ta note en deux, puis résume chaque moitié.",
      `${detail} Vérifie SUMMARY_TOKENS_PER_MINUTE.`,
    );
  }
  if (response.status === 429) {
    const daily = /per day|\((TPD|RPD)\)/i.test(message);
    const seconds = Number(response.headers.get("retry-after") ?? Number.NaN);
    return quotaError(
      !daily,
      detail,
      Number.isFinite(seconds) ? Math.ceil(seconds * 1000) : undefined,
    );
  }
  if (response.status >= 500 || response.status === 408 || response.status === 498) {
    return unavailableError(detail);
  }
  // Autre refus 4xx : rejouer la même requête ne changera rien.
  return misconfiguredError(detail);
}

export function createGroqSummaryProvider(fetchImpl?: typeof fetch): SummaryProvider {
  const model = process.env.SUMMARY_MODEL || DEFAULT_GROQ_SUMMARY_MODEL;

  return {
    id: "groq",
    model,
    async complete({ system, user, maxOutputTokens, signal }: CompletionInput) {
      const apiKey = process.env.GROQ_API_KEY;
      if (!apiKey) throw misconfiguredError("GROQ_API_KEY est manquant.");

      let response: Response;
      let body: GroqCompletionBody;
      try {
        response = await (fetchImpl ?? fetch)(ENDPOINT, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model,
            messages: [
              { role: "system", content: system },
              { role: "user", content: user },
            ],
            temperature: 0.2,
            max_completion_tokens: maxOutputTokens,
            // Paramètres propres aux gpt-oss : refusés par d'autres modèles.
            ...(model.startsWith("openai/gpt-oss")
              ? { reasoning_effort: "low", include_reasoning: false }
              : {}),
          }),
          signal,
        });
        if (!response.ok) throw await translateHttpError(response, model);
        body = (await response.json()) as GroqCompletionBody;
      } catch (error) {
        if (error instanceof SummaryError) throw error;
        throw unavailableError(`Échec de l'appel à groq : ${(error as Error).message}`);
      }

      const choice = body.choices?.[0];
      if (choice?.finish_reason === "length") {
        throw truncatedError(`groq (${model}) : sortie coupée à ${maxOutputTokens} tokens.`);
      }
      const content = choice?.message?.content?.trim();
      if (!content) throw unavailableError(`groq (${model}) : réponse vide.`);
      return content;
    },
  };
}
