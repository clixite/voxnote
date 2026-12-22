import Link from "next/link";

import type { Completeness } from "./transcript";

export interface CompletenessNoticeProps {
  completeness: Completeness;
  textEdited: boolean;
}

function passages(count: number): string {
  return `${count} passage${count > 1 ? "s" : ""}`;
}

/** Avertit tant que le texte affiché n'est pas la totalité de l'enregistrement. */
export default function CompletenessNotice({ completeness, textEdited }: CompletenessNoticeProps) {
  const { complete, total, done, pending, failed, recording } = completeness;
  if (complete) return null;

  return (
    <div
      data-testid="incomplete-notice"
      className="rounded-lg border border-amber-400 bg-amber-950 px-4 py-3 text-sm text-amber-100"
    >
      <p className="font-semibold">Attention : ce texte est incomplet.</p>
      {total > 0 && (
        <p>
          {done} sur {passages(total)} transcrit{done > 1 ? "s" : ""}.
        </p>
      )}
      {recording && <p>L&apos;enregistrement n&apos;est pas marqué comme terminé.</p>}
      {pending > 0 && <p>Encore en cours d&apos;envoi ou de transcription : {passages(pending)}.</p>}
      {failed > 0 && <p>En erreur : {passages(failed)}.</p>}
      {total === 0 && !recording && <p>Aucun texte complet n&apos;est disponible pour cette note.</p>}
      {textEdited && (
        <p>Tu as modifié le texte : les passages transcrits ensuite n&apos;y seront pas ajoutés.</p>
      )}
      {(pending > 0 || failed > 0) && (
        <p>
          L&apos;envoi avance depuis{" "}
          <Link href="/" className="font-medium underline">
            l&apos;écran d&apos;accueil
          </Link>
          .
        </p>
      )}
    </div>
  );
}
