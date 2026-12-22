/**
 * Notes dont le serveur a confirmé la suppression mais dont la copie locale
 * n'est pas encore effacée. La suppression est acquise : leurs envois ne
 * doivent plus jamais repartir, même après un rechargement.
 *
 * `localStorage` et non IndexedDB : c'est précisément IndexedDB qui vient de
 * lâcher quand on écrit ici. La copie mémoire couvre un stockage bloqué.
 */
const PREFIX = "voxnote:server-deleted:";
const inMemory = new Set<string>();

export function markServerDeleted(noteId: string): void {
  inMemory.add(noteId);
  try {
    window.localStorage.setItem(PREFIX + noteId, "1");
  } catch {
    // Quota ou stockage bloqué.
  }
}

export function forgetServerDeleted(noteId: string): void {
  inMemory.delete(noteId);
  try {
    window.localStorage.removeItem(PREFIX + noteId);
  } catch {
    // idem
  }
}

export function listServerDeleted(): string[] {
  const ids = new Set(inMemory);
  try {
    for (const key of Object.keys(window.localStorage)) {
      if (key.startsWith(PREFIX)) ids.add(key.slice(PREFIX.length));
    }
  } catch {
    // idem
  }
  return [...ids];
}
