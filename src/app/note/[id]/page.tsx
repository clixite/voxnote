import type { Metadata } from "next";

import NoteView from "@/components/transcript/NoteView";

import { themedViewport } from "../../themedViewport";

export const metadata: Metadata = { title: "Note · VoxNote" };

export const viewport = themedViewport;

export default async function NotePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // `key` : changer de note repart d'un état vierge, brouillon compris.
  return <NoteView key={id} noteId={id} />;
}
