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
    await saveProposal(store, noteId, result, replacing);
  } catch {
    setJob(noteId, { phase: "unsaved", reason: "storage", proposal: result });
  }
}

/**
 * Écrit un résumé reçu, sauf si le résumé enregistré porte des retouches autres
 * que celles que l'utilisateur a accepté de remplacer (`replacing`). Vérifié au
 * moment d'écrire : un autre onglet peut retoucher à tout instant.
 */
async function saveProposal(
  store: NoteStore,
  noteId: string,
  proposal: NoteSummary,
  replacing: string | undefined,
): Promise<void> {
  let refused = false;
  const note = await store.updateNoteWith(noteId, ({ summary }) => {
    refused = Boolean(summary?.edited) && summary?.text !== replacing;
    return refused ? null : { summary: proposal };
  });
  // Note supprimée entre-temps : son résumé ne doit pas lui survivre.
  if (!note) setJob(noteId, undefined);
  else if (refused) setJob(noteId, { phase: "unsaved", reason: "edited", proposal });
  else setJob(noteId, { phase: "done" });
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
      // La retouche se greffe sur le résumé présent au moment d'écrire.
      const note = await store.updateNoteWith(noteId, ({ summary }) =>
        summary ? { summary: { ...summary, text, edited: true } } : null,
      );
      if (!note?.summary) throw new NoteNotFoundError(noteId);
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
    /**
     * Remplace le résumé enregistré par celui resté en attente. L'accord porte
     * sur le résumé affiché : s'il a été retouché depuis, on redemande.
     */
    keepProposal: async (proposal: NoteSummary) => {
      try {
        await saveProposal(store, noteId, proposal, loaded?.summary?.text);
      } catch {
        setJob(noteId, { phase: "unsaved", reason: "storage", proposal });
      }
    },
    dismiss: () => setJob(noteId, undefined),
  };
}
