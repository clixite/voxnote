/**
 * Présentation pure d'une note dans la liste : titre et état affiché. Tout est
 * dérivé de `Note.status` et `Note.text` — aucun second système d'états.
 */
import type { Note } from "@/types/notes";

const SNIPPET_MAX_WORDS = 6;
const SNIPPET_MAX_CHARS = 48;

export interface NoteStateDisplay {
  label: string;
  /** Forme distincte par état : l'information ne passe jamais par la couleur seule. */
  icon: string;
  hint: string;
  /** Titre de repli quand la note n'a pas encore de texte. */
  emptyText: string;
  className: string;
}

const DISPLAY = {
  recording: {
    label: "En cours d'enregistrement",
    icon: "●",
    hint: "Enregistrement ouvert dans un autre onglet.",
    emptyText: "Enregistrement en cours",
    className: "border-sky-400/60 text-sky-200",
  },
  // `status` reste "recording" quand la session n'a jamais été arrêtée
  // proprement : annoncer « en cours » serait alors un mensonge.
  interrupted: {
    label: "Enregistrement interrompu",
    icon: "■",
    hint: "Cette note n'a pas été terminée correctement.",
    emptyText: "Enregistrement non terminé",
    className: "border-orange-400/60 text-orange-200",
  },
  processing: {
    label: "Envoi ou transcription à terminer",
    icon: "…",
    hint: "Ça avance tout seul tant que VoxNote est ouverte.",
    emptyText: "Texte pas encore prêt",
    className: "border-violet-400/60 text-violet-200",
  },
  done: {
    label: "Terminée",
    icon: "✓",
    hint: "Prête à lire.",
    emptyText: "Aucune parole détectée",
    className: "border-emerald-400/60 text-emerald-200",
  },
  partial: {
    label: "Partielle",
    icon: "◐",
    hint: "Une partie du texte manque. Ouvre la note pour réessayer.",
    emptyText: "Texte incomplet",
    className: "border-amber-400/60 text-amber-200",
  },
  error: {
    label: "En erreur",
    icon: "!",
    hint: "Le texte n'a pas pu être obtenu. Ouvre la note pour réessayer.",
    emptyText: "Transcription impossible",
    className: "border-red-400/60 text-red-200",
  },
} satisfies Record<string, NoteStateDisplay>;

/** `isRecordingLive` : un onglet vivant détient réellement cette note. */
export function getNoteStateDisplay(note: Note, isRecordingLive: boolean): NoteStateDisplay {
  if (note.status === "recording" && !isRecordingLive) return DISPLAY.interrupted;
  return DISPLAY[note.status];
}

export function formatNoteDate(createdAt: number, now: number = Date.now()): string {
  const date = new Date(createdAt);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return new Intl.DateTimeFormat("fr-FR", {
    weekday: "short",
    day: "numeric",
    month: "long",
    ...(sameYear ? {} : { year: "numeric" }),
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function firstWords(text: string): string {
  // Un transcript peut faire des milliers de mots : on ne découpe que le début.
  const head = text.trim().slice(0, 400);
  if (!head) return "";
  const snippet = head
    .split(/\s+/)
    .slice(0, SNIPPET_MAX_WORDS)
    .join(" ")
    .slice(0, SNIPPET_MAX_CHARS)
    .trimEnd();
  return snippet.length < text.trim().length ? `${snippet}…` : snippet;
}

/**
 * Titre saisi s'il existe, sinon date + premiers mots. Le store met par défaut
 * la date ISO de création dans `title` : ce n'est pas un titre saisi.
 */
export function getNoteTitle(note: Note, state: NoteStateDisplay): string {
  const custom = note.title.trim();
  if (custom && custom !== new Date(note.createdAt).toISOString()) return custom;
  return `${formatNoteDate(note.createdAt)} — ${firstWords(note.text ?? "") || state.emptyText}`;
}
