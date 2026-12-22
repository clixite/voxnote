/**
 * Logique pure de la page de lecture d'une note : texte affiché, état de
 * complétude, titre et contenu des exports. Aucune dépendance à React.
 */
import { formatDuration } from "@/components/format";
import type { Note, Segment, Transcript } from "@/types/notes";

/** Assemble dans l'ordre des `seq`, jamais l'ordre d'arrivée. */
export function assembleTranscripts(transcripts: readonly Transcript[]): string {
  return [...transcripts]
    .sort((a, b) => a.seq - b.seq)
    .map((t) => t.text.trim())
    .filter((text) => text.length > 0)
    .join("\n\n");
}

/**
 * Une édition de l'utilisateur fait foi, même vide. Sinon on assemble depuis
 * les transcripts : sans édition, `Note.text` n'est qu'une copie écrite par la
 * file d'envoi, qui peut être en retard d'un passage. Il ne sert alors que
 * s'il n'y a aucun transcript.
 */
export function resolveNoteText(note: Note, transcripts: readonly Transcript[]): string {
  if (note.textEdited && note.text !== undefined) return note.text;
  if (transcripts.length > 0) return assembleTranscripts(transcripts);
  return note.text ?? "";
}

export interface Completeness {
  total: number;
  done: number;
  /** Segments dont l'envoi ou la transcription n'est pas terminé. */
  pending: number;
  failed: number;
  /** La note n'a pas été marquée comme arrêtée. */
  recording: boolean;
  complete: boolean;
}

/** Les segments font foi : `Note.status` ne sert qu'à repérer l'enregistrement en cours. */
export function getCompleteness(note: Note, segments: readonly Segment[]): Completeness {
  const total = segments.length;
  const done = segments.filter((s) => s.status === "done").length;
  const failed = segments.filter((s) => s.status === "error").length;
  const pending = total - done - failed;
  const recording = note.status === "recording";
  // Sans segment local, on se fie au statut : rien ne permet de dire mieux.
  const complete = total > 0 ? done === total && !recording : note.status === "done";
  return { total, done, pending, failed, recording, complete };
}

function formatDate(createdAt: number): string {
  return new Intl.DateTimeFormat("fr-BE", { dateStyle: "long", timeStyle: "short" }).format(
    createdAt,
  );
}

/** Le store pose une date ISO comme titre par défaut : illisible telle quelle. */
export function displayTitle(note: Note): string {
  const title = note.title.trim();
  if (!title || /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(title)) {
    return `Note du ${formatDate(note.createdAt)}`;
  }
  return title;
}

export function noteDetails(note: Note): string {
  return `${formatDate(note.createdAt)} · durée ${formatDuration(note.durationMs)}`;
}

const INCOMPLETE_NOTICE = "Transcription incomplète : il manque une partie du texte.";

export function buildTxt(text: string, complete: boolean): string {
  return complete ? text : `[${INCOMPLETE_NOTICE}]\n\n${text}`;
}

export function buildMarkdown(note: Note, text: string, complete: boolean): string {
  const lines = [
    `# ${displayTitle(note).replace(/\s+/g, " ")}`,
    "",
    `- Date : ${formatDate(note.createdAt)}`,
    `- Durée : ${formatDuration(note.durationMs)}`,
    "",
  ];
  if (!complete) lines.push(`> ${INCOMPLETE_NOTICE}`, "");
  lines.push(text, "");
  return lines.join("\n");
}

export function exportFileName(note: Note, extension: "txt" | "md"): string {
  const slug = displayTitle(note)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 60)
    .replace(/^-+|-+$/g, "");
  return `${slug || "note"}.${extension}`;
}

/** Au-delà, beaucoup de clients de messagerie tronquent ou refusent le lien. */
const MAILTO_MAX_LENGTH = 1800;

/**
 * Lien `mailto:`. Un texte trop long n'est jamais tronqué : le corps invite à
 * le coller depuis le presse-papiers.
 */
export function buildMailto(subject: string, text: string): { href: string; bodyIncluded: boolean } {
  const base = `mailto:?subject=${encodeURIComponent(subject)}&body=`;
  const full = base + encodeURIComponent(text);
  if (full.length <= MAILTO_MAX_LENGTH) return { href: full, bodyIncluded: true };
  return {
    href: base + encodeURIComponent("Colle ici le texte copié depuis VoxNote."),
    bodyIncluded: false,
  };
}
