/**
 * Clôt une note que plus personne n'enregistre, pour qu'elle reçoive un jour son
 * texte.
 *
 * Passer la note en `processing` ne suffit pas toujours : la file d'upload ne
 * recalcule une note (`syncNote`) qu'après avoir traité l'un de ses segments. Si
 * tous sont déjà transcrits, elle n'y reviendra jamais — il faut donc assembler
 * le texte ici.
 */
import { deriveNoteRollup } from "@/lib/upload/noteRollup";
import type { Note, NoteStore } from "@/types/notes";

export interface FinalizeNoteOptions {
  /**
   * Supprime une note sans aucun segment. À n'utiliser que lorsqu'aucune
   * écriture de segment ne peut plus arriver.
   */
  discardIfEmpty?: boolean;
}

export async function finalizeNote(
  store: NoteStore,
  noteId: string,
  options: FinalizeNoteOptions = {},
): Promise<void> {
  const note = await store.getNote(noteId);
  if (!note || (note.status !== "recording" && note.status !== "processing")) return;

  // Écrit AVANT de lire les segments : un segment terminé par la file entre les
  // deux est alors vu soit par elle, soit par la lecture ci-dessous.
  if (note.status === "recording") {
    await store.updateNoteWith(noteId, (current) =>
      current.status === "recording" ? { status: "processing" } : null,
    );
  }

  const [segments, transcripts] = await Promise.all([
    store.listSegments(noteId),
    store.listTranscripts(noteId),
  ]);
  if (segments.length === 0) {
    if (options.discardIfEmpty) await store.deleteNote(noteId);
    return;
  }

  // Tant qu'un segment est en route, la file garde la main sur la note.
  const rollup = deriveNoteRollup(segments, transcripts);
  if (!rollup || rollup.status === "processing") return;

  await store.updateNoteWith(noteId, (current) => {
    // Plus en `processing` : la file l'a close, ou l'enregistrement a repris.
    if (current.status !== "processing") return null;
    const patch: Partial<Omit<Note, "id">> = { status: rollup.status };
    if (rollup.text !== undefined && !current.textEdited) patch.text = rollup.text;
    return patch;
  });
}
