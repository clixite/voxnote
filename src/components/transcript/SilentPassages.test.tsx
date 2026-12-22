import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { UploadQueueProvider } from "@/components/UploadQueueSection";
import { createMemoryNoteStore } from "@/lib/store/memory";
import type { TranscribeSegmentFn } from "@/lib/upload/queue";
import type { NoteStore } from "@/types/notes";

import { clearDraft, readForced, writeForced } from "./draftJournal";
import NoteView from "./NoteView";

vi.mock("next/navigation", () => ({ usePathname: () => "/note/x" }));

afterEach(() => {
  window.localStorage.clear();
  vi.restoreAllMocks();
});

/** Un segment par entrée : un texte = passage transcrit, `null` = passage muet. */
async function seed(parts: Array<string | null>) {
  const store = createMemoryNoteStore();
  const note = await store.createNote({ lang: "fr", title: "Ma note" });
  const segmentIds: string[] = [];
  for (const [seq, text] of parts.entries()) {
    const segment = await store.appendSegment({
      noteId: note.id,
      seq,
      blob: new Blob(["a"]),
      mimeType: "audio/webm",
      durationMs: 1000,
      silent: text === null,
    });
    segmentIds.push(segment.id);
    await store.updateSegment(segment.id, { status: "done" });
    await store.putTranscript({
      noteId: note.id,
      seq,
      text: text ?? "",
      provider: text === null ? "silence" : "groq",
      createdAt: 1,
    });
  }
  await store.updateNote(note.id, { status: "done" });
  return { store, noteId: note.id, segmentIds };
}

function mount(store: NoteStore, noteId: string, transcribeSegment: TranscribeSegmentFn) {
  return render(
    <UploadQueueProvider
      store={store}
      uploadSegment={async () => "https://blob.example/x"}
      transcribeSegment={transcribeSegment}
      isOnline={() => true}
    >
      <NoteView noteId={noteId} store={store} pollMs={10} debounceMs={10} />
    </UploadQueueProvider>,
  );
}

const textbox = () =>
  screen.getByRole("textbox", { name: /texte de la note/i }) as HTMLTextAreaElement;

async function forceButton(passage: number): Promise<HTMLElement> {
  const button = await screen.findByRole("button", {
    name: `Transcrire quand même le passage ${passage}`,
  });
  await waitFor(() => expect(button).toBeEnabled());
  return button;
}

const found = async () => ({ text: "retrouvé", provider: "groq" });

describe("NoteView : passages sans son", () => {
  it("signale un passage muet à sa place, sans ton d'erreur", async () => {
    const { store, noteId } = await seed(["début", null]);
    render(<NoteView noteId={noteId} store={store} />);
    const list = await screen.findByRole("list", { name: "Passages sans son détecté" });
    expect(list.textContent).toMatch(/Passage 2 : aucun son détecté sur ce passage/);
    expect(list.querySelector(".tone-danger")).toBeNull();
    expect(screen.queryByRole("heading", { name: /aucun son détecté/i })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("explique une note entièrement muette", async () => {
    const { store, noteId } = await seed([null, null]);
    render(<NoteView noteId={noteId} store={store} />);
    expect(
      await screen.findByRole("heading", { name: "Aucun son détecté sur cet enregistrement" }),
    ).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /transcrire quand même/i })).toHaveLength(2);
    expect(textbox().placeholder).toMatch(/aucun son n'a été détecté/);
  });

  it("transcrit quand même, montre l'attente et ignore un second clic", async () => {
    const { store, noteId } = await seed([null]);
    let finish: (value: { text: string; provider: string }) => void = () => {};
    const transcribe = vi.fn(
      () => new Promise<{ text: string; provider: string }>((resolve) => (finish = resolve)),
    );
    mount(store, noteId, transcribe);
    const button = await forceButton(1);
    fireEvent.click(button);
    fireEvent.click(button);

    expect(screen.getByRole("button", { name: "En cours…" })).toBeDisabled();
    await waitFor(() => expect(transcribe).toHaveBeenCalledTimes(1));
    expect(screen.getByText(/transcription en cours/i)).toBeTruthy();

    await act(async () => finish({ text: "retrouvé", provider: "groq" }));
    await waitFor(() => expect(textbox().value).toBe("retrouvé"));
    await waitFor(() =>
      expect(screen.queryByRole("list", { name: "Passages sans son détecté" })).toBeNull(),
    );
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(readForced(noteId)).toEqual([]);
  });

  it("dit que le stockage a refusé, et laisse réessayer", async () => {
    const { store, noteId } = await seed([null]);
    const update = vi.spyOn(store, "updateSegment").mockRejectedValue(new Error("quota"));
    const transcribe = vi.fn(found);
    mount(store, noteId, transcribe);
    fireEvent.click(await forceButton(1));

    expect((await screen.findByRole("alert")).textContent).toMatch(/pas pu être enregistrée/);
    expect(transcribe).not.toHaveBeenCalled();
    update.mockRestore();
    fireEvent.click(await forceButton(1));
    await waitFor(() => expect(textbox().value).toBe("retrouvé"));
  });

  it("dit quand la transcription forcée ne trouve aucune parole", async () => {
    const { store, noteId } = await seed([null]);
    mount(store, noteId, async () => ({ text: "", provider: "groq" }));
    fireEvent.click(await forceButton(1));
    expect(await screen.findByText(/n'a trouvé aucune parole/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "D'accord" }));
    expect(screen.queryByText(/n'a trouvé aucune parole/)).toBeNull();
  });

  it("texte modifié : prévient, puis propose le passage retrouvé, même après rechargement", async () => {
    const { store, noteId } = await seed(["début", null]);
    await store.updateNote(noteId, { text: "mon texte", textEdited: true });
    const first = mount(store, noteId, found);
    const button = await forceButton(2);
    expect(screen.getByText(/ne s'y ajoutera pas tout seul/)).toBeTruthy();
    fireEvent.click(button);
    await screen.findByText(/texte retrouvé, pas encore ajouté/);
    expect(textbox().value).toBe("mon texte");
    first.unmount();

    mount(store, noteId, found);
    fireEvent.click(await screen.findByRole("button", { name: "Ajouter à la fin du texte" }));
    expect(textbox().value).toBe("mon texte\n\nretrouvé");
    expect(screen.queryByText(/pas encore ajouté/)).toBeNull();
    await waitFor(async () =>
      expect((await store.getNote(noteId))?.text).toBe("mon texte\n\nretrouvé"),
    );
    expect(readForced(noteId)).toEqual([]);
  });

  it("texte modifié : « Ne pas ajouter » laisse le texte intact", async () => {
    const { store, noteId } = await seed([null]);
    await store.updateNote(noteId, { text: "mon texte", textEdited: true });
    mount(store, noteId, found);
    fireEvent.click(await forceButton(1));
    fireEvent.click(await screen.findByRole("button", { name: "Ne pas ajouter" }));
    expect(screen.queryByText(/pas encore ajouté/)).toBeNull();
    expect(textbox().value).toBe("mon texte");
  });

  it("la suppression d'une note efface le suivi des reprises", () => {
    writeForced("n", ["s"]);
    clearDraft("n");
    expect(readForced("n")).toEqual([]);
  });
});
