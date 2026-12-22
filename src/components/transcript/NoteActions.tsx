"use client";

import { useState } from "react";

import type { Note } from "@/types/notes";

import {
  buildMailto,
  buildMarkdown,
  buildTxt,
  displayTitle,
  exportFileName,
} from "./transcript";

export interface NoteActionsProps {
  note: Note;
  /** Le texte tel qu'affiché, modifications non encore enregistrées comprises. */
  text: string;
  complete: boolean;
}

type Feedback =
  | { kind: "none" }
  | { kind: "success"; message: string }
  | { kind: "error"; message: string }
  | { kind: "mail"; href: string; copied: boolean; bodyIncluded: boolean };

const COPY_ERROR_MESSAGE =
  "La copie n'a pas fonctionné. Sélectionne le texte ci-dessous et copie-le à la main.";

const SECONDARY_BUTTON =
  "min-h-12 rounded-full border border-slate-500 px-3 text-sm font-medium text-slate-100 transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50";

async function writeClipboard(text: string): Promise<boolean> {
  if (typeof navigator.clipboard?.writeText !== "function") return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function download(fileName: string, content: string, mimeType: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: `${mimeType};charset=utf-8` }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Différé : certains navigateurs lisent l'URL après le clic.
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

/** Copier, Partager, exporter. */
export default function NoteActions({ note, text, complete }: NoteActionsProps) {
  const [feedback, setFeedback] = useState<Feedback>({ kind: "none" });
  const empty = text.trim().length === 0;

  async function handleCopy() {
    setFeedback({ kind: "none" });
    const copied = await writeClipboard(text);
    setFeedback(
      copied
        ? { kind: "success", message: complete ? "Texte copié." : "Texte partiel copié." }
        : { kind: "error", message: COPY_ERROR_MESSAGE },
    );
  }

  async function handleShare() {
    setFeedback({ kind: "none" });
    const title = displayTitle(note);
    if (typeof navigator.share === "function") {
      try {
        await navigator.share({ title, text });
        return;
      } catch (error) {
        // L'utilisateur a refermé la feuille de partage : rien à faire.
        // Pas de `instanceof Error` : un `DOMException` n'en est pas toujours un.
        if ((error as { name?: unknown } | null)?.name === "AbortError") return;
        // Tout autre échec : on passe au repli.
      }
    }
    const copied = await writeClipboard(text);
    const { href, bodyIncluded } = buildMailto(title, text);
    setFeedback({ kind: "mail", href, copied, bodyIncluded });
  }

  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        onClick={() => void handleCopy()}
        disabled={empty}
        className="min-h-14 w-full rounded-full bg-sky-400 px-4 text-lg font-semibold text-slate-950 transition hover:bg-sky-300 disabled:cursor-not-allowed disabled:opacity-50"
      >
        Copier le texte
      </button>
      <div className="grid grid-cols-3 gap-2">
        <button type="button" onClick={() => void handleShare()} disabled={empty} className={SECONDARY_BUTTON}>
          Partager
        </button>
        <button
          type="button"
          disabled={empty}
          aria-label="Exporter en .txt"
          onClick={() => download(exportFileName(note, "txt"), buildTxt(text, complete), "text/plain")}
          className={SECONDARY_BUTTON}
        >
          Export .txt
        </button>
        <button
          type="button"
          disabled={empty}
          aria-label="Exporter en .md"
          onClick={() =>
            download(exportFileName(note, "md"), buildMarkdown(note, text, complete), "text/markdown")
          }
          className={SECONDARY_BUTTON}
        >
          Export .md
        </button>
      </div>

      {/* Région limitée à la confirmation : rien d'autre n'y est annoncé. */}
      <p role="status" className="text-center text-sm font-medium text-emerald-300 empty:hidden">
        {feedback.kind === "success" ? feedback.message : ""}
        {feedback.kind === "mail" &&
          (feedback.copied
            ? "Partage direct indisponible ici : le texte est copié."
            : "Partage direct indisponible ici.")}
      </p>
      {feedback.kind === "error" && (
        <p role="alert" className="text-sm text-red-300">
          {feedback.message}
        </p>
      )}
      {feedback.kind === "mail" && (
        <div className="flex flex-col items-center gap-1 text-center text-sm text-slate-200">
          <a href={feedback.href} className="inline-flex min-h-12 items-center px-4 font-medium text-sky-300 underline">
            Envoyer par e-mail
          </a>
          {!feedback.bodyIncluded && (
            <p>
              {feedback.copied
                ? "Le texte est long : colle-le dans le message."
                : "Le texte est long et n'a pas pu être copié : utilise l'export .txt et joins le fichier."}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
