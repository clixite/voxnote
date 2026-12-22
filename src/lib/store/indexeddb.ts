import {
  openDB,
  type DBSchema,
  type IDBPDatabase,
  type IDBPTransaction,
  type StoreNames,
} from "idb";

import type {
  AppendSegmentInput,
  CreateNoteInput,
  Note,
  NoteStore,
  Segment,
  Transcript,
} from "@/types/notes";

import { canClaimSegment } from "./claim";
import {
  DuplicateSegmentSeqError,
  NoteNotFoundError,
  SegmentNotFoundError,
} from "./errors";
import { createInsertionClock } from "./insertion-order";
import { PENDING_SEGMENT_STATUSES } from "./pending";

/**
 * Nom et version de la base. La migration est versionnée dans `upgrade` : le
 * schéma évoluera aux phases suivantes (nouveaux champs, nouveaux index), donc
 * chaque palier futur s'ajoute comme un bloc `if (oldVersion < N)` de plus,
 * jamais en réécrivant les blocs précédents.
 */
export const NOTES_DB_NAME = "voxnote";
export const NOTES_DB_VERSION = 2;

/** Segment tel que conservé en base : le contrat public n'expose pas `insertedAt`. */
interface StoredSegment extends Segment {
  /** Horodatage d'insertion, pour `listPendingSegments` (« par ancienneté »). */
  insertedAt: number;
}

interface VoxNoteDB extends DBSchema {
  notes: {
    key: string;
    value: Note;
    indexes: { "by-createdAt": number };
  };
  segments: {
    key: string;
    value: StoredSegment;
    indexes: {
      "by-noteId": string;
      "by-status": Segment["status"];
      /**
       * Unique : empêche deux segments de la même note de partager un `seq`
       * (deux onglets qui reprennent la même note en parallèle, notamment).
       * Une violation lève une `ConstraintError` DOM, traduite en
       * `DuplicateSegmentSeqError` par `appendSegment`.
       */
      "by-noteId-seq": [string, number];
    };
  };
  transcripts: {
    /** Clé composite : un transcript est identifié par sa note et son segment. */
    key: [string, number];
    value: Transcript;
    indexes: { "by-noteId": string };
  };
}

function upgrade(
  db: IDBPDatabase<VoxNoteDB>,
  oldVersion: number,
  _newVersion: number | null,
  transaction: IDBPTransaction<VoxNoteDB, StoreNames<VoxNoteDB>[], "versionchange">,
): void {
  if (oldVersion < 1) {
    const notes = db.createObjectStore("notes", { keyPath: "id" });
    notes.createIndex("by-createdAt", "createdAt");

    const segments = db.createObjectStore("segments", { keyPath: "id" });
    segments.createIndex("by-noteId", "noteId");
    segments.createIndex("by-status", "status");

    const transcripts = db.createObjectStore("transcripts", {
      keyPath: ["noteId", "seq"],
    });
    transcripts.createIndex("by-noteId", "noteId");
  }

  if (oldVersion < 2) {
    // Base déjà en v1 (créée avant ce correctif) ou toute neuve (le bloc
    // ci-dessus vient de créer le store dans la même transaction) : dans les
    // deux cas, on le récupère via la transaction plutôt que via `db`.
    const segments = transaction.objectStore("segments");
    segments.createIndex("by-noteId-seq", ["noteId", "seq"], { unique: true });
  }
}

function toPublicSegment(stored: StoredSegment): Segment {
  const segment: Partial<StoredSegment> = { ...stored };
  delete segment.insertedAt;
  return segment as Segment;
}

function defaultTitle(createdAt: number): string {
  return new Date(createdAt).toISOString();
}

/** Violation de l'index unique `by-noteId-seq` (ou de tout autre index unique). */
function isConstraintError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "name" in err &&
    (err as { name?: unknown }).name === "ConstraintError"
  );
}

export interface IndexedDbNoteStore extends NoteStore {
  /**
   * Ferme la connexion sous-jacente. Sans usage en production (la connexion
   * vit pour toute la durée de vie de l'onglet) ; sert aux tests à prouver que
   * les données survivent à une fermeture/réouverture réelle de la base, pas
   * seulement à une variable JS encore en mémoire.
   */
  close(): Promise<void>;
}

export interface CreateIndexedDbNoteStoreOptions {
  /** Surchage du nom de base — utilisé par les tests pour s'isoler les uns des autres. */
  dbName?: string;
}

/**
 * Implémentation `NoteStore` sur IndexedDB (via `idb`). Voir `src/lib/store/memory.ts`
 * pour le double en mémoire utilisé par les tests des autres modules : les deux
 * doivent rester observablement identiques (`contract.test.ts` le vérifie).
 */
export function createIndexedDbNoteStore(
  options: CreateIndexedDbNoteStoreOptions = {},
): IndexedDbNoteStore {
  const dbName = options.dbName ?? NOTES_DB_NAME;
  const nextInsertedAt = createInsertionClock();
  let dbPromise: Promise<IDBPDatabase<VoxNoteDB>> | null = null;

  function getDb(): Promise<IDBPDatabase<VoxNoteDB>> {
    dbPromise ??= openDB<VoxNoteDB>(dbName, NOTES_DB_VERSION, { upgrade });
    return dbPromise;
  }

  return {
    async createNote(input: CreateNoteInput): Promise<Note> {
      const db = await getDb();
      const now = Date.now();
      const note: Note = {
        id: crypto.randomUUID(),
        createdAt: now,
        updatedAt: now,
        title: input.title ?? defaultTitle(now),
        lang: input.lang,
        durationMs: 0,
        status: "recording",
      };
      await db.add("notes", note);
      return note;
    },

    async getNote(id: string): Promise<Note | undefined> {
      const db = await getDb();
      return db.get("notes", id);
    },

    async listNotes(): Promise<Note[]> {
      const db = await getDb();
      // L'index range en ordre croissant ; on inverse pour l'antéchronologique.
      const ascending = await db.getAllFromIndex("notes", "by-createdAt");
      return ascending.reverse();
    },

    async updateNote(
      id: string,
      patch: Partial<Omit<Note, "id">>,
    ): Promise<Note> {
      const db = await getDb();
      // Lecture et écriture dans UNE transaction (voir `claimSegment`) : en
      // deux temps, un écrivain concurrent (texte corrigé, file d'envoi,
      // résumé, autre onglet) verrait son champ écrasé, et une note supprimée
      // entre les deux serait réécrite.
      const tx = db.transaction("notes", "readwrite");
      const existing = await tx.store.get(id);
      if (!existing) {
        await tx.done;
        throw new NoteNotFoundError(id);
      }
      const updated: Note = {
        ...existing,
        ...patch,
        id: existing.id,
        updatedAt: patch.updatedAt ?? Date.now(),
      };
      await Promise.all([tx.store.put(updated), tx.done]);
      return updated;
    },

    async updateNoteWith(
      id: string,
      decide: (current: Note) => Partial<Omit<Note, "id">> | null,
    ): Promise<Note | undefined> {
      const db = await getDb();
      // Aucun `await` entre `get` et `put` hors des requêtes de la transaction :
      // `decide` est synchrone, sinon IndexedDB la clôturerait sous nos pieds.
      const tx = db.transaction("notes", "readwrite");
      const existing = await tx.store.get(id);
      const patch = existing ? decide({ ...existing }) : null;
      if (!existing || !patch) {
        await tx.done;
        return existing;
      }
      const updated: Note = {
        ...existing,
        ...patch,
        id: existing.id,
        updatedAt: patch.updatedAt ?? Date.now(),
      };
      await Promise.all([tx.store.put(updated), tx.done]);
      return updated;
    },

    async deleteNote(id: string): Promise<void> {
      const db = await getDb();
      const tx = db.transaction(
        ["notes", "segments", "transcripts"],
        "readwrite",
      );

      const segmentKeys = await tx
        .objectStore("segments")
        .index("by-noteId")
        .getAllKeys(id);
      const transcriptKeys = await tx
        .objectStore("transcripts")
        .index("by-noteId")
        .getAllKeys(id);

      await Promise.all([
        // Idempotent : supprimer une note déjà absente n'est pas une erreur.
        tx.objectStore("notes").delete(id),
        ...segmentKeys.map((key) => tx.objectStore("segments").delete(key)),
        ...transcriptKeys.map((key) =>
          tx.objectStore("transcripts").delete(key),
        ),
      ]);

      await tx.done;
    },

    async appendSegment(input: AppendSegmentInput): Promise<Segment> {
      const db = await getDb();
      const stored: StoredSegment = {
        id: crypto.randomUUID(),
        noteId: input.noteId,
        seq: input.seq,
        blob: input.blob,
        mimeType: input.mimeType,
        durationMs: input.durationMs,
        status: "local",
        attempts: 0,
        ...(input.silent ? { silent: true } : {}),
        insertedAt: nextInsertedAt(),
      };
      // Existence de la note et écriture de l'audio dans UNE transaction : sinon
      // une suppression intercalée laisserait un segment orphelin sur l'appareil.
      const tx = db.transaction(["notes", "segments"], "readwrite");
      if ((await tx.objectStore("notes").count(input.noteId)) === 0) {
        await tx.done;
        throw new NoteNotFoundError(input.noteId);
      }
      try {
        // Les deux ensemble : un `add` refusé avorte la transaction, et un
        // `tx.done` non observé deviendrait un rejet non géré.
        await Promise.all([tx.objectStore("segments").add(stored), tx.done]);
      } catch (err) {
        if (isConstraintError(err)) {
          throw new DuplicateSegmentSeqError(input.noteId, input.seq);
        }
        throw err;
      }
      return toPublicSegment(stored);
    },

    async listSegments(noteId: string): Promise<Segment[]> {
      const db = await getDb();
      const stored = await db.getAllFromIndex("segments", "by-noteId", noteId);
      return stored.sort((a, b) => a.seq - b.seq).map(toPublicSegment);
    },

    async countSegments(noteId: string): Promise<number> {
      const db = await getDb();
      // `count` sur l'index ne matérialise aucun enregistrement : les blobs
      // audio ne sont pas lus, contrairement à `listSegments`.
      return db.countFromIndex("segments", "by-noteId", IDBKeyRange.only(noteId));
    },

    async updateSegment(
      id: string,
      patch: Partial<Omit<Segment, "id" | "noteId" | "seq">>,
    ): Promise<Segment> {
      const db = await getDb();
      // Une seule transaction, comme `updateNote` : sinon une écriture
      // concurrente d'un `deleteNote` ferait réapparaître l'audio effacé.
      const tx = db.transaction("segments", "readwrite");
      const existing = await tx.store.get(id);
      if (!existing) {
        await tx.done;
        throw new SegmentNotFoundError(id);
      }
      const updated: StoredSegment = { ...existing, ...patch, id: existing.id };
      await Promise.all([tx.store.put(updated), tx.done]);
      return toPublicSegment(updated);
    },

    async listPendingSegments(): Promise<Segment[]> {
      const db = await getDb();
      const lists = await Promise.all(
        PENDING_SEGMENT_STATUSES.map((status) =>
          db.getAllFromIndex("segments", "by-status", status),
        ),
      );
      return lists
        .flat()
        .sort((a, b) => a.insertedAt - b.insertedAt)
        .map(toPublicSegment);
    },

    async claimSegment(
      segmentId: string,
      tabId: string,
      staleBefore: number,
    ): Promise<boolean> {
      const db = await getDb();
      // Une seule transaction en écriture pour toute la séquence
      // lecture-test-écriture : c'est ce qu'IndexedDB sérialise par
      // construction sur un même object store. Deux appels concurrents sur
      // ce même segment ouvrent chacun leur transaction, mais IndexedDB les
      // exécute l'une après l'autre — jamais les deux à la fois — donc la
      // seconde voit forcément l'écriture de la première avant de lire.
      const tx = db.transaction("segments", "readwrite");
      const store = tx.objectStore("segments");
      const segment = await store.get(segmentId);

      let claimed = false;
      if (segment && canClaimSegment(segment, tabId, staleBefore)) {
        await store.put({ ...segment, claimedBy: tabId, claimedAt: Date.now() });
        claimed = true;
      }

      await tx.done;
      return claimed;
    },

    async releaseSegment(segmentId: string, tabId: string): Promise<void> {
      const db = await getDb();
      const tx = db.transaction("segments", "readwrite");
      const store = tx.objectStore("segments");
      const segment = await store.get(segmentId);

      if (segment && segment.claimedBy === tabId) {
        const released: StoredSegment = { ...segment };
        delete released.claimedBy;
        delete released.claimedAt;
        await store.put(released);
      }

      await tx.done;
    },

    async putTranscript(transcript: Transcript): Promise<void> {
      const db = await getDb();
      await db.put("transcripts", transcript);
    },

    async listTranscripts(noteId: string): Promise<Transcript[]> {
      const db = await getDb();
      const stored = await db.getAllFromIndex(
        "transcripts",
        "by-noteId",
        noteId,
      );
      return stored.sort((a, b) => a.seq - b.seq);
    },

    async close(): Promise<void> {
      if (dbPromise) {
        const db = await dbPromise;
        db.close();
        dbPromise = null;
      }
    },
  };
}
