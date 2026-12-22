/**
 * Contrat du résumé. Les types de requête et de réponse sont destinés à
 * rejoindre `src/types/api.ts` (contrat figé par l'orchestrateur) : ils vivent
 * ici en attendant.
 */

import type { LangSetting } from "@/types/notes";

export const SUMMARY_TEMPLATE_IDS = ["reunion", "entretien", "idees", "cours"] as const;
export type SummaryTemplateId = (typeof SUMMARY_TEMPLATE_IDS)[number];

export type SummaryProviderId = "groq";

export interface SummaryRequestBody {
  noteId: string;
  text: string;
  template: SummaryTemplateId;
  /** `auto` = le résumé est rédigé dans la langue du transcript. */
  lang: LangSetting;
}

export interface SummaryResponseBody {
  noteId: string;
  template: SummaryTemplateId;
  /** Markdown simple : titres `##` et listes `-`. */
  summary: string;
  lang: LangSetting;
  provider: SummaryProviderId;
  model: string;
  /** 1 = résumé en une passe ; au-delà, synthèse de `parts` parties. */
  parts: number;
}

export interface CompletionInput {
  system: string;
  user: string;
  /** Plafond de sortie, raisonnement du modèle compris. */
  maxOutputTokens: number;
  signal?: AbortSignal;
}

export interface SummaryProvider {
  readonly id: SummaryProviderId;
  readonly model: string;
  /** Renvoie un texte COMPLET, ou lève une `SummaryError`. Jamais de texte tronqué. */
  complete(input: CompletionInput): Promise<string>;
}
