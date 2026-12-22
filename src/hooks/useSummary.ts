"use client";

/**
 * Demande et persistance du résumé d'une note.
 *
 * La génération dure jusqu'à plusieurs minutes et coûte à chaque appel. Son
 * état vit donc hors des composants : quitter la note puis y revenir retrouve
 * la demande en cours au lieu d'en permettre une seconde. Aucune relance
 * automatique, aucun délai maximal côté client : une requête lente n'est pas
 * une requête perdue.
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

import { NoteNotFoundError } from "@/lib/store/errors";
import type { SummaryRequestBody, SummaryResponseBody } from "@/lib/summary/types";
import type { ApiErrorBody } from "@/types/api";
import type { NoteStore, NoteSummary } from "@/types/notes";

export type SummaryJob =
  | { phase: "running"; startedAt: number }
  | { phase: "done" }
  | { phase: "error"; message: string; unauthenticated: boolean }
  /** Résumé reçu mais pas écrit : on ne le jette pas, il a été payé. */
  | { phase: "unsaved"; reason: "edited" | "storage"; proposal: NoteSummary };

export interface GenerateInput extends SummaryRequestBody {
  /** Texte du résumé retouché que l'utilisateur a accepté de remplacer. */
  replacing?: string;
}

const NETWORK_MESSAGE =
  "La connexion a été coupée avant l'arrivée du résumé. Ton texte est intact. Vérifie ta connexion, puis relance toi-même : ce sera une nouvelle demande.";
const UNREADABLE_MESSAGE =
  "Le serveur n'a pas renvoyé de résumé (il a peut-être mis trop de temps). Ton texte est intact : tu peux relancer.";

const jobs = new Map<string, SummaryJob>();
const listeners = new Set<() => void>();

function warnBeforeUnload(event: BeforeUnloadEvent): void {
  event.preventDefault();
}

function setJob(noteId: string, job: SummaryJob | undefined): void {
  if (job) jobs.set(noteId, job);
  else jobs.delete(noteId);
  // Recharger la page perdrait une réponse déjà payée.
  const running = [...jobs.values()].some((j) => j.phase === "running");
  if (running) window.addEventListener("beforeunload", warnBeforeUnload);
  else window.removeEventListener("beforeunload", warnBeforeUnload);
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

async function requestSummary(body: SummaryRequestBody): Promise<NoteSummary | SummaryJob> {
  const failure = (message: string, unauthenticated = false): SummaryJob => ({
    phase: "error",
    message,
    unauthenticated,
  });
  let response: Response;
  try {
    response = await fetch("/api/summary", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    return failure(NETWORK_MESSAGE);
  }
  const parsed = (await response.json().catch(() => null)) as
    | (Partial<SummaryResponseBody> & Partial<ApiErrorBody>)
    | null;
  if (!response.ok) {
    // Le message du serveur est affiché tel quel.
    return failure(parsed?.message ?? UNREADABLE_MESSAGE, response.status === 401);
  }
  if (typeof parsed?.summary !== "string" || !parsed.summary.trim()) {
    return failure(UNREADABLE_MESSAGE);
  }
  return {
    template: body.template,
    text: parsed.summary,
    lang: body.lang,
    model: parsed.model ?? "inconnu",
    createdAt: Date.now(),
  };
}

async function generate(store: NoteStore, { replacing, ...body }: GenerateInput): Promise<void> {
  const { noteId } = body;
  if (jobs.get(noteId)?.phase === "running") return;
  setJob(noteId, { phase: "running", startedAt: Date.now() });

  const result = await requestSummary(body);
  if ("phase" in result) {
    setJob(noteId, result);
    return;
  }
  try {
    const current = (await store.getNote(noteId))?.summary;
    // Retouché pendant l'attente (autre onglet) : jamais écrasé en silence.
    if (current?.edited && current.text !== replacing) {
      setJob(noteId, { phase: "unsaved", reason: "edited", proposal: result });
      return;
    }
    await store.updateNote(noteId, { summary: result });
    setJob(noteId, { phase: "done" });
  } catch (error) {
    // Note supprimée entre-temps : son résumé ne doit pas lui survivre.
    if (error instanceof NoteNotFoundError) setJob(noteId, undefined);
    else setJob(noteId, { phase: "unsaved", reason: "storage", proposal: result });
  }
}

export function useSummary(store: NoteStore, noteId: string) {
  const job = useSyncExternalStore(
    subscribe,
    () => jobs.get(noteId),
    () => undefined,
  );
  // `null` tant que la note n'a pas été relue : on ne propose rien avant.
  const [loaded, setLoaded] = useState<{ summary: NoteSummary | undefined } | null>(null);

  useEffect(() => {
    let cancelled = false;
    store.getNote(noteId).then(
      (note) => {
        if (!cancelled) setLoaded({ summary: note?.summary });
      },
      () => {
        // La page signale déjà une base illisible.
      },
    );
    return () => {
      cancelled = true;
    };
  }, [store, noteId, job]);

  /** Écrit une retouche : le résumé est alors protégé contre l'écrasement. */
  const saveEdit = useCallback(
    async (text: string) => {
      const note = await store.getNote(noteId);
      if (!note?.summary) throw new NoteNotFoundError(noteId);
      await store.updateNote(noteId, { summary: { ...note.summary, text, edited: true } });
    },
    [store, noteId],
  );

  const showEdit = useCallback((text: string) => {
    setLoaded((state) =>
      state?.summary ? { summary: { ...state.summary, text, edited: true } } : state,
    );
  }, []);

  return {
    ready: loaded !== null,
    summary: loaded?.summary,
    job,
    generate: (input: GenerateInput) => void generate(store, input),
    saveEdit,
    showEdit,
    /** Remplace le résumé enregistré par celui resté en attente. */
    keepProposal: async (proposal: NoteSummary) => {
      try {
        await store.updateNote(noteId, { summary: proposal });
        setJob(noteId, { phase: "done" });
      } catch {
        setJob(noteId, { phase: "unsaved", reason: "storage", proposal });
      }
    },
    dismiss: () => setJob(noteId, undefined),
  };
}
