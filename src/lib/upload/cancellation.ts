/**
 * Annulation des envois d'une note (RGPD : plus aucun audio ne doit partir
 * vers le stockage une fois sa suppression demandée).
 *
 * Le registre est partagé par TOUTES les files d'un même onglet, pas tenu par
 * une instance : `UploadQueue.stop()` n'interrompt pas ce qui est en vol, donc
 * une file démontée (autre onglet qui enregistre) peut encore avoir un envoi en
 * cours, qu'il faut pouvoir couper et attendre.
 *
 * Portée : cet onglet seulement. Un envoi en vol dans un autre onglet n'est pas
 * atteint.
 */
export class NoteCancellations {
  private readonly cancelled = new Set<string>();
  private readonly controllers = new Map<string, AbortController>();
  private readonly work = new Map<string, Set<Promise<unknown>>>();
  private readonly restoreListeners = new Set<() => void>();

  isCancelled(noteId: string): boolean {
    return this.cancelled.has(noteId);
  }

  /** Exécute un travail réseau d'une note, interruptible par `cancel` et attendu par lui. */
  run(noteId: string, work: (signal: AbortSignal) => Promise<void>): Promise<void> {
    let controller = this.controllers.get(noteId);
    if (!controller) {
      controller = new AbortController();
      this.controllers.set(noteId, controller);
    }
    if (this.cancelled.has(noteId)) controller.abort();

    const running = this.work.get(noteId) ?? new Set<Promise<unknown>>();
    this.work.set(noteId, running);
    const promise: Promise<void> = work(controller.signal).finally(() => {
      running.delete(promise);
    });
    running.add(promise);
    return promise;
  }

  /**
   * Interdit toute nouvelle prise en charge de la note, interrompt ce qui est
   * en vol, et ne se résout que lorsque plus rien ne l'est.
   */
  async cancel(noteId: string): Promise<void> {
    this.cancelled.add(noteId);
    this.controllers.get(noteId)?.abort();
    const running = this.work.get(noteId);
    while (running && running.size > 0) {
      await Promise.allSettled([...running]);
    }
  }

  /** Lève l'interdiction : à appeler quand la suppression a échoué. */
  restore(noteId: string): void {
    if (!this.cancelled.delete(noteId)) return;
    this.controllers.delete(noteId);
    for (const listener of this.restoreListeners) listener();
  }

  onRestore(listener: () => void): () => void {
    this.restoreListeners.add(listener);
    return () => this.restoreListeners.delete(listener);
  }
}

/** Le registre de cet onglet, utilisé par défaut par toutes les files. */
export const tabNoteCancellations = new NoteCancellations();
