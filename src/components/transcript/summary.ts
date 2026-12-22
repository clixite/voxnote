/** Logique pure du résumé : libellés, découpage du Markdown et texte à coller. */
import type { NoteSummary, SummaryTemplateId } from "@/types/notes";

export const TEMPLATE_LABELS: Record<SummaryTemplateId, { label: string; hint: string }> = {
  reunion: { label: "Réunion", hint: "Décisions et actions à faire" },
  entretien: { label: "Entretien", hint: "Sujets, réponses, points à creuser" },
  idees: { label: "Idées en vrac", hint: "Regroupées par thème" },
  cours: { label: "Cours ou conférence", hint: "Plan, notions clés, à retenir" },
};

export type Block =
  | { kind: "heading"; text: string }
  | { kind: "list"; items: Array<{ text: string; nested: boolean }> }
  | { kind: "paragraph"; text: string };

/**
 * Les templates ne demandent que des titres `##` et des listes `-`. Tout le
 * reste est rendu comme du texte brut : rien n'est interprété comme du HTML.
 */
export function parseMarkdown(markdown: string): Block[] {
  const blocks: Block[] = [];
  for (const line of markdown.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const heading = /^\s*#{1,6}\s+(.*)$/.exec(line);
    const item = /^(\s*)[-*]\s+(.*)$/.exec(line);
    if (heading) {
      blocks.push({ kind: "heading", text: (heading[1] ?? "").trim() });
    } else if (item) {
      const entry = { text: (item[2] ?? "").trim(), nested: (item[1] ?? "").length >= 2 };
      const last = blocks.at(-1);
      if (last?.kind === "list") last.items.push(entry);
      else blocks.push({ kind: "list", items: [entry] });
    } else {
      blocks.push({ kind: "paragraph", text: line.trim() });
    }
  }
  return blocks;
}

/**
 * Texte à coller dans un mail : sans les signes Markdown, et avec sa
 * provenance, pour que le destinataire ne le prenne pas pour un compte rendu
 * vérifié.
 */
export function summaryToShare(summary: NoteSummary): string {
  const body = summary.text
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, "")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .trim();
  const origin = summary.edited
    ? "Résumé rédigé par une IA à partir d'une transcription automatique, puis retouché. Il peut contenir des erreurs."
    : "Résumé rédigé par une IA à partir d'une transcription automatique. Il peut contenir des erreurs : à vérifier.";
  return `${body}\n\n${origin}`;
}
