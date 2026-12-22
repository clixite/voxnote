import type { Metadata } from "next";

import NoteList from "@/components/notes/NoteList";

export const metadata: Metadata = {
  title: "Mes notes — VoxNote",
};

export default function NotesPage() {
  return (
    <main className="flex flex-1 flex-col">
      <NoteList />
    </main>
  );
}
