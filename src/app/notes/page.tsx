import type { Metadata } from "next";

import NoteList from "@/components/notes/NoteList";

import { themedViewport } from "../themedViewport";

export const metadata: Metadata = {
  title: "Mes notes — VoxNote",
};

export const viewport = themedViewport;

export default function NotesPage() {
  return (
    <main data-themed className="flex min-h-dvh flex-1 flex-col">
      <NoteList />
    </main>
  );
}
