import { beforeEach, describe, expect, it, vi } from "vitest";

import { createFakeNoteStore } from "@/lib/recorder/test-utils";

import {
  CANCEL_UPLOADS_TIMEOUT_MS,
  createDeleteNote,
  DELETE_TIMEOUT_MS,
  LocalCleanupError,
  UnconfirmedDeletionError,
} from "./deleteNote";
import { getPendingDeletion, listPendingDeletions } from "./pendingCleanup";

const uploads = vi.hoisted(() => ({
  cancelNoteUploads: vi.fn<(noteId: string) => Promise<void>>(),
  restoreNoteUploads: vi.fn<(noteId: string) => void>(),
}));
vi.mock("@/hooks/useUploadQueue", () => uploads);

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

describe("createDeleteNote", () => {
  beforeEach(() => {
    uploads.cancelNoteUploads.mockReset().mockResolvedValue(undefined);
    uploads.restoreNoteUploads.mockReset();
  });

  it("attend la fin de l'annulation des envois avant d'appeler le DELETE", async () => {
    const store = createFakeNoteStore();
    const note = await store.createNote({ lang: "fr" });
    let release!: () => void;
    uploads.cancelNoteUploads.mockReturnValue(new Promise<void>((resolve) => (release = resolve)));
    const fetchImpl = vi.fn(async () => jsonResponse(200, { deletedBlobs: 1 }));

    const deletion = createDeleteNote(store, fetchImpl as unknown as typeof fetch)(note.id);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(uploads.cancelNoteUploads).toHaveBeenCalledWith(note.id);
    expect(fetchImpl).not.toHaveBeenCalled();

    release();
    await deletion;

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(uploads.restoreNoteUploads).not.toHaveBeenCalled();
  });

  it.each([
    [401, { error: "UNAUTHENTICATED", message: "Session expirée. Reconnecte-toi." }],
    [502, { error: "PROVIDER_UNAVAILABLE", message: "Réessaie dans un instant.", retryable: true }],
  ])("refus %i avec le corps d'erreur de l'application : relance les envois", async (status, body) => {
    const store = createFakeNoteStore();
    const note = await store.createNote({ lang: "fr" });
    const fetchImpl = vi.fn(async () => jsonResponse(status, body));

    await expect(createDeleteNote(store, fetchImpl)(note.id)).rejects.toThrow(body.message);

    expect(uploads.restoreNoteUploads).toHaveBeenCalledWith(note.id);
    expect(getPendingDeletion(note.id)).toBeUndefined();
  });

  it.each([
    ["502 sans corps JSON", 502, undefined],
    ["504 sans corps JSON", 504, undefined],
    ["JSON d'un intermédiaire", 502, { error: "Bad Gateway", message: "upstream timeout" }],
  ])("%s : issue inconnue, aucun envoi relancé", async (_, status, body) => {
    const store = createFakeNoteStore();
    const note = await store.createNote({ lang: "fr" });
    const response = jsonResponse(status, body);
    if (body === undefined) response.json = () => Promise.reject(new SyntaxError("<html>"));

    await expect(createDeleteNote(store, vi.fn(async () => response))(note.id)).rejects.toThrow(
      UnconfirmedDeletionError,
    );

    expect(uploads.restoreNoteUploads).not.toHaveBeenCalled();
    expect(getPendingDeletion(note.id)).toBe("unconfirmed");
  });

  it("hors ligne avant l'envoi : aucune requête, envois relancés, note intacte", async () => {
    const store = createFakeNoteStore();
    const note = await store.createNote({ lang: "fr" });
    const onLine = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const fetchImpl = vi.fn<typeof fetch>();

    await expect(createDeleteNote(store, fetchImpl)(note.id)).rejects.toThrow(/pas de connexion/i);
    onLine.mockRestore();

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(uploads.restoreNoteUploads).toHaveBeenCalledWith(note.id);
    expect(getPendingDeletion(note.id)).toBeUndefined();
    expect(await store.getNote(note.id)).toBeDefined();
  });

  it("aucune réponse : ne relance rien, et une erreur au nouvel essai non plus", async () => {
    const store = createFakeNoteStore();
    const note = await store.createNote({ lang: "fr" });
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(jsonResponse(502, {}))
      .mockResolvedValueOnce(jsonResponse(200, { deletedBlobs: 0 }));
    const deleteNote = createDeleteNote(store, fetchImpl);

    await expect(deleteNote(note.id)).rejects.toThrow(UnconfirmedDeletionError);
    await expect(deleteNote(note.id)).rejects.toThrow(UnconfirmedDeletionError);

    expect(uploads.restoreNoteUploads).not.toHaveBeenCalled();
    expect(getPendingDeletion(note.id)).toBe("unconfirmed");
    expect(await store.getNote(note.id)).toBeDefined();

    await deleteNote(note.id);
    expect(await store.getNote(note.id)).toBeUndefined();
    expect(getPendingDeletion(note.id)).toBeUndefined();
  });

  it("délai dépassé : interrompt le DELETE sans relancer les envois", async () => {
    const store = createFakeNoteStore();
    const note = await store.createNote({ lang: "fr" });
    const fetchImpl = vi.fn(
      (_: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted")));
        }),
    );

    vi.useFakeTimers();
    try {
      const rejection = expect(createDeleteNote(store, fetchImpl)(note.id)).rejects.toThrow(
        UnconfirmedDeletionError,
      );
      await vi.advanceTimersByTimeAsync(DELETE_TIMEOUT_MS);
      await rejection;
    } finally {
      vi.useRealTimers();
    }

    expect(uploads.restoreNoteUploads).not.toHaveBeenCalled();
    expect(getPendingDeletion(note.id)).toBe("unconfirmed");
  });

  it("supprime en local seulement après un succès serveur, dans cet ordre", async () => {
    const store = createFakeNoteStore();
    const note = await store.createNote({ lang: "fr" });
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(`${init?.method} ${input}`);
      return jsonResponse(200, { deletedBlobs: 1 });
    });

    await createDeleteNote(store, fetchImpl as unknown as typeof fetch)(note.id);

    expect(calls).toEqual([`DELETE /api/notes/${note.id}`]);
    expect(await store.getNote(note.id)).toBeUndefined();
  });

  it("ne supprime PAS en local si le serveur échoue, et rejette avec le message du serveur", async () => {
    const store = createFakeNoteStore();
    const note = await store.createNote({ lang: "fr" });
    const fetchImpl = vi.fn(async () =>
      jsonResponse(502, {
        error: "PROVIDER_UNAVAILABLE",
        message: "Impossible de supprimer les fichiers audio pour le moment.",
        retryable: true,
      }),
    );

    await expect(createDeleteNote(store, fetchImpl as unknown as typeof fetch)(note.id)).rejects.toThrow(
      /impossible de supprimer les fichiers audio/i,
    );

    expect(await store.getNote(note.id)).toBeDefined();
  });

  it("ne supprime PAS en local si la requête échoue avant même d'atteindre le serveur", async () => {
    const store = createFakeNoteStore();
    const note = await store.createNote({ lang: "fr" });
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });

    await expect(createDeleteNote(store, fetchImpl as unknown as typeof fetch)(note.id)).rejects.toThrow();
    expect(await store.getNote(note.id)).toBeDefined();
  });

  it("après un DELETE réussi, un échec local ne relance aucun envoi", async () => {
    const store = createFakeNoteStore();
    const note = await store.createNote({ lang: "fr" });
    vi.spyOn(store, "deleteNote").mockRejectedValueOnce(
      new Error("Connection to Indexed Database server lost"),
    );
    const fetchImpl = vi.fn(async () => jsonResponse(200, { deletedBlobs: 5 }));
    const deleteNote = createDeleteNote(store, fetchImpl as unknown as typeof fetch);

    const failure = await deleteNote(note.id).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(LocalCleanupError);
    expect((failure as Error).message).toMatch(/bien été supprimé du serveur/);
    expect((failure as Error).message).not.toMatch(/Indexed Database/);
    expect(uploads.restoreNoteUploads).not.toHaveBeenCalled();
    expect(listPendingDeletions()).toContain(note.id);

    // Nouvel essai, y compris depuis une nouvelle instance : local seulement.
    await createDeleteNote(store, fetchImpl as unknown as typeof fetch)(note.id);

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(await store.getNote(note.id)).toBeUndefined();
    expect(uploads.restoreNoteUploads).not.toHaveBeenCalled();
    expect(listPendingDeletions()).not.toContain(note.id);
  });

  it("abandonne sans DELETE si un envoi en cours ne se termine jamais", async () => {
    const store = createFakeNoteStore();
    const note = await store.createNote({ lang: "fr" });
    uploads.cancelNoteUploads.mockReturnValue(new Promise<void>(() => {}));
    const fetchImpl = vi.fn(async () => jsonResponse(200, { deletedBlobs: 1 }));

    vi.useFakeTimers();
    try {
      const rejection = expect(
        createDeleteNote(store, fetchImpl as unknown as typeof fetch)(note.id),
      ).rejects.toThrow(/ne se termine pas/);
      await vi.advanceTimersByTimeAsync(CANCEL_UPLOADS_TIMEOUT_MS);
      await rejection;
    } finally {
      vi.useRealTimers();
    }

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(uploads.restoreNoteUploads).toHaveBeenCalledWith(note.id);
    expect(await store.getNote(note.id)).toBeDefined();
  });
});
