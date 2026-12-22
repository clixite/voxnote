import { expect, type Page } from "@playwright/test";

/**
 * Écrit des notes directement dans l'IndexedDB de l'application, APRÈS que
 * l'application a elle-même créé son schéma. Aucune version n'est imposée
 * (voir `db.ts`).
 */
export interface SeedSegment {
  seq: number;
  status: "local" | "uploaded" | "done" | "error";
  /** Présent : un transcript est écrit pour ce segment. */
  text?: string;
  error?: string;
}

export interface SeedNote {
  id: string;
  createdAt: number;
  status: "recording" | "processing" | "done" | "partial" | "error";
  text?: string;
  durationMs?: number;
  segments?: SeedSegment[];
}

/** Ouvre `/notes` (l'app crée la base) puis insère. La page n'est pas relue. */
export async function seedNotes(page: Page, notes: SeedNote[]): Promise<void> {
  await page.goto("/notes");
  await expect(page.getByRole("heading", { name: "Mes notes" })).toBeVisible();
  // La base n'existe qu'une fois la première lecture de l'app terminée.
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const found = (await indexedDB.databases()).some((d) => d.name === "voxnote");
        if (!found) return 0;
        return new Promise<number>((resolve) => {
          const req = indexedDB.open("voxnote");
          req.onsuccess = () => {
            resolve(req.result.objectStoreNames.length);
            req.result.close();
          };
        });
      }),
    )
    .toBe(3);

  await page.evaluate(async (seed) => {
    // Le WebKit de Playwright refuse de stocker un Blob en IndexedDB (contexte
    // éphémère) : on y met alors les mêmes octets en ArrayBuffer. La vue et la
    // liste ne lisent jamais ce champ ; la file l'envoie tel quel.
    const canStoreBlob = await new Promise<boolean>((resolve) => {
      const open = indexedDB.open("sonde-blob");
      open.onupgradeneeded = () => open.result.createObjectStore("s");
      open.onsuccess = () => {
        const probe = open.result.transaction("s", "readwrite");
        const done = (ok: boolean) => {
          open.result.close();
          resolve(ok);
        };
        probe.oncomplete = () => done(true);
        probe.onabort = () => done(false);
        try {
          probe.objectStore("s").put(new Blob(["x"]), 1);
        } catch {
          done(false);
        }
      };
    });
    const audio = () => {
      const bytes = new Uint8Array(256);
      return canStoreBlob ? new Blob([bytes], { type: "audio/webm" }) : bytes.buffer;
    };
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open("voxnote");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const tx = db.transaction(["notes", "segments", "transcripts"], "readwrite");
    let insertedAt = Date.now();
    for (const note of seed) {
      const { segments = [], ...rest } = note;
      tx.objectStore("notes").put({
        title: new Date(note.createdAt).toISOString(),
        lang: "fr",
        durationMs: 60_000,
        updatedAt: note.createdAt,
        ...rest,
      });
      for (const segment of segments) {
        const uploaded = segment.status === "done" || segment.status === "uploaded";
        tx.objectStore("segments").put({
          id: `${note.id}-seg-${segment.seq}`,
          noteId: note.id,
          seq: segment.seq,
          blob: audio(),
          mimeType: "audio/webm",
          durationMs: 1000,
          status: segment.status,
          attempts: segment.status === "error" ? 1 : 0,
          insertedAt: insertedAt++,
          ...(uploaded || segment.status === "error"
            ? { blobUrl: `https://fake-store.public.blob.vercel-storage.com/audio/${note.id}/${segment.seq}` }
            : {}),
          ...(segment.error ? { error: segment.error } : {}),
        });
        if (segment.text !== undefined) {
          tx.objectStore("transcripts").put({
            noteId: note.id,
            seq: segment.seq,
            text: segment.text,
            provider: "groq",
            createdAt: note.createdAt,
          });
        }
      }
    }
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  }, notes);
}
