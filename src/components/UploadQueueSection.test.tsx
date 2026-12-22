import { act, render, screen, waitFor } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createMemoryNoteStore } from "@/lib/store/memory";
import type { QueueSegmentContext } from "@/lib/upload/queue";
import type { NoteStore } from "@/types/notes";

import { forgetPendingDeletion, setPendingDeletion } from "./pendingCleanup";
import UploadQueueSection, {
  UploadQueueProvider,
  type UploadQueueOptionsProps,
} from "./UploadQueueSection";

const navigation = vi.hoisted(() => ({ pathname: "/" }));
vi.mock("next/navigation", () => ({ usePathname: () => navigation.pathname }));

function section(store: NoteStore, queue: UploadQueueOptionsProps, children: React.ReactNode) {
  return (
    <UploadQueueProvider store={store} isOnline={() => true} {...queue}>
      {children}
    </UploadQueueProvider>
  );
}

async function seedPendingNote(store: NoteStore) {
  const note = await store.createNote({ lang: "fr" });
  await store.updateNote(note.id, { status: "processing" });
  await store.appendSegment({
    noteId: note.id,
    seq: 0,
    blob: new Blob(["audio"]),
    mimeType: "audio/webm",
    durationMs: 1000,
  });
  return note;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Un léger délai réel (pas juste une microtâche) force React à committer
// l'état intermédiaire "syncing" avant que la file ne retombe à "idle" :
// sans lui, un traitement trop rapide peut sauter l'état observable entre
// deux rendus, ce qui n'a rien à voir avec le comportement testé ici.
function fakeTransport() {
  const uploadSegment = vi.fn(async (ctx: QueueSegmentContext) => {
    await delay(10);
    return `https://blob.example/${ctx.noteId}/${ctx.seq}`;
  });
  const transcribeSegment = vi.fn(async () => {
    await delay(10);
    return { text: "bonjour", provider: "groq" as const };
  });
  return { uploadSegment, transcribeSegment };
}

describe("UploadQueueSection", () => {
  it("affiche la progression de la note suivie une fois ses segments traités", async () => {
    const store = createMemoryNoteStore();
    const note = await store.createNote({ lang: "fr" });
    await store.updateNote(note.id, { status: "processing" });
    await store.appendSegment({
      noteId: note.id,
      seq: 0,
      blob: new Blob(["audio"]),
      mimeType: "audio/webm",
      durationMs: 1000,
    });
    const { uploadSegment, transcribeSegment } = fakeTransport();

    render(
      section(store, { uploadSegment, transcribeSegment },
      <UploadQueueSection
        noteId={note.id}
        segmentCount={1}
        onAnnounce={vi.fn()}
      />),
    );

    await waitFor(() => expect(screen.getByTestId("upload-progress")).toHaveTextContent("1 / 1"));
  });

  it("annonce la fin de la transcription au passage syncing -> idle", async () => {
    const store = createMemoryNoteStore();
    const note = await store.createNote({ lang: "fr" });
    await store.updateNote(note.id, { status: "processing" });
    await store.appendSegment({
      noteId: note.id,
      seq: 0,
      blob: new Blob(["audio"]),
      mimeType: "audio/webm",
      durationMs: 1000,
    });
    const { uploadSegment, transcribeSegment } = fakeTransport();
    const onAnnounce = vi.fn();

    render(
      section(store, { uploadSegment, transcribeSegment },
      <UploadQueueSection
        noteId={note.id}
        segmentCount={1}
        onAnnounce={onAnnounce}
      />),
    );

    await waitFor(() => expect(onAnnounce).toHaveBeenCalledWith("Transcription terminée."));
  });

  it("réveille la file quand segmentCount augmente", async () => {
    const store = createMemoryNoteStore();
    const note = await store.createNote({ lang: "fr" });
    await store.updateNote(note.id, { status: "processing" });
    const { uploadSegment, transcribeSegment } = fakeTransport();

    const { rerender } = render(
      section(store, { uploadSegment, transcribeSegment },
      <UploadQueueSection
        noteId={note.id}
        segmentCount={0}
        onAnnounce={vi.fn()}
      />),
    );

    await store.appendSegment({
      noteId: note.id,
      seq: 0,
      blob: new Blob(["audio"]),
      mimeType: "audio/webm",
      durationMs: 1000,
    });
    rerender(
      section(store, { uploadSegment, transcribeSegment },
      <UploadQueueSection
        noteId={note.id}
        segmentCount={1}
        onAnnounce={vi.fn()}
      />),
    );

    await waitFor(() => expect(uploadSegment).toHaveBeenCalled());
  });
});

describe("UploadQueueProvider", () => {
  it("n'envoie jamais une note à la suppression non terminée, même après rechargement", async () => {
    const store = createMemoryNoteStore();
    const deleted = await seedPendingNote(store);
    const kept = await seedPendingNote(store);
    setPendingDeletion(deleted.id, "unconfirmed");
    const transport = fakeTransport();

    render(section(store, transport, null));

    await waitFor(() => expect(transport.transcribeSegment).toHaveBeenCalledTimes(1));
    await act(() => delay(50));
    expect(transport.uploadSegment.mock.calls.map(([ctx]) => ctx.noteId)).toEqual([kept.id]);
    forgetPendingDeletion(deleted.id);
  });

  afterEach(() => {
    navigation.pathname = "/";
    window.localStorage.clear();
  });

  function otherTabRecords(noteId: string) {
    window.localStorage.setItem(
      "voxnote:active-recording",
      JSON.stringify({ noteId, tabId: "un-autre-onglet", updatedAt: Date.now() }),
    );
    window.dispatchEvent(new StorageEvent("storage"));
  }

  it.each(["/notes", "/note/abc"])("fait tourner la file sur %s, sans écran d'enregistrement", async (path) => {
    navigation.pathname = path;
    const store = createMemoryNoteStore();
    const note = await seedPendingNote(store);

    render(section(store, fakeTransport(), <p>page</p>));

    await waitFor(async () => expect((await store.getNote(note.id))?.status).toBe("done"));
  });

  it.each(["/login", "/confidentialite"])("ne lit rien et n'envoie rien sur %s", async (path) => {
    navigation.pathname = path;
    const store = createMemoryNoteStore();
    await seedPendingNote(store);
    const listNotes = vi.spyOn(store, "listNotes");
    const transport = fakeTransport();

    render(section(store, transport, <p>page</p>));
    await act(() => delay(30));

    expect(listNotes).not.toHaveBeenCalled();
    expect(transport.uploadSegment).not.toHaveBeenCalled();
  });

  it("ne touche pas au stockage pendant le rendu serveur", async () => {
    const store = createMemoryNoteStore();
    const listNotes = vi.spyOn(store, "listNotes");

    expect(renderToString(section(store, fakeTransport(), <p>page</p>))).toContain("page");
    expect(listNotes).not.toHaveBeenCalled();
  });

  it("se suspend quand un autre onglet se met à enregistrer, puis repart", async () => {
    const store = createMemoryNoteStore();
    const transport = fakeTransport();
    render(section(store, transport, <p>page</p>));
    await act(() => delay(10));

    act(() => otherTabRecords("ailleurs"));
    const note = await seedPendingNote(store);
    window.dispatchEvent(new Event("online"));
    await act(() => delay(30));
    expect(transport.uploadSegment).not.toHaveBeenCalled();

    act(() => {
      window.localStorage.clear();
      window.dispatchEvent(new StorageEvent("storage"));
    });
    await waitFor(async () => expect((await store.getNote(note.id))?.status).toBe("done"));
  });

  it("garde la même file pendant une pause : un segment en vol n'est pas retraité", async () => {
    const store = createMemoryNoteStore();
    const note = await seedPendingNote(store);
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const transport = fakeTransport();
    transport.transcribeSegment.mockImplementation(async () => {
      await gate;
      return { text: "bonjour", provider: "groq" as const };
    });
    render(section(store, transport, <p>page</p>));
    await waitFor(() => expect(transport.transcribeSegment).toHaveBeenCalledTimes(1));

    act(() => otherTabRecords("ailleurs"));
    act(() => {
      window.localStorage.clear();
      window.dispatchEvent(new StorageEvent("storage"));
    });
    await act(() => delay(30));
    expect(transport.transcribeSegment).toHaveBeenCalledTimes(1);

    act(() => release());
    await waitFor(async () => expect((await store.getNote(note.id))?.status).toBe("done"));
    expect(transport.transcribeSegment).toHaveBeenCalledTimes(1);
  });

  it("ne clôt les notes orphelines qu'à la reprise, pas pendant la pause", async () => {
    const store = createMemoryNoteStore();
    const view = render(section(store, fakeTransport(), <p>page</p>));
    await act(() => delay(10));
    act(() => otherTabRecords("ailleurs"));

    const note = await store.createNote({ lang: "fr" });
    await store.appendSegment({
      noteId: note.id,
      seq: 0,
      blob: new Blob(["audio"]),
      mimeType: "audio/webm",
      durationMs: 1000,
    });
    navigation.pathname = "/notes";
    view.rerender(section(store, fakeTransport(), <p>page</p>));
    await act(() => delay(30));
    expect((await store.getNote(note.id))?.status).toBe("recording");

    act(() => {
      window.localStorage.clear();
      window.dispatchEvent(new StorageEvent("storage"));
    });
    await waitFor(async () => expect((await store.getNote(note.id))?.status).toBe("done"));
  });
});
