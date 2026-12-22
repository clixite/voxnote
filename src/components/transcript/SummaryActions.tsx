"use client";

import { useState } from "react";

import type { NoteSummary } from "@/types/notes";

import { writeClipboard } from "./NoteActions";
import { summaryToShare } from "./summary";
import { buildMailto } from "./transcript";

type Feedback =
  | { kind: "none" }
  | { kind: "copied" }
  | { kind: "failed" }
  | { kind: "mail"; href: string; copied: boolean; bodyIncluded: boolean };

/** Copier et partager le résumé, avec sa provenance. */
export default function SummaryActions({ title, summary }: { title: string; summary: NoteSummary }) {
  const [feedback, setFeedback] = useState<Feedback>({ kind: "none" });

  async function copy() {
    const copied = await writeClipboard(summaryToShare(summary));
    setFeedback({ kind: copied ? "copied" : "failed" });
  }

  async function share() {
    setFeedback({ kind: "none" });
    const subject = `Résumé : ${title}`;
    const text = summaryToShare(summary);
    if (typeof navigator.share === "function") {
      try {
        await navigator.share({ title: subject, text });
        return;
      } catch (error) {
        if ((error as { name?: unknown } | null)?.name === "AbortError") return;
      }
    }
    const copied = await writeClipboard(text);
    setFeedback({ kind: "mail", copied, ...buildMailto(subject, text) });
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-2 gap-2">
        <button type="button" onClick={() => void copy()} className="btn btn-secondary">
          Copier le résumé
        </button>
        <button type="button" onClick={() => void share()} className="btn btn-secondary">
          Partager le résumé
        </button>
      </div>
      <div aria-live="polite" className="text-meta flex flex-col items-center gap-1 text-center empty:hidden">
        {feedback.kind === "copied" && <p className="font-semibold">Résumé copié.</p>}
        {feedback.kind === "failed" && (
          <p className="notice tone-danger">
            La copie n&apos;a pas fonctionné. Touche « Corriger le résumé » pour le sélectionner à
            la main.
          </p>
        )}
        {feedback.kind === "mail" && (
          <>
            <p>
              {feedback.copied
                ? "Partage direct indisponible ici : le résumé est copié."
                : "Partage direct indisponible ici."}
            </p>
            <a href={feedback.href} className="link min-h-tap inline-flex items-center px-4 font-semibold">
              Envoyer le résumé par e-mail
            </a>
            {!feedback.bodyIncluded && feedback.copied && (
              <p>Le résumé est long : colle-le dans le message.</p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
