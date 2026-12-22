/**
 * Sélection du fournisseur de résumé par `SUMMARY_PROVIDER` (défaut : `groq`),
 * lue à chaque requête. Une valeur inconnue échoue explicitement : jamais de
 * repli silencieux qui enverrait le texte ailleurs que prévu.
 */

import { misconfiguredError } from "./errors";
import { createGroqSummaryProvider } from "./providers/groq";
import type { SummaryProvider } from "./types";

export function getSummaryProvider(): SummaryProvider {
  const id = process.env.SUMMARY_PROVIDER || "groq";
  if (id !== "groq") {
    throw misconfiguredError(`SUMMARY_PROVIDER="${id}" inconnu. Valeur acceptée : groq.`);
  }
  return createGroqSummaryProvider();
}
