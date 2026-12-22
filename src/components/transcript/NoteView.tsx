"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { useSharedUploadQueue } from "@/components/UploadQueueSection";
import { createIndexedDbNoteStore } from "@/lib/store/indexeddb";
import type { Note, NoteStore, Segment, Transcript } from "@/types/notes";

import CompletenessNotice from "./CompletenessNotice";
import FailedPassages from "./FailedPassages";
import NoteActions from "./NoteActions";
import { displayTitle, getCompleteness, noteDetails, resolveNoteText } from "./transcript";
import { SAVE_DEBOUNCE_MS, useNoteTextEditor } from "./useNoteTextEditor";

export interface NoteViewProps {
  noteId: string;
  /** Injectable pour les tests ; par défaut la base IndexedDB. */
  store?: NoteStore;
  debounceMs?: number;
  /** Cadence de relecture tant que la note est incomplète. */
  pollMs?: number;
}

type LoadState =
  | { phase: "loading" }
  | { phase: "missing" }
  | { phase: "error" }
  | { phase: "ready"; note: Note; segments: Segment[]; transcripts: Transcript[] };

const DEFAULT_POLL_MS = 3000;

function BackLink() {
  return (
    <Link href="/notes" className="inline-flex min-h-12 items-center self-start text-sm text-sky-300 underline">
      Retour aux notes
    </Link>
  );
}

/** Page de lecture d'une note : lire, corriger, copier, partager, exporter. */
export default function NoteView({
  noteId,
  store: injectedStore,
  debounceMs = SAVE_DEBOUNCE_MS,
  pollMs = DEFAULT_POLL_MS,
}: NoteViewProps) {
  const [store] = useState<NoteStore>(() => injectedStore ?? createIndexedDbNoteStore());
  const [state, setState] = useState<LoadState>({ phase: "loading" });
  const [unlocked, setUnlocked] = useState(false);
  const editor = useNoteTextEditor(store, noteId, debounceMs);
  const queue = useSharedUploadQueue()?.queue;

  const incomplete =
    state.phase === "ready" && !getCompleteness(state.note, state.segments).complete;

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        // La note est lue en dernier : un statut plus ancien que les segments
        // ne peut pas faire passer un texte partiel pour complet.
        const segments = await store.listSegments(noteId);
        const transcripts = await store.listTranscripts(noteId);
        const note = await store.getNote(noteId);
        if (cancelled) return;
        setState(note ? { phase: "ready", note, segments, transcripts } : { phase: "missing" });
      } catch {
        // Une relecture ratée ne remplace pas un texte déjà affiché.
        if (!cancelled) setState((s) => (s.phase === "ready" ? s : { phase: "error" }));
      }
    }
    void load();
    if (!incomplete) {
      return () => {
        cancelled = true;
      };
    }
    const timer = setInterval(() => void load(), pollMs);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [store, noteId, incomplete, pollMs]);

  if (state.phase !== "ready") {
    return (
      <main className="mx-auto flex w-full max-w-2xl flex-col gap-4 px-4 py-6">
        <BackLink />
        {state.phase === "loading" && <p>Chargement de la note…</p>}
        {state.phase === "missing" && (
          <>
            <h1 className="text-xl font-semibold">Note introuvable</h1>
            <p className="text-slate-300">
              Cette note n&apos;existe pas sur cet appareil. Elle a peut-être été supprimée, ou créée
              sur un autre appareil.
            </p>
          </>
        )}
        {state.phase === "error" && (
          <p role="alert" className="text-red-300">
            Impossible de lire cette note. Recharge la page pour réessayer.
          </p>
        )}
      </main>
    );
  }

  const { note, segments, transcripts } = state;
  const completeness = getCompleteness(note, segments);
  const textEdited = editor.draft !== null || Boolean(note.textEdited);
  const text = editor.draft ?? resolveNoteText(note, transcripts);

  // Modifier un texte encore en cours d'arrivée ferait perdre la suite : la
  // file n'écrase jamais un texte édité. S'il n'y a plus rien en route mais
  // qu'il manque quelque chose, l'utilisateur peut choisir de modifier.
  const canUnlock = !completeness.complete && completeness.pending === 0 && !textEdited;
  const readOnly = !completeness.complete && !textEdited && !unlocked;

  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-3 px-4 pb-6 pt-4">
      <BackLink />
      <header>
        <h1 className="break-words text-xl font-semibold">{displayTitle(note)}</h1>
        <p className="text-sm text-slate-400">{noteDetails(note)}</p>
      </header>

      <div className="sticky top-0 z-10 -mx-4 bg-slate-950 px-4 py-2">
        <NoteActions note={note} text={text} complete={completeness.complete} />
      </div>

      <CompletenessNotice completeness={completeness} textEdited={textEdited} />
      <FailedPassages segments={segments} onRetry={queue?.retrySegment} />

      <label htmlFor="transcript" className="text-sm font-medium text-slate-200">
        Texte de la note
      </label>
      {readOnly && (
        <p id="transcript-help" className="text-sm text-slate-300">
          {canUnlock
            ? "Si tu modifies ce texte maintenant, les passages transcrits plus tard n'y seront pas ajoutés."
            : "Tu pourras modifier le texte quand la transcription sera terminée."}
        </p>
      )}
      {readOnly && canUnlock && (
        <button
          type="button"
          onClick={() => setUnlocked(true)}
          className="min-h-12 self-start rounded-full border border-slate-500 px-4 text-sm font-medium text-slate-100"
        >
          Modifier quand même
        </button>
      )}
      <textarea
        id="transcript"
        value={text}
        readOnly={readOnly}
        aria-describedby={readOnly ? "transcript-help" : undefined}
        onChange={(event) => editor.edit(event.target.value)}
        onBlur={editor.flush}
        placeholder="Aucun texte pour le moment."
        className="h-[60dvh] w-full resize-y rounded-lg border border-slate-600 bg-slate-900 p-3 text-base leading-relaxed text-slate-50"
      />
      {editor.saveState === "error" ? (
        <p role="alert" className="text-sm text-red-300">
          Ta modification n&apos;a pas pu être enregistrée sur cet appareil. Copie le texte pour ne
          pas le perdre.
        </p>
      ) : (
        <p data-testid="save-state" className="min-h-5 text-sm text-slate-400">
          {editor.saveState === "saving" && "Enregistrement de ta modification…"}
          {editor.saveState === "saved" && "Modification enregistrée."}
        </p>
      )}
    </main>
  );
}
