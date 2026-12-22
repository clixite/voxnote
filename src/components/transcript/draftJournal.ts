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

/** Avec `savedText`, ne retire que si aucune saisie plus récente n'a été journalisée. */
export function clearDraft(noteId: string, savedText?: string): void {
  try {
    if (savedText !== undefined && readDraft(noteId) !== savedText) return;
    window.localStorage.removeItem(PREFIX + noteId);
  } catch {
    // idem
  }
}
