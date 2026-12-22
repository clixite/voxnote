import type { Segment, Transcript } from "@/types/notes";

import type { ForcedTranscription } from "./useForcedTranscription";

export interface SilentPassagesProps {
  segments: readonly Segment[];
  transcripts: readonly Transcript[];
  textEdited: boolean;
  offline: boolean;
  forced: ForcedTranscription;
  /** Ajoute à la fin du texte modifié à la main un passage retrouvé. */
  onAppend: (segmentId: string, text: string) => void;
}

/**
 * Passages sans son détecté, et suivi de ceux qu'on transcrit quand même. Rien
 * n'est cassé : ton neutre, jamais celui d'une erreur.
 */
export default function SilentPassages({
  segments,
  transcripts,
  textEdited,
  offline,
  forced,
  onAppend,
}: SilentPassagesProps) {
  const allSilent = segments.length > 0 && segments.every((s) => s.silent);
  const rows = segments.flatMap((segment) => {
    const number = segment.seq + 1;
    const tracked = forced.forcedIds.has(segment.id);

    if (segment.silent && !forced.requested.has(segment.id)) {
      return (
        <li key={segment.id} className="notice tone-neutral">
          <p>
            <span className="text-ink font-semibold">Passage {number} : </span>
            aucun son détecté sur ce passage.
          </p>
          {textEdited && (
            <p>
              Tu as modifié le texte : ce qui sera retrouvé ne s&apos;y ajoutera pas tout seul. Il
              s&apos;affichera ici et tu pourras l&apos;ajouter à la fin.
            </p>
          )}
          {forced.rejected.has(segment.id) && (
            <p role="alert" className="notice tone-danger">
              La demande n&apos;a pas pu être enregistrée sur cet appareil. Ton audio est conservé :
              réessaie.
            </p>
          )}
          <button
            type="button"
            disabled={!forced.force}
            aria-label={`Transcrire quand même le passage ${number}`}
            onClick={() => forced.force?.(segment.id)}
            className="btn btn-secondary self-start"
          >
            Transcrire quand même
          </button>
        </li>
      );
    }

    // En erreur : FailedPassages prend le relais, avec « Réessayer ».
    if ((!segment.silent && !tracked) || segment.status === "error") return [];

    if (segment.silent || segment.status !== "done") {
      return (
        <li key={segment.id} className="notice tone-info">
          <p className="font-semibold">Passage {number} : transcription en cours…</p>
          <p>
            {offline
              ? "Tu es hors ligne : elle partira au retour du réseau."
              : "Ça peut prendre quelques secondes."}
          </p>
          <button type="button" disabled className="btn btn-secondary self-start">
            En cours…
          </button>
        </li>
      );
    }

    const recovered = transcripts.find((t) => t.seq === segment.seq)?.text.trim();
    if (!recovered) {
      return (
        <li key={segment.id} className="notice tone-neutral">
          <p>
            <span className="text-ink font-semibold">Passage {number} : </span>
            la transcription n&apos;a trouvé aucune parole.
          </p>
          <button
            type="button"
            onClick={() => forced.forget(segment.id)}
            className="btn btn-secondary self-start"
          >
            D&apos;accord
          </button>
        </li>
      );
    }
    // Texte jamais modifié : déjà visible dans la note.
    if (!textEdited) return [];

    return (
      <li key={segment.id} className="notice tone-info">
        <p className="font-semibold">Passage {number} : texte retrouvé, pas encore ajouté.</p>
        <p>Tu avais modifié le texte, je n&apos;y touche pas sans ton accord.</p>
        <blockquote
          tabIndex={0}
          aria-label={`Texte retrouvé du passage ${number}`}
          className="rounded-field bg-surface text-body text-ink max-h-40 overflow-y-auto px-3 py-2 whitespace-pre-wrap"
        >
          {recovered}
        </blockquote>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => onAppend(segment.id, recovered)}
            className="btn btn-secondary"
          >
            Ajouter à la fin du texte
          </button>
          <button type="button" onClick={() => forced.forget(segment.id)} className="btn btn-quiet">
            Ne pas ajouter
          </button>
        </div>
      </li>
    );
  });

  return (
    <>
      {/* Toujours présent, pour que les changements soient annoncés. */}
      <p aria-live="polite" className="sr-only">
        {forced.announcement}
      </p>
      {allSilent && (
        <div className="notice tone-neutral">
          <h2 className="text-body text-ink font-semibold">
            Aucun son détecté sur cet enregistrement
          </h2>
          <p>
            C&apos;est pour ça qu&apos;il n&apos;y a pas de texte : rien n&apos;a été envoyé à la
            transcription. Ton audio est conservé sur cet appareil.
          </p>
          <p>
            Pour capter une vidéo ou une réunion qui joue sur ton ordinateur, choisis « Son de
            l&apos;ordinateur » ou « Micro + ordinateur » avant d&apos;enregistrer, et coche « Partager
            aussi l&apos;audio ».
          </p>
          <p>Tu penses qu&apos;il y avait du son ? Transcris quand même.</p>
        </div>
      )}
      {rows.length > 0 && (
        <ul aria-label="Passages sans son détecté" className="flex flex-col gap-2">
          {rows}
          {!forced.force && (
            <li className="text-meta text-ink-muted">
              La transcription sera possible dès que l&apos;enregistrement dans l&apos;autre onglet sera
              terminé.
            </li>
          )}
        </ul>
      )}
    </>
  );
}
