"use client";

import { useCallback, useState } from "react";

import type { Note, Segment, Transcript } from "@/types/notes";

import { readForced, writeForced } from "./draftJournal";

export interface ForcedTranscription {
  /** Passages dont la reprise a été demandée et dont le résultat reste à montrer. */
  forcedIds: ReadonlySet<string>;
  /** Demandes faites depuis l'ouverture de la page : bloque le second clic. */
  requested: ReadonlySet<string>;
  /** Passages dont la demande n'a pas pu être enregistrée. */
  rejected: ReadonlySet<string>;
  announcement: string;
  /** `undefined` : la file ne tourne pas dans cet onglet. */
  force: ((segmentId: string) => void) | undefined;
  forget: (segmentId: string) => void;
  /** À appeler à chaque relecture du store. */
  settle: (note: Note, segments: readonly Segment[], transcripts: readonly Transcript[]) => void;
}

/**
 * Suivi des « Transcrire quand même ». La liste est persistée : si le texte a
 * été modifié à la main, le résultat n'est pas fusionné et doit rester proposé
 * après un rechargement.
 */
export function useForcedTranscription(
  noteId: string,
  forceTranscribe: ((segmentId: string) => Promise<void>) | undefined,
): ForcedTranscription {
  const [ids, setIds] = useState<string[]>(() => readForced(noteId));
  const [requested, setRequested] = useState<ReadonlySet<string>>(new Set<string>());
  const [rejected, setRejected] = useState<ReadonlySet<string>>(new Set<string>());
  const [announcement, setAnnouncement] = useState("");

  const forget = useCallback(
    (segmentId: string) => {
      // Relu dans le stockage : la mise à jour ne dépend d'aucun rendu.
      const next = readForced(noteId).filter((id) => id !== segmentId);
      writeForced(noteId, next);
      setIds(next);
    },
    [noteId],
  );

  const settle = useCallback<ForcedTranscription["settle"]>(
    (note, segments, transcripts) => {
      // Texte jamais modifié : le passage retrouvé y apparaît de lui-même.
      if (note.textEdited) return;
      for (const id of readForced(noteId)) {
        const segment = segments.find((s) => s.id === id);
        if (!segment || segment.silent || segment.status !== "done") continue;
        if (!transcripts.some((t) => t.seq === segment.seq && t.text.trim())) continue;
        setAnnouncement(`Le texte du passage ${segment.seq + 1} a été ajouté à la note.`);
        forget(id);
      }
    },
    [noteId, forget],
  );

  function force(segmentId: string) {
    if (!forceTranscribe) return;
    const next = [...new Set([...readForced(noteId), segmentId])];
    writeForced(noteId, next);
    setIds(next);
    setRequested((set) => new Set(set).add(segmentId));
    setRejected((set) => new Set([...set].filter((id) => id !== segmentId)));
    setAnnouncement("Transcription demandée.");
    forceTranscribe(segmentId).catch(() => {
      forget(segmentId);
      setRequested((set) => new Set([...set].filter((id) => id !== segmentId)));
      setRejected((set) => new Set(set).add(segmentId));
      setAnnouncement("");
    });
  }

  return {
    forcedIds: new Set(ids),
    requested,
    rejected,
    announcement,
    force: forceTranscribe ? force : undefined,
    forget,
    settle,
  };
}
