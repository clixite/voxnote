/**
 * Journal synchrone de la dernière saisie non confirmée d'une note.
 *
 * IndexedDB est asynchrone : une écriture lancée au `pagehide` n'aboutit pas
 * forcément avant le déchargement. `localStorage.setItem` est terminé quand il
 * rend la main. La saisie y est donc posée avant l'écriture IndexedDB, retirée
 * une fois celle-ci confirmée, et rejouée à l'ouverture suivante de la note.
 * IndexedDB reste la source de vérité. Best-effort : stockage bloqué ou plein,
 * on retombe sur la seule écriture IndexedDB.
 */
const PREFIX = "voxnote:note-draft:";
/** Passages muets dont la transcription a été demandée (identifiants seulement, aucun contenu). */
const FORCED_PREFIX = "voxnote:note-forced:";

/** Clé du journal des retouches du résumé, distincte de celle du texte. */
export function summaryDraftKey(noteId: string): string {
  return `${noteId}:summary`;
}

export function readForced(noteId: string): string[] {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(FORCED_PREFIX + noteId) ?? "[]");
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

export function writeForced(noteId: string, segmentIds: readonly string[]): void {
  try {
    if (segmentIds.length === 0) window.localStorage.removeItem(FORCED_PREFIX + noteId);
    else window.localStorage.setItem(FORCED_PREFIX + noteId, JSON.stringify(segmentIds));
  } catch {
    // Stockage bloqué : le suivi ne survivra pas à un rechargement.
  }
}

export function readDraft(noteId: string): string | null {
  try {
    return window.localStorage.getItem(PREFIX + noteId);
  } catch {
    return null;
  }
}

export function writeDraft(noteId: string, text: string): void {
  try {
    window.localStorage.setItem(PREFIX + noteId, text);
  } catch {
    // Quota ou stockage bloqué.
  }
}

/**
 * Avec `savedText`, ne retire que si aucune saisie plus récente n'a été
 * journalisée. Sans, la note disparaît : tout ce qui la concerne est effacé.
 */
export function clearDraft(noteId: string, savedText?: string): void {
  try {
    if (savedText !== undefined && readDraft(noteId) !== savedText) return;
    window.localStorage.removeItem(PREFIX + noteId);
    if (savedText === undefined) {
      window.localStorage.removeItem(PREFIX + summaryDraftKey(noteId));
      writeForced(noteId, []);
    }
  } catch {
    // idem
  }
}
