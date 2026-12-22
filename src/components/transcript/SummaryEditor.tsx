"use client";

import { useEffect } from "react";

import type { NoteStore } from "@/types/notes";

import { summaryDraftKey } from "./draftJournal";
import { useNoteTextEditor } from "./useNoteTextEditor";

export interface SummaryEditorProps {
  noteId: string;
  store: NoteStore;
  value: string;
  debounceMs: number;
  save: (text: string) => Promise<void>;
  onEdit: (text: string) => void;
  onClose: () => void;
}

/** Retouche du résumé, enregistrée au fil de la frappe comme le texte de la note. */
export default function SummaryEditor({
  noteId,
  store,
  value,
  debounceMs,
  save,
  onEdit,
  onClose,
}: SummaryEditorProps) {
  const editor = useNoteTextEditor(store, noteId, debounceMs, {
    journalKey: summaryDraftKey(noteId),
    save,
  });
  const { draft } = editor;

  // La saisie, y compris celle rejouée après un rechargement, s'affiche aussitôt.
  useEffect(() => {
    if (draft !== null) onEdit(draft);
  }, [draft, onEdit]);

  return (
    <div className="flex flex-col gap-2">
      <label htmlFor="summary" className="text-meta font-semibold">
        Ton résumé, modifiable
      </label>
      <textarea
        id="summary"
        value={editor.draft ?? value}
        onChange={(event) => editor.edit(event.target.value)}
        onBlur={editor.flush}
        className="field min-h-64 leading-7"
      />
      {editor.saveState === "error" ? (
        <p role="alert" className="notice tone-danger">
          Ta retouche n&apos;a pas pu être enregistrée sur cet appareil. Copie-la pour ne pas la
          perdre.
        </p>
      ) : (
        <p className="text-meta text-ink-muted min-h-5">
          {editor.saveState === "saving" && "Enregistrement…"}
          {editor.saveState === "saved" && "Retouche enregistrée."}
        </p>
      )}
      <button type="button" onClick={onClose} className="btn btn-secondary">
        Terminer
      </button>
    </div>
  );
}
