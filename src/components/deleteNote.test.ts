import { beforeEach, describe, expect, it, vi } from "vitest";

import { createFakeNoteStore } from "@/lib/recorder/test-utils";

import { CANCEL_UPLOADS_TIMEOUT_MS, createDeleteNote, LocalCleanupError } from "./deleteNote";
import { listServerDeleted } from "./pendingCleanup";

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
    ["la route répond en erreur", async () => jsonResponse(502, {})],
    [
      "le réseau est coupé",
      async (): Promise<Response> => {
        throw new TypeError("Failed to fetch");
      },
    ],
  ])("relance les envois de la note si %s", async (_, respond) => {
    const store = createFakeNoteStore();
    const note = await store.createNote({ lang: "fr" });

    await expect(createDeleteNote(store, vi.fn(respond))(note.id)).rejects.toThrow();

    expect(uploads.restoreNoteUploads).toHaveBeenCalledWith(note.id);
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

  it("retombe sur un message générique si la réponse d'erreur n'a pas de corps JSON exploitable", async () => {
    const store = createFakeNoteStore();
    const note = await store.createNote({ lang: "fr" });
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      status: 500,
      json: async () => {
        throw new Error("pas de corps");
      },
    })) as unknown as typeof fetch;

    await expect(createDeleteNote(store, fetchImpl)(note.id)).rejects.toThrow(/réessaie/i);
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
    expect(listServerDeleted()).toContain(note.id);

    // Nouvel essai, y compris depuis une nouvelle instance : local seulement.
    await createDeleteNote(store, fetchImpl as unknown as typeof fetch)(note.id);

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(await store.getNote(note.id)).toBeUndefined();
    expect(uploads.restoreNoteUploads).not.toHaveBeenCalled();
    expect(listServerDeleted()).not.toContain(note.id);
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
