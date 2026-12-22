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
 * Les envois ne sont relancés que si l'on sait que rien n'a été supprimé :
 * navigateur hors ligne avant l'envoi, ou refus portant le corps d'erreur JSON
 * de l'application. Tout le reste (502/504 d'un proxy, coupure pendant la
 * requête, délai dépassé) laisse l'issue inconnue et rien n'est renvoyé. Après
 * un succès, un nouvel essai ne fait que le nettoyage local.
 */
import {
  forgetPendingDeletion,
  getPendingDeletion,
  setPendingDeletion,
} from "@/components/pendingCleanup";
import { clearDraft } from "@/components/transcript/draftJournal";
import { cancelNoteUploads, restoreNoteUploads } from "@/hooks/useUploadQueue";
import type { ApiErrorBody, ApiErrorCode } from "@/types/api";
import type { NoteStore } from "@/types/notes";

export type DeleteNoteFn = (noteId: string) => Promise<void>;

const UNCONFIRMED_MESSAGE =
  "La suppression n'a pas pu être confirmée : l'audio est peut-être déjà supprimé du serveur, il ne sera pas renvoyé. Vérifie ta connexion, puis réessaie.";
const OFFLINE_MESSAGE =
  "Pas de connexion : la demande de suppression n'est pas partie et la note est intacte. Réessaie une fois en ligne.";
const UPLOAD_STUCK_MESSAGE =
  "Un envoi audio de cette note ne se termine pas, le réseau est sans doute trop lent. Réessaie quand la connexion sera meilleure.";
const LOCAL_CLEANUP_MESSAGE =
  "L'audio a bien été supprimé du serveur, mais la copie sur cet appareil n'a pas pu être effacée. Réessaie pour terminer le nettoyage.";

/** La demande de jeton d'envoi n'est pas interruptible : on n'attend pas indéfiniment. */
export const CANCEL_UPLOADS_TIMEOUT_MS = 30_000;

export const DELETE_TIMEOUT_MS = 30_000;

/** Aucune réponse n'a tranché : le serveur a peut-être déjà supprimé l'audio. */
export class UnconfirmedDeletionError extends Error {
  constructor(detail?: string) {
    super(detail ? `${UNCONFIRMED_MESSAGE} ${detail}` : UNCONFIRMED_MESSAGE);
    this.name = "UnconfirmedDeletionError";
  }
}

/** Le serveur a supprimé l'audio, seul l'effacement sur l'appareil reste à faire. */
export class LocalCleanupError extends Error {
  constructor() {
    super(LOCAL_CLEANUP_MESSAGE);
    this.name = "LocalCleanupError";
  }
}

// Exhaustif par le type : un code ajouté au contrat doit l'être ici.
const APP_ERROR_CODES: Record<ApiErrorCode, true> = {
  UNAUTHENTICATED: true,
  BAD_REQUEST: true,
  PAYLOAD_TOO_LARGE: true,
  RATE_LIMITED: true,
  AUDIO_UNREADABLE: true,
  PROVIDER_QUOTA: true,
  PROVIDER_UNAVAILABLE: true,
  SERVER_MISCONFIGURED: true,
};

/**
 * Le message du refus si c'est NOTRE application qui a répondu, sinon
 * `undefined` (proxy, portail captif...). `retryable` n'est pas exigé : le 401
 * du middleware ne le porte pas.
 */
async function readAppRefusal(response: Response): Promise<string | undefined> {
  try {
    const body = (await response.json()) as Partial<ApiErrorBody> | null;
    if (body?.error && Object.hasOwn(APP_ERROR_CODES, body.error) && body.message) {
      return body.message;
    }
  } catch {
    // Pas du JSON.
  }
  return undefined;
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
  /** `undefined` si le serveur a confirmé, sinon le message de son refus. */
  async function deleteOnServer(noteId: string): Promise<string | undefined> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DELETE_TIMEOUT_MS);
    try {
      let response: Response;
      try {
        response = await fetchImpl(`/api/notes/${noteId}`, {
          method: "DELETE",
          signal: controller.signal,
        });
      } catch {
        throw new UnconfirmedDeletionError();
      }
      if (response.ok) return undefined;

      const refusal = await readAppRefusal(response);
      if (refusal === undefined) throw new UnconfirmedDeletionError();
      return refusal;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Envois bloqués, puis `DELETE`. Ne rend la main que si le serveur a confirmé. */
  async function deleteRemote(noteId: string): Promise<void> {
    // Une tentative précédente restée sans réponse a pu aboutir : dès lors, plus
    // aucun échec ne permet de relancer les envois.
    const wasUnknown = getPendingDeletion(noteId) === "unconfirmed";
    try {
      await cancelUploadsWithin(noteId, CANCEL_UPLOADS_TIMEOUT_MS);
    } catch (error) {
      if (wasUnknown) throw new UnconfirmedDeletionError();
      // Sans ça, la note resterait bloquée hors de la file jusqu'au rechargement.
      restoreNoteUploads(noteId);
      throw error;
    }

    // Hors ligne avant le départ : la requête n'atteindra personne. C'est la seule
    // coupure sûre, une connexion perdue en cours de route reste une inconnue.
    if (!navigator.onLine) {
      if (wasUnknown) throw new UnconfirmedDeletionError();
      restoreNoteUploads(noteId);
      throw new Error(OFFLINE_MESSAGE);
    }

    // Écrit AVANT le départ : un rechargement pendant la requête laisse aussi l'issue inconnue.
    setPendingDeletion(noteId, "unconfirmed");
    const refusal = await deleteOnServer(noteId);
    if (refusal !== undefined) {
      if (wasUnknown) throw new UnconfirmedDeletionError(refusal);
      forgetPendingDeletion(noteId);
      restoreNoteUploads(noteId);
      throw new Error(refusal);
    }
    setPendingDeletion(noteId, "confirmed");
  }

  return async function deleteNote(noteId: string): Promise<void> {
    if (getPendingDeletion(noteId) === "confirmed") {
      // Nouvel essai après un échec local : on maintient seulement le blocage.
      void cancelNoteUploads(noteId);
    } else {
      await deleteRemote(noteId);
    }

    // RGPD : le brouillon de secours contient lui aussi le texte.
    clearDraft(noteId);
    try {
      await store.deleteNote(noteId);
    } catch {
      // Le détail technique (en anglais) n'aiderait personne à l'écran.
      throw new LocalCleanupError();
    }
    forgetPendingDeletion(noteId);
  };
}
