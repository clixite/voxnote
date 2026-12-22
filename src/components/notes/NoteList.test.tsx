import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { writeActiveRecordingMarker } from "@/components/activeRecordingMarker";
import { createDeleteNote } from "@/components/deleteNote";
import { createMemoryNoteStore } from "@/lib/store/memory";
import type { Note, NoteStore } from "@/types/notes";

import NoteList, { NOTES_PAGE_SIZE } from "./NoteList";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

async function addNote(store: NoteStore, createdAt: number, patch: Partial<Note> = {}) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(createdAt);
  const { id } = await store.createNote({ lang: "auto" });
  vi.useRealTimers();
  return store.updateNote(id, { status: "done", ...patch });
}

const day = (d: number) => new Date(2026, 4, d, 10, 0).getTime();

/** Serveur simulé, branché sur la vraie logique contractuelle de suppression. */
function deleteWith(store: NoteStore, response: Response) {
  const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(response);
  return { fetchImpl, deleteNote: createDeleteNote(store, fetchImpl) };
}

async function confirmDeletion() {
  fireEvent.click(await screen.findByRole("button", { name: "Supprimer cette note" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirmer la suppression" }));
}

describe("NoteList", () => {
  it("affiche un accueil explicatif quand il n'y a aucune note", async () => {
    render(<NoteList store={createMemoryNoteStore()} />);
    expect(await screen.findByText(/pas encore de note/i)).toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });

  it("liste les notes de la plus récente à la plus ancienne, avec le bon lien", async () => {
    const store = createMemoryNoteStore();
    const old = await addNote(store, day(1), { text: "ancienne" });
    const recent = await addNote(store, day(20), { text: "récente" });
    const middle = await addNote(store, day(10), { text: "milieu" });
    render(<NoteList store={store} />);

    const items = await screen.findAllByRole("listitem");
    const links = items.map((item) => within(item).getByRole("link"));
    expect(links.map((l) => l.getAttribute("href"))).toEqual(
      [recent, middle, old].map((n) => `/note/${n.id}`),
    );
    expect(links[0]).toHaveAccessibleName(/récente.*État : Terminée.*Durée 00:00/);
  });

  it("affiche la durée et le nombre de segments", async () => {
    const store = createMemoryNoteStore();
    const note = await addNote(store, day(1), { durationMs: 65_000 });
    for (const seq of [0, 1]) {
      await store.appendSegment({
        noteId: note.id,
        seq,
        blob: new Blob(["a"]),
        mimeType: "audio/webm",
        durationMs: 1000,
      });
    }
    render(<NoteList store={store} />);
    expect(await screen.findByText("01:05 · 2 segments")).toBeInTheDocument();
  });

  it("ne lit les segments que des lignes affichées, puis révèle la suite", async () => {
    const store = createMemoryNoteStore();
    for (let i = 0; i < NOTES_PAGE_SIZE + 2; i++) await addNote(store, day(1) + i);
    const countSegments = vi.spyOn(store, "countSegments");
    const listSegments = vi.spyOn(store, "listSegments");
    render(<NoteList store={store} />);

    await waitFor(() => expect(countSegments).toHaveBeenCalledTimes(NOTES_PAGE_SIZE));
    expect(listSegments).not.toHaveBeenCalled();
    expect(screen.getAllByRole("listitem")).toHaveLength(NOTES_PAGE_SIZE);

    fireEvent.click(screen.getByRole("button", { name: /afficher plus de notes \(2/i }));
    expect(screen.getAllByRole("listitem")).toHaveLength(NOTES_PAGE_SIZE + 2);
  });

  it("supprime après confirmation, serveur puis local", async () => {
    const store = createMemoryNoteStore();
    const note = await addNote(store, day(1), { text: "à jeter" });
    const { fetchImpl, deleteNote } = deleteWith(store, new Response(null, { status: 200 }));
    render(<NoteList store={store} deleteNote={deleteNote} />);

    await confirmDeletion();

    expect(await screen.findByText(/pas encore de note/i)).toBeInTheDocument();
    expect(fetchImpl).toHaveBeenCalledWith(`/api/notes/${note.id}`, expect.objectContaining({ method: "DELETE" }));
    expect(await store.getNote(note.id)).toBeUndefined();
    expect(screen.getByRole("heading", { name: "Mes notes" })).toHaveFocus();
  });

  it("ne demande rien au serveur avant la confirmation", async () => {
    const store = createMemoryNoteStore();
    await addNote(store, day(1));
    const { fetchImpl, deleteNote } = deleteWith(store, new Response(null, { status: 200 }));
    render(<NoteList store={store} deleteNote={deleteNote} />);

    fireEvent.click(await screen.findByRole("button", { name: "Supprimer cette note" }));
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("ne supprime rien en local si le serveur refuse", async () => {
    const store = createMemoryNoteStore();
    const note = await addNote(store, day(1), { text: "à garder" });
    const { deleteNote } = deleteWith(
      store,
      new Response(JSON.stringify({ error: "PROVIDER_UNAVAILABLE", message: "Refus du serveur.", retryable: true }), { status: 500 }),
    );
    render(<NoteList store={store} deleteNote={deleteNote} />);

    await confirmDeletion();

    expect(await screen.findByRole("alert")).toHaveTextContent("Refus du serveur.");
    expect(screen.getByRole("listitem")).toBeInTheDocument();
    expect(await store.getNote(note.id)).toBeDefined();
  });

  it("explique une suppression restée sans réponse, aussi après rechargement", async () => {
    const store = createMemoryNoteStore();
    await store.createNote({ lang: "fr" });
    const offline = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("Failed to fetch"));
    const first = render(<NoteList store={store} deleteNote={createDeleteNote(store, offline)} />);

    fireEvent.click(await screen.findByRole("button", { name: /supprimer cette note/i }));
    fireEvent.click(screen.getByRole("button", { name: /confirmer la suppression/i }));

    expect(await screen.findByText(/suppression non confirmée/i)).toBeInTheDocument();

    first.unmount();
    render(<NoteList store={store} />);
    expect(await screen.findByText(/suppression non confirmée/i)).toBeInTheDocument();
  });

  it("distingue une note enregistrée ailleurs et empêche sa suppression", async () => {
    const store = createMemoryNoteStore();
    const note = await addNote(store, day(1), { status: "recording" });
    writeActiveRecordingMarker(note.id);
    sessionStorage.clear(); // le marqueur vient désormais d'un « autre onglet »
    render(<NoteList store={store} />);

    expect(await screen.findByRole("link", { name: /En cours d'enregistrement/ })).toBeVisible();
    expect(screen.queryByRole("button", { name: /supprimer/i })).not.toBeInTheDocument();
  });

  it("refuse à la confirmation si un autre onglet a repris la note entre-temps", async () => {
    const store = createMemoryNoteStore();
    const note = await addNote(store, day(1), { status: "recording" });
    const deleteNote = vi.fn();
    render(<NoteList store={store} deleteNote={deleteNote} />);

    fireEvent.click(await screen.findByRole("button", { name: "Supprimer cette note" }));
    writeActiveRecordingMarker(note.id);
    sessionStorage.clear();
    fireEvent.click(screen.getByRole("button", { name: "Confirmer la suppression" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/autre onglet/);
    expect(deleteNote).not.toHaveBeenCalled();
  });

  it("suit une note qui se termine pendant que la liste est affichée", async () => {
    const store = createMemoryNoteStore();
    const note = await addNote(store, day(1), { status: "processing" });
    render(<NoteList store={store} pollMs={10} />);
    expect(await screen.findByRole("link", { name: /transcription à terminer/ })).toBeVisible();

    await store.updateNote(note.id, { status: "done", text: "compte rendu prêt" });

    expect(
      await screen.findByRole("link", { name: /compte rendu prêt.*État : Terminée/ }),
    ).toBeVisible();
  });

  it("cesse de relire la base quand toutes les notes sont terminées", async () => {
    const store = createMemoryNoteStore();
    await addNote(store, day(1), { text: "finie" });
    const listNotes = vi.spyOn(store, "listNotes");
    render(<NoteList store={store} pollMs={5} />);
    await screen.findByRole("link", { name: /finie/ });

    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(listNotes).toHaveBeenCalledTimes(1);
  });

  it("ne dit plus que l'écran d'enregistrement doit rester ouvert", async () => {
    const store = createMemoryNoteStore();
    await addNote(store, day(1), { status: "processing" });
    render(<NoteList store={store} />);
    expect(await screen.findByText("Ça avance tout seul tant que VoxNote est ouverte.")).toBeVisible();
  });

  it("propose de réessayer si la lecture locale échoue", async () => {
    const store = createMemoryNoteStore();
    vi.spyOn(store, "listNotes").mockRejectedValueOnce(new Error("panne"));
    render(<NoteList store={store} />);

    fireEvent.click(await screen.findByRole("button", { name: "Réessayer" }));
    expect(await screen.findByText(/pas encore de note/i)).toBeInTheDocument();
  });
});
