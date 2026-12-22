"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  clearActiveRecordingMarker,
  readActiveRecordingMarker,
} from "@/components/activeRecordingMarker";
import { createDeleteNote, type DeleteNoteFn } from "@/components/deleteNote";
import { useSharedUploadQueue } from "@/components/UploadQueueSection";
import {
  getPendingDeletion,
  type PendingDeletion,
} from "@/components/pendingCleanup";
import { createIndexedDbNoteStore } from "@/lib/store/indexeddb";
import type { Note, NoteStore } from "@/types/notes";

import { getNoteRecordingElsewhere } from "./liveRecording";
import NoteListItem from "./NoteListItem";

/** Lignes affichées d'un coup : borne aussi le nombre de segments lus. */
export const NOTES_PAGE_SIZE = 30;
/** Cadence de relecture tant qu'une note n'est pas terminée. */
export const NOTES_POLL_MS = 3000;

export interface NoteListProps {
  /** Injectables pour les tests ; par défaut IndexedDB et la suppression réelle. */
  store?: NoteStore;
  deleteNote?: DeleteNoteFn;
  pollMs?: number;
}

interface Snapshot {
  notes: Note[];
  liveNoteId: string | undefined;
  pendingDeletions: Record<string, PendingDeletion | undefined>;
}

export default function NoteList(props: NoteListProps) {
  const pollMs = props.pollMs ?? NOTES_POLL_MS;
  const [fallbackStore] = useState<NoteStore>(() => props.store ?? createIndexedDbNoteStore());
  const store = props.store ?? fallbackStore;
  const deleteNoteFn = useMemo(
    () => props.deleteNote ?? createDeleteNote(store),
    [props.deleteNote, store],
  );

  const [snapshot, setSnapshot] = useState<Snapshot | undefined>(undefined);
  const [loadFailed, setLoadFailed] = useState(false);
  const [visibleCount, setVisibleCount] = useState(NOTES_PAGE_SIZE);
  const [segmentCounts, setSegmentCounts] = useState<Record<string, number>>({});
  const [announcement, setAnnouncement] = useState("");
  const headingRef = useRef<HTMLHeadingElement>(null);
  const loadSequenceRef = useRef(0);
  const deletedIdsRef = useRef(new Set<string>());

  const load = useCallback(() => {
    const sequence = ++loadSequenceRef.current;
    return store.listNotes().then(
      (notes) => {
        // Une lecture plus récente est partie entre-temps : celle-ci est périmée.
        if (sequence !== loadSequenceRef.current) return;
        setSnapshot({
          notes: notes.filter((note) => !deletedIdsRef.current.has(note.id)),
          liveNoteId: getNoteRecordingElsewhere(),
          pendingDeletions: Object.fromEntries(
            notes.map((note) => [note.id, getPendingDeletion(note.id)]),
          ),
        });
        setLoadFailed(false);
      },
      () => {
        if (sequence === loadSequenceRef.current) setLoadFailed(true);
      },
    );
  }, [store]);

  // Relit au retour sur l'onglet : un autre onglet a pu faire avancer les notes.
  useEffect(() => {
    void load();
    const refresh = () => {
      if (document.visibilityState === "visible") void load();
    };
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [load]);

  // La file avance pendant qu'on regarde la liste. Son avancement déclenche une
  // relecture immédiate...
  const queue = useSharedUploadQueue()?.queue;
  const pendingCount = queue?.pendingCount;
  const globalStatus = queue?.globalStatus;
  useEffect(() => {
    if (pendingCount !== undefined) void load();
  }, [load, pendingCount, globalStatus]);

  // ... et la relecture périodique couvre ce qu'elle ne signale pas : file en
  // pause, autre onglet, note assemblée après le dernier compte.
  const unsettled = snapshot?.notes.some((note) => note.status !== "done") ?? false;
  useEffect(() => {
    if (!unsettled) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, pollMs);
    return () => clearInterval(timer);
  }, [load, unsettled, pollMs]);

  // Nombre de segments des seules lignes affichées, sans charger les blobs.
  useEffect(() => {
    if (!snapshot) return;
    let cancelled = false;
    async function countSegments(notes: Note[]) {
      for (const note of notes) {
        try {
          const count = await store.countSegments(note.id);
          if (cancelled) return;
          setSegmentCounts((counts) =>
            counts[note.id] === count ? counts : { ...counts, [note.id]: count },
          );
        } catch {
          // La ligne reste utilisable sans son nombre de segments.
        }
      }
    }
    void countSegments(snapshot.notes.slice(0, visibleCount));
    return () => {
      cancelled = true;
    };
  }, [store, snapshot, visibleCount]);

  async function handleDelete(noteId: string) {
    // Revérifié au moment de confirmer : un autre onglet a pu reprendre la note.
    if (getNoteRecordingElsewhere() === noteId) {
      throw new Error(
        "Cette note est en cours d'enregistrement dans un autre onglet. Arrête-le d'abord.",
      );
    }
    try {
      await deleteNoteFn(noteId);
    } catch (error) {
      // La ligne doit dire où en est la suppression, même l'erreur refermée.
      void load();
      throw error;
    }
  }

  function handleDeleted(noteId: string) {
    deletedIdsRef.current.add(noteId);
    setSnapshot(
      (current) =>
        current && { ...current, notes: current.notes.filter((note) => note.id !== noteId) },
    );
    if (readActiveRecordingMarker()?.noteId === noteId) clearActiveRecordingMarker();
    setAnnouncement("Note supprimée.");
    // La ligne disparaît avec le bouton focalisé : on replace le focus.
    headingRef.current?.focus();
  }

  const notes = snapshot?.notes;

  return (
    <div className="screen">
      <h1 ref={headingRef} tabIndex={-1} className="text-display pt-4 font-bold">
        Mes notes
      </h1>

      <div aria-live="polite" className="sr-only">
        {announcement}
      </div>

      {loadFailed && !notes && (
        <div role="alert" className="notice tone-danger">
          <p>Impossible de lire tes notes sur cet appareil.</p>
          <button type="button" onClick={() => void load()} className="btn btn-secondary">
            Réessayer
          </button>
        </div>
      )}

      {!notes && !loadFailed && (
        <div className="flex flex-col gap-2">
          <p className="text-meta text-ink-muted">Chargement de tes notes…</p>
          {[0, 1, 2].map((row) => (
            <div key={row} aria-hidden="true" className="skeleton h-28" />
          ))}
        </div>
      )}

      {notes?.length === 0 && (
        <div className="card flex flex-col items-center gap-2 px-6 py-12 text-center">
          <span aria-hidden="true" className="bg-accent-soft text-accent-text mb-2 flex size-16 items-center justify-center rounded-full">
            <svg viewBox="0 0 24 24" className="size-8" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="9" y="3" width="6" height="11" rx="3" />
              <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
            </svg>
          </span>
          <p className="text-title font-semibold">Tu n&apos;as pas encore de note.</p>
          <p className="text-body text-ink-muted">
            Reviens à l&apos;écran d&apos;enregistrement, touche « Enregistrer » et parle. Ta note
            apparaîtra ici.
          </p>
        </div>
      )}

      {notes && notes.length > 0 && (
        <ul aria-label="Notes, de la plus récente à la plus ancienne" className="flex flex-col gap-4">
          {notes.slice(0, visibleCount).map((note) => (
            <NoteListItem
              key={note.id}
              note={note}
              segmentCount={segmentCounts[note.id]}
              isRecordingLive={snapshot?.liveNoteId === note.id}
              pendingDeletion={snapshot?.pendingDeletions[note.id]}
              onDelete={handleDelete}
              onDeleted={handleDeleted}
            />
          ))}
        </ul>
      )}

      {notes && notes.length > visibleCount && (
        <button
          type="button"
          onClick={() => setVisibleCount((count) => count + NOTES_PAGE_SIZE)}
          className="btn btn-secondary"
        >
          Afficher plus de notes ({notes.length - visibleCount} restantes)
        </button>
      )}

      <div className="dock">
        <Link href="/" className="btn btn-primary">
          <span aria-hidden="true">←</span>
          Enregistrer une note
        </Link>
      </div>
    </div>
  );
}
