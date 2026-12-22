import Link from "next/link";

import DeleteNoteAction from "@/components/DeleteNoteAction";
import { formatDuration } from "@/components/format";
import type { PendingDeletion } from "@/components/pendingCleanup";
import type { Note } from "@/types/notes";

import { getNoteStateDisplay, getNoteTitle } from "./noteDisplay";

export interface NoteListItemProps {
  note: Note;
  /** `undefined` tant que les segments de cette ligne n'ont pas été comptés. */
  segmentCount: number | undefined;
  isRecordingLive: boolean;
  /** Suppression demandée mais pas terminée (voir pendingCleanup.ts). */
  pendingDeletion?: PendingDeletion;
  onDelete: (noteId: string) => Promise<void>;
  onDeleted: (noteId: string) => void;
}

export default function NoteListItem({
  note,
  segmentCount,
  isRecordingLive,
  pendingDeletion,
  onDelete,
  onDeleted,
}: NoteListItemProps) {
  const state = getNoteStateDisplay(note, isRecordingLive);
  const title = getNoteTitle(note, state);
  const duration = formatDuration(note.durationMs);
  const segments =
    segmentCount === undefined
      ? undefined
      : `${segmentCount} segment${segmentCount > 1 ? "s" : ""}`;

  return (
    <li className="flex flex-col gap-3 rounded-2xl border border-slate-700 bg-slate-900 p-3">
      <Link
        href={`/note/${note.id}`}
        prefetch={false}
        aria-label={[title, `État : ${state.label}`, `Durée ${duration}`, segments]
          .filter(Boolean)
          .join(", ")}
        className="flex min-h-14 flex-col gap-2 rounded-xl p-2 hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-sky-400"
      >
        <span className="text-base font-medium break-words text-slate-50">{title}</span>
        <span
          className={`self-start rounded-full border px-3 py-1 text-xs font-semibold ${state.className}`}
        >
          <span aria-hidden="true">{state.icon} </span>
          {state.label}
        </span>
        <span className="text-sm text-slate-300">{state.hint}</span>
        <span className="text-sm text-slate-400">
          {duration}
          {segments ? ` · ${segments}` : ""}
        </span>
      </Link>

      <div role="group" aria-label={`Suppression : ${title}`} className="flex flex-col gap-2">
        {pendingDeletion && (
          <p className="rounded-lg border border-amber-500/60 bg-amber-500/10 px-3 py-2 text-sm text-amber-200">
            {pendingDeletion === "confirmed"
              ? "Audio supprimé du serveur, mais la note est encore sur cet appareil."
              : "Suppression non confirmée : l'audio de cette note n'est plus envoyé."}{" "}
            Relance la suppression pour terminer.
          </p>
        )}
        {isRecordingLive ? (
          <p className="px-2 text-sm text-slate-400">
            Suppression impossible tant que l&apos;enregistrement continue dans un autre onglet.
          </p>
        ) : (
          <DeleteNoteAction noteId={note.id} onDelete={onDelete} onDeleted={onDeleted} />
        )}
      </div>
    </li>
  );
}
