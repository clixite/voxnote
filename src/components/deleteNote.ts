/**
 * Suppression d'une note : d'abord le serveur (`DELETE /api/notes/{id}`, qui
 * efface l'audio dans Vercel Blob), puis, SEULEMENT si ça a réussi, le local
 * (`NoteStore.deleteNote`, qui efface la note/ses segments/ses transcripts).
 *
 * Cet ordre est contractuel (voir `src/types/api.ts`, section
 * `DELETE /api/notes/[noteId]`) : les deux moitiés doivent réussir pour que
 * la suppression soit complète. Ne JAMAIS l'inverser — supprimer en local
 * avant de savoir si le serveur a réussi ferait disparaître la note de
 * l'écran en laissant son audio en ligne : une suppression qui *paraît*
 * complète sans l'être, pire qu'un échec visible.
 *
 * Avant tout cela, les envois de la note sont annulés et ATTENDUS : un envoi
 * encore en vol pendant le `DELETE` déposerait ensuite un blob que le serveur
 * n'a pas listé, donc de l'audio orphelin.
 *
 * Une fois le serveur confirmé, la suppression est acquise : les envois ne sont
 * plus jamais relancés, et un nouvel essai ne fait que le nettoyage local.
 */
import { forgetServerDeleted, listServerDeleted, markServerDeleted } from "@/components/pendingCleanup";
import { clearDraft } from "@/components/transcript/draftJournal";
import { cancelNoteUploads, restoreNoteUploads } from "@/hooks/useUploadQueue";
import type { ApiErrorBody } from "@/types/api";
import type { NoteStore } from "@/types/notes";

export type DeleteNoteFn = (noteId: string) => Promise<void>;

const NETWORK_ERROR_MESSAGE =
  "Impossible de contacter le serveur pour supprimer cette note. Vérifie ta connexion, puis réessaie.";
const GENERIC_ERROR_MESSAGE =
  "Impossible de supprimer cette note pour le moment. Réessaie dans un instant.";
const UPLOAD_STUCK_MESSAGE =
  "Un envoi audio de cette note ne se termine pas, le réseau est sans doute trop lent. Réessaie quand la connexion sera meilleure.";
const LOCAL_CLEANUP_MESSAGE =
  "L'audio a bien été supprimé du serveur, mais la copie sur cet appareil n'a pas pu être effacée. Réessaie pour terminer le nettoyage.";

/** La demande de jeton d'envoi n'est pas interruptible : on n'attend pas indéfiniment. */
export const CANCEL_UPLOADS_TIMEOUT_MS = 30_000;

/** Le serveur a supprimé l'audio, seul l'effacement sur l'appareil reste à faire. */
export class LocalCleanupError extends Error {
  constructor() {
    super(LOCAL_CLEANUP_MESSAGE);
    this.name = "LocalCleanupError";
  }
}

async function cancelUploadsWithin(noteId: string, timeoutMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(UPLOAD_STUCK_MESSAGE)), timeoutMs);
  });
  try {
    await Promise.race([cancelNoteUploads(noteId), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fabrique la fonction de suppression réelle, liée à un `NoteStore` donné.
 * `fetchImpl` n'est là que pour l'injection en test (même esprit que
 * `getUserMedia` dans `useRecorder`) ; en production c'est `fetch` global.
 */
export function createDeleteNote(store: NoteStore, fetchImpl: typeof fetch = fetch): DeleteNoteFn {
  async function deleteOnServer(noteId: string): Promise<void> {
    let response: Response;
    try {
      response = await fetchImpl(`/api/notes/${noteId}`, { method: "DELETE" });
    } catch {
      throw new Error(NETWORK_ERROR_MESSAGE);
    }

    if (!response.ok) {
      let message = GENERIC_ERROR_MESSAGE;
      try {
        const body = (await response.json()) as Partial<ApiErrorBody>;
        if (typeof body.message === "string" && body.message) message = body.message;
      } catch {
        // Réponse sans corps JSON exploitable : message générique.
      }
      throw new Error(message);
    }
  }

  return async function deleteNote(noteId: string): Promise<void> {
    if (listServerDeleted().includes(noteId)) {
      // Nouvel essai après un échec local : on maintient seulement le blocage.
      void cancelNoteUploads(noteId);
    } else {
      try {
        await cancelUploadsWithin(noteId, CANCEL_UPLOADS_TIMEOUT_MS);
        await deleteOnServer(noteId);
      } catch (error) {
        // Sans ça, la note resterait bloquée hors de la file jusqu'au rechargement.
        restoreNoteUploads(noteId);
        throw error;
      }
      markServerDeleted(noteId);
    }

    // RGPD : le brouillon de secours contient lui aussi le texte.
    clearDraft(noteId);
    try {
      await store.deleteNote(noteId);
    } catch {
      // Le détail technique (en anglais) n'aiderait personne à l'écran.
      throw new LocalCleanupError();
    }
    forgetServerDeleted(noteId);
  };
}
