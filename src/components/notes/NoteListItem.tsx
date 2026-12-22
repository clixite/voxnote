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
    <li className="card flex flex-col overflow-hidden">
      <Link
        href={`/note/${note.id}`}
        prefetch={false}
        aria-label={[title, `État : ${state.label}`, `Durée ${duration}`, segments]
          .filter(Boolean)
          .join(", ")}
        className="hover:bg-sunken flex flex-col gap-2 p-4 transition-colors focus-visible:-outline-offset-2"
      >
        <span className="text-body line-clamp-3 font-semibold break-words">{title}</span>
        <span className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <span className={`badge ${state.className}`}>
            <span aria-hidden="true">{state.icon}</span>
            {state.label}
          </span>
          <span className="text-meta text-ink-muted tabular-nums">
            {duration}
            {segments ? ` · ${segments}` : ""}
          </span>
        </span>
        {/* Une note terminée n'a rien à expliquer : le badge suffit à l'œil. */}
        <span className={note.status === "done" ? "sr-only" : "text-meta text-ink-muted"}>
          {state.hint}
        </span>
      </Link>

      <div
        role="group"
        aria-label={`Suppression : ${title}`}
        className="dark-bridge border-line flex flex-col gap-2 border-t p-2"
      >
        {pendingDeletion && (
          <p className="notice tone-warn">
            {pendingDeletion === "confirmed"
              ? "Audio supprimé du serveur, mais la note est encore sur cet appareil."
              : "Suppression non confirmée : l'audio de cette note n'est plus envoyé."}{" "}
            Relance la suppression pour terminer.
          </p>
        )}
        {isRecordingLive ? (
          <p className="text-meta text-ink-muted px-2 py-1">
            Suppression impossible tant que l&apos;enregistrement continue dans un autre onglet.
          </p>
        ) : (
          // Au repos, l'action irréversible reste discrète : elle ne doit pas
          // concurrencer l'ouverture de la note.
          <div className="flex flex-col [&>button]:self-end [&>button]:border-transparent">
            <DeleteNoteAction noteId={note.id} onDelete={onDelete} onDeleted={onDeleted} />
          </div>
        )}
      </div>
    </li>
  );
}
