import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createMemoryNoteStore } from "@/lib/store/memory";
import type { NoteSummary } from "@/types/notes";

import { useSummary } from "./useSummary";

const summaryOf = (text: string): NoteSummary => ({
  template: "reunion",
  text,
  lang: "fr",
  model: "m",
  createdAt: 1,
  edited: true,
});

afterEach(() => vi.unstubAllGlobals());

describe("useSummary — deux onglets", () => {
  it("redemande l'accord si le résumé a encore été retouché avant le remplacement", async () => {
    const store = createMemoryNoteStore();
    const { id } = await store.createNote({ lang: "fr" });
    let answer: (response: Response) => void = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>((resolve) => (answer = resolve))),
    );
    const { result } = renderHook(() => useSummary(store, id));
    act(() => result.current.generate({ noteId: id, text: "t", template: "reunion", lang: "fr" }));
    await store.updateNote(id, { summary: summaryOf("Retouche 1") });
    await act(async () => answer(new Response(JSON.stringify({ summary: "Nouveau" }))));
    await waitFor(() => expect(result.current.summary?.text).toBe("Retouche 1"));

    // L'autre onglet retouche à nouveau : l'écran montre encore « Retouche 1 ».
    await store.updateNote(id, { summary: summaryOf("Retouche 2") });
    const proposal = { ...summaryOf("Nouveau"), edited: undefined };
    await act(() => result.current.keepProposal(proposal));

    expect((await store.getNote(id))?.summary?.text).toBe("Retouche 2");
    expect(result.current.job).toMatchObject({ phase: "unsaved", reason: "edited" });
    await waitFor(() => expect(result.current.summary?.text).toBe("Retouche 2"));

    await act(() => result.current.keepProposal(proposal));
    expect((await store.getNote(id))?.summary?.text).toBe("Nouveau");
  });

  it("abandonne le résumé d'une note supprimée pendant l'attente", async () => {
    const store = createMemoryNoteStore();
    const { id } = await store.createNote({ lang: "fr" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ summary: "Nouveau" }))),
    );
    const { result } = renderHook(() => useSummary(store, id));
    await store.deleteNote(id);

    await act(async () =>
      result.current.generate({ noteId: id, text: "t", template: "reunion", lang: "fr" }),
    );

    await waitFor(() => expect(result.current.job).toBeUndefined());
    await expect(store.getNote(id)).resolves.toBeUndefined();
  });
});
