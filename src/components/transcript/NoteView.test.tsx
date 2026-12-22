import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createDeleteNote } from "@/components/deleteNote";
import { UploadQueueProvider } from "@/components/UploadQueueSection";
import { createMemoryNoteStore } from "@/lib/store/memory";
import type { NoteStore, SegmentStatus } from "@/types/notes";

import { readDraft, writeDraft } from "./draftJournal";
import NoteView from "./NoteView";

vi.mock("next/navigation", () => ({ usePathname: () => "/note/x" }));

const writeText = vi.fn<(text: string) => Promise<void>>();

function setNavigator(name: "clipboard" | "share", value: unknown) {
  Object.defineProperty(navigator, name, { configurable: true, value });
}

beforeEach(() => {
  writeText.mockReset().mockResolvedValue(undefined);
  setNavigator("clipboard", { writeText });
});

afterEach(() => {
  window.localStorage.clear();
  setNavigator("share", undefined);
  vi.restoreAllMocks();
});

/** Les transcripts sont insérés dans l'ordre du tableau, chacun avec son `seq`. */
async function seed(
  parts: Array<{ seq: number; text?: string; status?: SegmentStatus }>,
): Promise<{ store: NoteStore; noteId: string }> {
  const store = createMemoryNoteStore();
  const note = await store.createNote({ lang: "fr", title: "Ma note" });
  for (const part of parts) {
    const segment = await store.appendSegment({
      noteId: note.id,
      seq: part.seq,
      blob: new Blob(["a"]),
      mimeType: "audio/webm",
      durationMs: 1000,
    });
    await store.updateSegment(segment.id, { status: part.status ?? "done" });
    if (part.text !== undefined) {
      await store.putTranscript({
        noteId: note.id,
        seq: part.seq,
        text: part.text,
        provider: "groq",
        createdAt: 1,
      });
    }
  }
  await store.updateNote(note.id, { status: "done" });
  return { store, noteId: note.id };
}

async function textbox(): Promise<HTMLTextAreaElement> {
  return (await screen.findByRole("textbox", { name: /texte de la note/i })) as HTMLTextAreaElement;
}

const click = (name: RegExp) =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });

describe("NoteView", () => {
  it("assemble par seq même quand les transcripts arrivent dans le désordre", async () => {
    const { store, noteId } = await seed([
      { seq: 2, text: "trois" },
      { seq: 0, text: "un" },
      { seq: 1, text: "deux" },
    ]);
    render(<NoteView noteId={noteId} store={store} />);
    expect((await textbox()).value).toBe("un\n\ndeux\n\ntrois");
    expect(screen.queryByTestId("incomplete-notice")).toBeNull();
  });

  it("préfère le texte édité à l'assemblage", async () => {
    const { store, noteId } = await seed([{ seq: 0, text: "brut" }]);
    await store.updateNote(noteId, { text: "corrigé", textEdited: true });
    render(<NoteView noteId={noteId} store={store} />);
    expect((await textbox()).value).toBe("corrigé");
  });

  it("persiste une édition après le debounce et la relit au remontage", async () => {
    const { store, noteId } = await seed([{ seq: 0, text: "brut" }]);
    const first = render(<NoteView noteId={noteId} store={store} debounceMs={10} />);
    fireEvent.change(await textbox(), { target: { value: "corrigé" } });
    await screen.findByText("Modification enregistrée.");
    expect(await store.getNote(noteId)).toMatchObject({ text: "corrigé", textEdited: true });
    first.unmount();
    render(<NoteView noteId={noteId} store={store} />);
    expect((await textbox()).value).toBe("corrigé");
  });

  it.each([
    ["au démontage", (unmount: () => void) => unmount()],
    ["quand la page est quittée", () => window.dispatchEvent(new Event("pagehide"))],
  ])("force l'écriture en attente %s", async (_label, leave) => {
    const { store, noteId } = await seed([{ seq: 0, text: "brut" }]);
    const view = render(<NoteView noteId={noteId} store={store} debounceMs={60_000} />);
    fireEvent.change(await textbox(), { target: { value: "dernière frappe" } });
    await act(async () => {
      leave(view.unmount);
    });
    await waitFor(async () => expect((await store.getNote(noteId))?.text).toBe("dernière frappe"));
  });

  it("rejoue la saisie dont l'écriture n'a pas abouti avant le rechargement", async () => {
    const { store, noteId } = await seed([{ seq: 0, text: "brut" }]);
    // IndexedDB coupée par le déchargement : la promesse ne se résout jamais.
    const update = vi.spyOn(store, "updateNote").mockReturnValue(new Promise(() => {}));
    const first = render(<NoteView noteId={noteId} store={store} debounceMs={60_000} />);
    fireEvent.change(await textbox(), { target: { value: "tapé juste avant" } });
    act(() => void window.dispatchEvent(new Event("pagehide")));
    expect(readDraft(noteId)).toBe("tapé juste avant");
    first.unmount();
    update.mockRestore();

    render(<NoteView noteId={noteId} store={store} />);
    expect((await textbox()).value).toBe("tapé juste avant");
    await screen.findByText("Modification enregistrée.");
    expect(await store.getNote(noteId)).toMatchObject({
      text: "tapé juste avant",
      textEdited: true,
    });
    expect(readDraft(noteId)).toBeNull();
  });

  it("la suppression de la note efface aussi le brouillon de secours", async () => {
    const { store, noteId } = await seed([{ seq: 0, text: "brut" }]);
    writeDraft(noteId, "secret");
    await createDeleteNote(store, vi.fn().mockResolvedValue(new Response(null)))(noteId);
    expect(readDraft(noteId)).toBeNull();
  });

  it("réessaie depuis la note un passage en erreur", async () => {
    const { store, noteId } = await seed([
      { seq: 0, text: "début" },
      { seq: 1, status: "error" },
    ]);
    const transcribeSegment = vi
      .fn()
      .mockRejectedValueOnce(new Error("encore"))
      .mockResolvedValue({ text: "fin", provider: "groq" });
    render(
      <UploadQueueProvider
        store={store}
        uploadSegment={async () => "https://blob.example/x"}
        transcribeSegment={transcribeSegment}
        isOnline={() => true}
      >
        <NoteView noteId={noteId} store={store} pollMs={10} />
      </UploadQueueProvider>,
    );
    // La file a fait son essai automatique, qui échoue : elle attend son délai.
    await waitFor(() => expect(transcribeSegment).toHaveBeenCalledTimes(1));
    const retry = await screen.findByRole("button", { name: "Réessayer le passage 2" });
    await waitFor(() => expect(retry).toBeEnabled());
    fireEvent.click(retry);

    await waitFor(() => expect(screen.queryByTestId("incomplete-notice")).toBeNull());
    expect((await textbox()).value).toBe("début\n\nfin");
  });

  it("ne renvoie plus vers l'accueil pour faire avancer l'envoi", async () => {
    const { store, noteId } = await seed([{ seq: 0, status: "transcribing" }]);
    render(<NoteView noteId={noteId} store={store} />);
    await textbox();
    expect(screen.getByTestId("incomplete-notice").textContent).toMatch(
      /avance tout seul tant que VoxNote reste ouverte/,
    );
    expect(screen.queryByRole("link", { name: /accueil/i })).toBeNull();
  });

  it("signale un échec d'enregistrement", async () => {
    const { store, noteId } = await seed([{ seq: 0, text: "brut" }]);
    vi.spyOn(store, "updateNote").mockRejectedValue(new Error("quota"));
    render(<NoteView noteId={noteId} store={store} debounceMs={10} />);
    fireEvent.change(await textbox(), { target: { value: "x" } });
    expect((await screen.findByRole("alert")).textContent).toMatch(/pas pu être enregistrée/);
  });

  it("copie intégralement un transcript de 10 000 mots", async () => {
    const words = Array.from({ length: 10_000 }, (_, i) => `mot${i}`);
    const { store, noteId } = await seed([
      { seq: 1, text: words.slice(5000).join(" ") },
      { seq: 0, text: words.slice(0, 5000).join(" ") },
    ]);
    render(<NoteView noteId={noteId} store={store} />);
    await textbox();
    await click(/copier/i);

    const expected = `${words.slice(0, 5000).join(" ")}\n\n${words.slice(5000).join(" ")}`;
    const copied = writeText.mock.calls[0]?.[0] ?? "";
    expect(copied).toHaveLength(expected.length);
    expect(copied.split(/\s+/)).toHaveLength(10_000);
    expect(copied).toBe(expected);
    expect(screen.getByRole("status").textContent).toBe("Texte copié.");
  });

  it("annonce un échec de copie", async () => {
    writeText.mockRejectedValue(new Error("refusé"));
    const { store, noteId } = await seed([{ seq: 0, text: "brut" }]);
    render(<NoteView noteId={noteId} store={store} />);
    await textbox();
    await click(/copier/i);
    expect(screen.getByRole("alert").textContent).toMatch(/copie n'a pas fonctionné/);
  });

  it("utilise le partage natif quand il existe", async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    setNavigator("share", share);
    const { store, noteId } = await seed([{ seq: 0, text: "brut" }]);
    render(<NoteView noteId={noteId} store={store} />);
    await textbox();
    await click(/partager/i);
    expect(share).toHaveBeenCalledWith({ title: "Ma note", text: "brut" });
    expect(writeText).not.toHaveBeenCalled();
    expect(screen.queryByRole("link", { name: /e-mail/i })).toBeNull();
  });

  it("ne fait rien quand le partage est annulé", async () => {
    setNavigator("share", vi.fn().mockRejectedValue(new DOMException("annulé", "AbortError")));
    const { store, noteId } = await seed([{ seq: 0, text: "brut" }]);
    render(<NoteView noteId={noteId} store={store} />);
    await textbox();
    await click(/partager/i);
    expect(writeText).not.toHaveBeenCalled();
    expect(screen.queryByRole("link", { name: /e-mail/i })).toBeNull();
  });

  it("se replie sur le presse-papiers et mailto sans partage natif", async () => {
    const { store, noteId } = await seed([{ seq: 0, text: "brut" }]);
    render(<NoteView noteId={noteId} store={store} />);
    await textbox();
    await click(/partager/i);
    expect(writeText).toHaveBeenCalledWith("brut");
    expect(screen.getByRole("link", { name: /e-mail/i }).getAttribute("href")).toBe(
      "mailto:?subject=Ma%20note&body=brut",
    );
  });

  it.each([
    ["txt", "ma-note.txt", "brut"],
    ["md", "ma-note.md", "# Ma note"],
  ])("télécharge un fichier .%s", async (extension, fileName, expected) => {
    const blobs: Blob[] = [];
    URL.createObjectURL = vi.fn((blob: Blob) => {
      blobs.push(blob);
      return "blob:test";
    });
    URL.revokeObjectURL = vi.fn();
    const names: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      names.push(this.download);
    });
    const { store, noteId } = await seed([{ seq: 0, text: "brut" }]);
    render(<NoteView noteId={noteId} store={store} />);
    await textbox();
    await click(new RegExp(`exporter en \\.${extension}`, "i"));
    expect(names).toEqual([fileName]);
    expect(await blobs[0]?.text()).toContain(expected);
  });

  it("affiche une note introuvable", async () => {
    render(<NoteView noteId="inconnue" store={createMemoryNoteStore()} />);
    expect(await screen.findByRole("heading", { name: /introuvable/i })).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("affiche une erreur si la base est illisible", async () => {
    const store = createMemoryNoteStore();
    vi.spyOn(store, "listSegments").mockRejectedValue(new Error("x"));
    render(<NoteView noteId="n" store={store} />);
    expect((await screen.findByRole("alert")).textContent).toMatch(/impossible de lire/i);
  });

  it("signale une transcription en cours, verrouille l'édition puis se met à jour", async () => {
    const { store, noteId } = await seed([
      { seq: 0, text: "début" },
      { seq: 1, status: "transcribing" },
    ]);
    render(<NoteView noteId={noteId} store={store} pollMs={10} />);
    expect((await textbox()).readOnly).toBe(true);
    expect(screen.getByTestId("incomplete-notice").textContent).toMatch(/incomplet.*1 sur 2/);
    expect(screen.queryByRole("button", { name: /modifier quand même/i })).toBeNull();
    await click(/copier/i);
    expect(screen.getByRole("status").textContent).toBe("Texte partiel copié.");

    const segment = (await store.listSegments(noteId))[1];
    await store.putTranscript({ noteId, seq: 1, text: "fin", provider: "groq", createdAt: 2 });
    await store.updateSegment(segment?.id ?? "", { status: "done" });
    await waitFor(() => expect(screen.queryByTestId("incomplete-notice")).toBeNull());
    expect((await textbox()).value).toBe("début\n\nfin");
    expect((await textbox()).readOnly).toBe(false);
  });

  it("laisse modifier une note en erreur seulement après confirmation", async () => {
    const { store, noteId } = await seed([
      { seq: 0, text: "début" },
      { seq: 1, status: "error" },
    ]);
    render(<NoteView noteId={noteId} store={store} />);
    expect((await textbox()).readOnly).toBe(true);
    expect(screen.getByTestId("incomplete-notice").textContent).toMatch(/En erreur : 1 passage/);
    await click(/modifier quand même/i);
    expect((await textbox()).readOnly).toBe(false);
  });

  it("ne présente pas comme complète une note encore marquée en enregistrement", async () => {
    const { store, noteId } = await seed([{ seq: 0, text: "début" }]);
    await store.updateNote(noteId, { status: "recording" });
    render(<NoteView noteId={noteId} store={store} />);
    await textbox();
    expect(screen.getByTestId("incomplete-notice").textContent).toMatch(/pas marqué comme terminé/);
  });
});
