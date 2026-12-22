"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { useSharedUploadQueue } from "@/components/UploadQueueSection";
import { createIndexedDbNoteStore } from "@/lib/store/indexeddb";
import type { Note, NoteStore, Segment, Transcript } from "@/types/notes";

import CompletenessNotice from "./CompletenessNotice";
import FailedPassages from "./FailedPassages";
import NoteActions from "./NoteActions";
import SilentPassages from "./SilentPassages";
import SummaryPanel from "./SummaryPanel";
import { displayTitle, getCompleteness, noteDetails, resolveNoteText } from "./transcript";
import { useForcedTranscription } from "./useForcedTranscription";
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
    <Link href="/notes" className="btn btn-quiet -ml-4 self-start">
      <span aria-hidden="true">←</span> Retour aux notes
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
  const forced = useForcedTranscription(noteId, queue?.forceTranscribe);
  const { settle, requested } = forced;

  const incomplete =
    state.phase === "ready" && !getCompleteness(state.note, state.segments).complete;

  // Passage muet dont la reprise est demandée mais pas encore relue du store.
  const awaiting =
    state.phase === "ready" && state.segments.some((s) => s.silent && requested.has(s.id));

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
        if (note) settle(note, segments, transcripts);
        setState(note ? { phase: "ready", note, segments, transcripts } : { phase: "missing" });
      } catch {
        // Une relecture ratée ne remplace pas un texte déjà affiché.
        if (!cancelled) setState((s) => (s.phase === "ready" ? s : { phase: "error" }));
      }
    }
    void load();
    if (!incomplete && !awaiting) {
      return () => {
        cancelled = true;
      };
    }
    const timer = setInterval(() => void load(), pollMs);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [store, noteId, incomplete, awaiting, pollMs, settle]);

  if (state.phase !== "ready") {
    return (
      <main data-themed className="screen min-h-dvh">
        <BackLink />
        {state.phase === "loading" && (
          <div className="flex flex-col gap-4">
            <p className="text-meta text-ink-muted">Chargement de la note…</p>
            <div aria-hidden="true" className="skeleton h-8 w-2/3" />
            <div aria-hidden="true" className="skeleton h-64" />
          </div>
        )}
        {state.phase === "missing" && (
          <div className="card flex flex-col gap-2 px-6 py-12 text-center">
            <h1 className="text-title font-semibold">Note introuvable</h1>
            <p className="text-body text-ink-muted">
              Cette note n&apos;existe pas sur cet appareil. Elle a peut-être été supprimée, ou créée
              sur un autre appareil.
            </p>
          </div>
        )}
        {state.phase === "error" && (
          <p role="alert" className="notice tone-danger">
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
  const allSilent = segments.length > 0 && segments.every((s) => s.silent);

  function appendRecovered(segmentId: string, recovered: string) {
    editor.edit(text.trim() ? `${text}\n\n${recovered}` : recovered);
    editor.flush();
    forced.forget(segmentId);
  }

  return (
    <main data-themed className="screen min-h-dvh">
      <BackLink />
      <header className="flex flex-col gap-1">
        <h1 className="text-title font-bold break-words">{displayTitle(note)}</h1>
        <p className="text-meta text-ink-muted">{noteDetails(note)}</p>
      </header>

      <CompletenessNotice completeness={completeness} textEdited={textEdited} />
      <FailedPassages segments={segments} onRetry={queue?.retrySegment} />
      <SilentPassages
        segments={segments}
        transcripts={transcripts}
        textEdited={textEdited}
        offline={queue?.globalStatus === "offline"}
        forced={forced}
        onAppend={appendRecovered}
      />

      <SummaryPanel
        noteId={noteId}
        store={store}
        lang={note.lang}
        title={displayTitle(note)}
        text={text}
        recording={completeness.recording}
        // Un texte modifié à la main ne reçoit plus rien : inutile d'attendre.
        transcribing={completeness.pending > 0 && !textEdited}
        missingPassages={!completeness.complete || segments.some((s) => s.silent)}
        debounceMs={debounceMs}
      />

      {/* Le texte prend toute la hauteur restante : un seul grand espace de lecture. */}
      <div className="flex flex-1 flex-col gap-2">
        <label htmlFor="transcript" className="text-meta font-semibold">
          Texte de la note
        </label>
        {readOnly && (
          <p id="transcript-help" className="text-meta text-ink-muted">
            {canUnlock
              ? "Si tu modifies ce texte maintenant, les passages transcrits plus tard n'y seront pas ajoutés."
              : "Tu pourras modifier le texte quand la transcription sera terminée."}
          </p>
        )}
        {readOnly && canUnlock && (
          <button type="button" onClick={() => setUnlocked(true)} className="btn btn-secondary self-start">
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
          placeholder={
            allSilent ? "Pas de texte : aucun son n'a été détecté." : "Aucun texte pour le moment."
          }
          className="field read-only:bg-sunken placeholder:text-ink-muted min-h-56 flex-1 basis-64 resize-none leading-7"
        />
        {editor.saveState === "error" ? (
          <p role="alert" className="notice tone-danger">
            Ta modification n&apos;a pas pu être enregistrée sur cet appareil. Copie le texte pour ne
            pas le perdre.
          </p>
        ) : (
          <p data-testid="save-state" className="text-meta text-ink-muted min-h-5">
            {editor.saveState === "saving" && "Enregistrement de ta modification…"}
            {editor.saveState === "saved" && "Modification enregistrée."}
          </p>
        )}
      </div>

      {/* Copier : au pouce, toujours à l'écran quelle que soit la longueur du texte. */}
      <div className="dock">
        <NoteActions note={note} text={text} complete={completeness.complete} />
      </div>
    </main>
  );
}
