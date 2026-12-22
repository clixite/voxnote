/**
 * Suppressions demandées mais pas terminées. Les envois de ces notes ne doivent
 * plus repartir, même après un rechargement : quand l'issue est inconnue, on
 * choisit l'option qui ne remet pas de données en ligne.
 *
 * - `unconfirmed` : le `DELETE` est parti, aucune réponse ne l'a tranché ;
 * - `confirmed` : audio supprimé du serveur, copie locale encore là.
 *
 * `localStorage` et non IndexedDB : c'est parfois IndexedDB qui vient de lâcher
 * quand on écrit ici. La copie mémoire couvre un stockage bloqué.
 */
export type PendingDeletion = "unconfirmed" | "confirmed";

const PREFIX = "voxnote:pending-deletion:";
const inMemory = new Map<string, PendingDeletion>();

export function setPendingDeletion(noteId: string, state: PendingDeletion): void {
  inMemory.set(noteId, state);
  try {
    window.localStorage.setItem(PREFIX + noteId, state);
  } catch {
    // Quota ou stockage bloqué.
  }
}

export function forgetPendingDeletion(noteId: string): void {
  inMemory.delete(noteId);
  try {
    window.localStorage.removeItem(PREFIX + noteId);
  } catch {
    // idem
  }
}

export function getPendingDeletion(noteId: string): PendingDeletion | undefined {
  try {
    const stored = window.localStorage.getItem(PREFIX + noteId);
    if (stored === "unconfirmed" || stored === "confirmed") return stored;
  } catch {
    // idem
  }
  return inMemory.get(noteId);
}

export function listPendingDeletions(): string[] {
  const ids = new Set(inMemory.keys());
  try {
    for (const key of Object.keys(window.localStorage)) {
      if (key.startsWith(PREFIX)) ids.add(key.slice(PREFIX.length));
    }
  } catch {
    // idem
  }
  return [...ids];
}
