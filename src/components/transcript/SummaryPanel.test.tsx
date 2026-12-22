import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createMemoryNoteStore } from "@/lib/store/memory";
import type { NoteStore, NoteSummary, SegmentStatus } from "@/types/notes";

import { readDraft, summaryDraftKey, writeDraft } from "./draftJournal";
import NoteView from "./NoteView";

vi.mock("next/navigation", () => ({ usePathname: () => "/note/x" }));

const LONG_TEXT = Array.from({ length: 40 }, (_, i) => `mot${i}`).join(" ");
const fetchMock = vi.fn<typeof fetch>();
const writeText = vi.fn<(text: string) => Promise<void>>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
});

afterEach(() => {
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

function reply(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

const success = (summary: string) => reply({ summary, model: "modele-test" });

function deferred() {
  let resolve: (response: Response) => void = () => {};
  const promise = new Promise<Response>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

async function seed(
  text = LONG_TEXT,
  status: SegmentStatus = "done",
): Promise<{ store: NoteStore; noteId: string }> {
  const store = createMemoryNoteStore();
  const note = await store.createNote({ lang: "fr", title: "Ma note" });
  const segment = await store.appendSegment({
    noteId: note.id,
    seq: 0,
    blob: new Blob(["a"]),
    mimeType: "audio/webm",
    durationMs: 1000,
  });
  await store.updateSegment(segment.id, { status });
  if (status === "done") {
    await store.putTranscript({ noteId: note.id, seq: 0, text, provider: "groq", createdAt: 1 });
  }
  await store.updateNote(note.id, { status: "done" });
  return { store, noteId: note.id };
}

const summaryOf = (over: Partial<NoteSummary> = {}): NoteSummary => ({
  template: "reunion",
  text: "## En bref\nAncien",
  lang: "fr",
  model: "m",
  createdAt: 1,
  ...over,
});

const view = (store: NoteStore, noteId: string) =>
  render(<NoteView noteId={noteId} store={store} debounceMs={5} />);

const click = async (name: string | RegExp) => {
  const button = await screen.findByRole("button", { name });
  await act(async () => {
    fireEvent.click(button);
  });
};

const sentBody = () => JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as unknown;

describe("Résumé d'une note", () => {
  it.each([
    ["Réunion", "reunion", "Décisions prises", "Pierre : envoyer le devis"],
    ["Cours ou conférence", "cours", "Notions clés", "La photosynthèse"],
  ])("génère et affiche un résumé « %s »", async (label, template, heading, item) => {
    fetchMock.mockResolvedValue(success(`## ${heading}\n- ${item}`));
    const { store, noteId } = await seed();
    view(store, noteId);
    fireEvent.click(await screen.findByRole("radio", { name: label }));
    await click("Générer le résumé");

    expect(await screen.findByRole("heading", { level: 3, name: heading })).toBeTruthy();
    expect(screen.getByRole("listitem").textContent).toBe(item);
    expect(sentBody()).toEqual({ noteId, text: LONG_TEXT, template, lang: "fr" });
    expect(screen.getByText(/il peut se tromper/i)).toBeTruthy();
    expect((await store.getNote(noteId))?.summary).toMatchObject({
      template,
      model: "modele-test",
    });
  });

  it("garde le résumé après remontage", async () => {
    fetchMock.mockResolvedValue(success("## En bref\nPersistant"));
    const { store, noteId } = await seed();
    const first = view(store, noteId);
    await click("Générer le résumé");
    await screen.findByText("Persistant");
    first.unmount();
    view(store, noteId);
    expect(await screen.findByText("Persistant")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("ne remplace un résumé retouché qu'après confirmation", async () => {
    fetchMock.mockResolvedValue(success("## En bref\nNouveau"));
    const { store, noteId } = await seed();
    await store.updateNote(noteId, { summary: summaryOf({ edited: true }) });
    view(store, noteId);
    await click("Refaire le résumé");
    await click("Générer le résumé");
    await click("Garder mon résumé");
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await store.getNote(noteId))?.summary?.text).toContain("Ancien");

    await click("Générer le résumé");
    await click("Remplacer mon résumé");
    await screen.findByText("Nouveau");
    expect((await store.getNote(noteId))?.summary?.edited).toBeUndefined();
  });

  it("ne détruit pas un résumé retouché pendant l'attente", async () => {
    const pending = deferred();
    fetchMock.mockReturnValue(pending.promise);
    const { store, noteId } = await seed();
    view(store, noteId);
    await click("Générer le résumé");
    await store.updateNote(noteId, { summary: summaryOf({ edited: true, text: "À moi" }) });
    await act(async () => pending.resolve(success("Nouveau")));
    expect((await screen.findByRole("alert")).textContent).toMatch(/retouché le tien/);
    expect((await store.getNote(noteId))?.summary?.text).toBe("À moi");
    await click("Remplacer par le nouveau");
    await waitFor(async () => expect((await store.getNote(noteId))?.summary?.text).toBe("Nouveau"));
  });

  it("enregistre une retouche et la protège", async () => {
    const { store, noteId } = await seed();
    await store.updateNote(noteId, { summary: summaryOf() });
    const first = view(store, noteId);
    await click("Corriger le résumé");
    fireEvent.change(screen.getByRole("textbox", { name: /ton résumé/i }), {
      target: { value: "## En bref\nCorrigé" },
    });
    await screen.findByText("Retouche enregistrée.");
    await click("Terminer");
    expect(screen.getByText("Corrigé")).toBeTruthy();
    expect((await store.getNote(noteId))?.summary).toMatchObject({ edited: true });
    first.unmount();
    view(store, noteId);
    expect(await screen.findByText("Corrigé")).toBeTruthy();
  });

  it("rejoue une retouche interrompue par un rechargement", async () => {
    const { store, noteId } = await seed();
    await store.updateNote(noteId, { summary: summaryOf() });
    writeDraft(summaryDraftKey(noteId), "Retouche de secours");
    view(store, noteId);
    const box = await screen.findByRole("textbox", { name: /ton résumé/i });
    expect((box as HTMLTextAreaElement).value).toBe("Retouche de secours");
    await screen.findByText("Retouche enregistrée.");
    expect((await store.getNote(noteId))?.summary?.text).toBe("Retouche de secours");
    expect(readDraft(summaryDraftKey(noteId))).toBeNull();
  });

  it("montre l'attente, empêche un second appel, même après avoir quitté la page", async () => {
    const pending = deferred();
    fetchMock.mockReturnValue(pending.promise);
    const { store, noteId } = await seed();
    const first = view(store, noteId);
    await click("Générer le résumé");
    expect(screen.getByText(/c'est normal que ce soit long/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Générer le résumé" })).toBeNull();
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);

    first.unmount();
    view(store, noteId);
    expect(await screen.findByText(/résumé en cours de rédaction…/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Générer le résumé" })).toBeNull();

    await act(async () => pending.resolve(success("Arrivé")));
    expect(await screen.findByText("Arrivé")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("affiche le refus « trop long » tel quel, sans relance", async () => {
    const message = "Ce transcript est trop long pour être résumé en une fois (environ 30000 mots).";
    fetchMock.mockResolvedValue(
      reply({ error: "PAYLOAD_TOO_LARGE", message, retryable: false }, 413),
    );
    const { store, noteId } = await seed();
    view(store, noteId);
    await click("Générer le résumé");
    expect((await screen.findByRole("alert")).textContent).toBe(message);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("explique une coupure réseau sans relancer", async () => {
    fetchMock.mockRejectedValue(new TypeError("Load failed"));
    const { store, noteId } = await seed();
    view(store, noteId);
    await click("Générer le résumé");
    expect((await screen.findByRole("alert")).textContent).toMatch(/connexion a été coupée/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("ne propose rien pour une note sans texte", async () => {
    const { store, noteId } = await seed("   ");
    view(store, noteId);
    await screen.findByRole("textbox", { name: /texte de la note/i });
    await act(async () => {});
    expect(screen.queryByRole("heading", { name: "Résumé" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Générer le résumé" })).toBeNull();
  });

  it("attend la fin de la transcription", async () => {
    const { store, noteId } = await seed();
    await store.appendSegment({
      noteId,
      seq: 1,
      blob: new Blob(["a"]),
      mimeType: "audio/webm",
      durationMs: 1000,
    });
    view(store, noteId);
    expect(await screen.findByRole("button", { name: "Générer le résumé" })).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("n'interprète aucun HTML venu du modèle", async () => {
    const hostile =
      '## <img src=x onerror="alert(1)">\n- <script>alert(2)</script>\n- [clic](javascript:alert(3))';
    const { store, noteId } = await seed();
    await store.updateNote(noteId, { summary: summaryOf({ text: hostile }) });
    view(store, noteId);
    const content = await screen.findByTestId("summary-content");
    expect(content.querySelector("img, script, a")).toBeNull();
    expect(content.textContent).toContain('<img src=x onerror="alert(1)">');
    expect(content.textContent).toContain("<script>alert(2)</script>");
  });

  it("copie le résumé sans Markdown, avec sa provenance", async () => {
    const { store, noteId } = await seed();
    await store.updateNote(noteId, {
      summary: summaryOf({ text: "## Décisions prises\n- **Budget** validé (à vérifier)" }),
    });
    view(store, noteId);
    await click("Copier le résumé");
    const copied = writeText.mock.calls[0]?.[0] ?? "";
    expect(copied).toMatch(/^Décisions prises\n- Budget validé \(à vérifier\)\n\n/);
    expect(copied).toMatch(/rédigé par une IA/);
    expect(screen.getByText("Résumé copié.")).toBeTruthy();
  });
});
