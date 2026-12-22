"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { useSummary, type SummaryJob } from "@/hooks/useSummary";
import { useWakeLock } from "@/hooks/useWakeLock";
import { SUMMARY_TEMPLATE_IDS } from "@/lib/summary/types";
import type { LangSetting, NoteStore, SummaryTemplateId } from "@/types/notes";

import { readDraft, summaryDraftKey } from "./draftJournal";
import { TEMPLATE_LABELS } from "./summary";
import SummaryActions from "./SummaryActions";
import SummaryEditor from "./SummaryEditor";
import SummaryMarkdown from "./SummaryMarkdown";

/** En dessous, un résumé n'apporte rien et le modèle risque de broder. */
const SHORT_TEXT_WORDS = 30;

export interface SummaryPanelProps {
  noteId: string;
  store: NoteStore;
  lang: LangSetting;
  title: string;
  /** Le texte tel qu'affiché, corrections comprises. */
  text: string;
  recording: boolean;
  transcribing: boolean;
  missingPassages: boolean;
  debounceMs: number;
}

function Waiting({ job }: { job: Extract<SummaryJob, { phase: "running" }> }) {
  const [now, setNow] = useState(job.startedAt);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const timer = setInterval(tick, 1000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, []);
  const seconds = Math.max(0, Math.floor((now - job.startedAt) / 1000));

  return (
    <div className="notice tone-info">
      <p className="font-semibold">Résumé en cours de rédaction…</p>
      <div aria-hidden="true" className="skeleton h-2 w-full" />
      <p>
        C&apos;est normal que ce soit long : jusqu&apos;à plusieurs minutes pour un long
        enregistrement. Garde VoxNote ouverte et l&apos;écran allumé, et ne recharge pas la page.
      </p>
      <p aria-hidden="true">
        Temps écoulé : {Math.floor(seconds / 60)} min {seconds % 60} s
      </p>
    </div>
  );
}

/** Résumé d'une note : choisir un type, générer, relire, corriger, copier. */
export default function SummaryPanel({
  noteId,
  store,
  lang,
  title,
  text,
  recording,
  transcribing,
  missingPassages,
  debounceMs,
}: SummaryPanelProps) {
  const { ready, summary, job, generate, saveEdit, showEdit, keepProposal, dismiss } = useSummary(
    store,
    noteId,
  );
  const [choice, setChoice] = useState<SummaryTemplateId | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  // Une retouche interrompue par un rechargement rouvre l'éditeur, qui la rejoue.
  const [restored] = useState(() => readDraft(summaryDraftKey(noteId)));
  const [editing, setEditing] = useState(restored !== null);

  const running = job?.phase === "running";
  const { request: keepAwake, release: allowSleep } = useWakeLock();
  useEffect(() => {
    if (!running) return;
    void keepAwake();
    return () => void allowSleep();
  }, [running, keepAwake, allowSleep]);

  const hasText = text.trim().length > 0;
  if (!ready || (!hasText && !summary && !job)) return null;

  const template = choice ?? summary?.template ?? "reunion";
  const waitReason = recording
    ? "Le résumé sera possible quand l'enregistrement sera terminé."
    : transcribing
      ? "Le résumé sera possible quand la transcription sera terminée."
      : null;
  const short = text.trim().split(/\s+/).length < SHORT_TEXT_WORDS;

  function start() {
    setConfirming(false);
    setChoosing(false);
    generate({
      noteId,
      text,
      template,
      lang,
      replacing: summary?.edited ? summary.text : undefined,
    });
  }

  const picker = (
    <div className="flex flex-col gap-2">
      <fieldset className="flex flex-col gap-2">
        <legend className="text-meta mb-2 font-semibold">C&apos;était quoi ?</legend>
        <div className="grid grid-cols-2 gap-2">
          {SUMMARY_TEMPLATE_IDS.map((id) => (
            <label
              key={id}
              className="rounded-field border-control bg-surface min-h-tap-lg has-checked:border-accent has-checked:bg-accent-soft flex cursor-pointer items-start gap-2 border px-3 py-2"
            >
              <input
                type="radio"
                name="summary-template"
                value={id}
                checked={template === id}
                onChange={() => {
                  setChoice(id);
                  setConfirming(false);
                }}
                aria-describedby={`template-${id}`}
                aria-label={TEMPLATE_LABELS[id].label}
                className="mt-1"
              />
              <span className="text-meta flex flex-col">
                <span className="font-semibold">{TEMPLATE_LABELS[id].label}</span>
                <span id={`template-${id}`} className="text-ink-muted">
                  {TEMPLATE_LABELS[id].hint}
                </span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      {waitReason && <p className="text-meta text-ink-muted">{waitReason}</p>}
      {!waitReason && missingPassages && (
        <p className="notice tone-warn">
          Il manque des passages dans le texte : le résumé ne les couvrira pas.
        </p>
      )}
      {!waitReason && short && (
        <p className="notice tone-warn">
          Il y a très peu de texte : un résumé risque de ne rien apporter, voire d&apos;inventer.
        </p>
      )}

      {confirming ? (
        <div className="notice tone-warn">
          <p className="font-semibold">
            Tu as retouché ce résumé. Le nouveau le remplacera et tes corrections seront perdues.
          </p>
          <button type="button" onClick={start} className="btn btn-secondary">
            Remplacer mon résumé
          </button>
          <button type="button" onClick={() => setConfirming(false)} className="btn btn-quiet">
            Garder mon résumé
          </button>
        </div>
      ) : (
        <button
          type="button"
          disabled={waitReason !== null}
          onClick={() => (summary?.edited ? setConfirming(true) : start())}
          className="btn btn-primary"
        >
          Générer le résumé
        </button>
      )}
    </div>
  );

  return (
    <section aria-labelledby="summary-title" className="card flex flex-col gap-4 p-4">
      <h2 id="summary-title" className="text-title font-bold">
        Résumé
      </h2>
      <p aria-live="polite" className="sr-only">
        {running ? "Résumé en cours de rédaction." : job?.phase === "done" ? "Résumé prêt." : ""}
      </p>

      {job?.phase === "running" && <Waiting job={job} />}
      {job?.phase === "error" && (
        <div role="alert" className="notice tone-danger">
          <p>{job.message}</p>
          {job.unauthenticated && (
            <Link href="/login" className="link min-h-tap inline-flex items-center font-semibold">
              Me reconnecter
            </Link>
          )}
        </div>
      )}
      {job?.phase === "unsaved" && (
        <div className="notice tone-warn">
          <p role="alert" className="font-semibold">
            {job.reason === "edited"
              ? "Un nouveau résumé est arrivé, mais tu as retouché le tien entre-temps. Je n'y touche pas sans ton accord."
              : "Le nouveau résumé n'a pas pu être enregistré sur cet appareil. Copie-le avant de quitter la page."}
          </p>
          <div className="bg-surface text-ink rounded-field max-h-64 overflow-y-auto p-3">
            <SummaryMarkdown markdown={job.proposal.text} />
          </div>
          <SummaryActions title={title} summary={job.proposal} />
          <button
            type="button"
            onClick={() => void keepProposal(job.proposal)}
            className="btn btn-secondary"
          >
            {job.reason === "edited" ? "Remplacer par le nouveau" : "Réessayer d'enregistrer"}
          </button>
          <button type="button" onClick={dismiss} className="btn btn-quiet">
            Abandonner le nouveau
          </button>
        </div>
      )}

      {summary && (
        <>
          <p className="notice tone-warn">
            Rédigé par une IA à partir d&apos;une transcription automatique. Il peut se tromper,
            jusqu&apos;à inventer une décision : vérifie avant de le transmettre.
          </p>
          <p className="text-meta text-ink-muted">
            {TEMPLATE_LABELS[summary.template].label} ·{" "}
            {new Intl.DateTimeFormat("fr-BE", { dateStyle: "short", timeStyle: "short" }).format(
              summary.createdAt,
            )}{" "}
            · modèle {summary.model}
            {summary.edited && " · retouché par toi"}
          </p>
          {editing ? (
            <SummaryEditor
              noteId={noteId}
              store={store}
              value={summary.text}
              debounceMs={debounceMs}
              save={saveEdit}
              onEdit={showEdit}
              onClose={() => setEditing(false)}
            />
          ) : (
            <>
              <div data-testid="summary-content">
                <SummaryMarkdown markdown={summary.text} />
              </div>
              <SummaryActions key={summary.createdAt} title={title} summary={summary} />
              {!running && (
                <button type="button" onClick={() => setEditing(true)} className="btn btn-secondary">
                  Corriger le résumé
                </button>
              )}
            </>
          )}
        </>
      )}

      {!running && !(editing && summary) && hasText && job?.phase !== "unsaved" &&
        (summary && !choosing ? (
          <button type="button" onClick={() => setChoosing(true)} className="btn btn-quiet">
            Refaire le résumé
          </button>
        ) : (
          picker
        ))}
    </section>
  );
}
