import { describe, expect, it } from "vitest";

import { finalizeNote } from "@/components/finalizeNote";
import { createMemoryNoteStore } from "@/lib/store/memory";
import type { Note, NoteStore } from "@/types/notes";

async function seed() {
  const base = createMemoryNoteStore();
  const note = await base.createNote({ lang: "fr" });
  const segment = await base.appendSegment({
    noteId: note.id,
    seq: 0,
    blob: new Blob(["audio"]),
    mimeType: "audio/webm",
    durationMs: 1000,
  });
  await base.updateSegment(segment.id, { status: "done" });
  await base.putTranscript({
    noteId: note.id,
    seq: 0,
    text: "texte machine",
    provider: "groq",
    createdAt: 1,
  });
  return { base, noteId: note.id };
}

/** Écrit `patch` dans la note juste après la dernière lecture de `finalizeNote`. */
function interleave(base: NoteStore, patch: Partial<Omit<Note, "id">>): NoteStore {
  return {
    ...base,
    async listTranscripts(noteId) {
      const transcripts = await base.listTranscripts(noteId);
      await base.updateNote(noteId, patch);
      return transcripts;
    },
  };
}

describe("finalizeNote", () => {
  it("assemble le texte d'une note dont tous les segments sont transcrits", async () => {
    const { base, noteId } = await seed();

    await finalizeNote(base, noteId);

    expect(await base.getNote(noteId)).toMatchObject({ status: "done", text: "texte machine" });
  });

  it("n'écrase pas une correction faite entre la lecture et l'écriture", async () => {
    const { base, noteId } = await seed();

    await finalizeNote(interleave(base, { text: "Ma correction", textEdited: true }), noteId);

    expect(await base.getNote(noteId)).toMatchObject({ status: "done", text: "Ma correction" });
  });

  it("ne touche plus une note dont l'enregistrement a repris entre-temps", async () => {
    const { base, noteId } = await seed();

    await finalizeNote(interleave(base, { status: "recording" }), noteId);

    const note = await base.getNote(noteId);
    expect(note?.status).toBe("recording");
    expect(note?.text).toBeUndefined();
  });
});
