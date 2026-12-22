"use client";

import type { RecordingSource } from "@/lib/recorder/capture";

export const SOURCE_LABELS: Record<RecordingSource, string> = {
  mic: "Micro seul",
  system: "Son de l'ordinateur",
  both: "Micro + ordinateur",
};

const DESCRIPTIONS: Record<RecordingSource, string> = {
  mic: "Ta voix et ce qui t'entoure.",
  system: "Une vidéo, un appel, sans ta voix.",
  both: "Une réunion où tu parles aussi.",
};

export interface SourceSelectorProps {
  sources: readonly RecordingSource[];
  value: RecordingSource;
  disabled?: boolean;
  onChange: (source: RecordingSource) => void;
}

/** Choix de la source avant de démarrer, en boutons radio natifs (clavier et lecteur d'écran). */
export default function SourceSelector({ sources, value, disabled, onChange }: SourceSelectorProps) {
  return (
    <fieldset disabled={disabled} className="flex w-full max-w-sm flex-col gap-2">
      <legend className="mb-2 text-sm font-semibold text-slate-200">Que veux-tu enregistrer ?</legend>
      {sources.map((source) => (
        <label
          key={source}
          className="flex min-h-14 cursor-pointer items-center gap-3 rounded-xl border border-slate-700 px-4 py-2 has-[:checked]:border-sky-400 has-[:checked]:bg-sky-500/10"
        >
          <input
            type="radio"
            name="recording-source"
            value={source}
            checked={value === source}
            onChange={() => onChange(source)}
            aria-describedby={`source-${source}-description`}
            aria-labelledby={`source-${source}-label`}
            className="size-5 accent-sky-400"
          />
          <span className="flex flex-col">
            <span id={`source-${source}-label`} className="text-base font-medium text-slate-50">
              {SOURCE_LABELS[source]}
            </span>
            <span id={`source-${source}-description`} className="text-sm text-slate-300">
              {DESCRIPTIONS[source]}
            </span>
          </span>
        </label>
      ))}
      {value !== "mic" && (
        <p className="text-sm text-amber-200">
          Dans la fenêtre qui va s&apos;ouvrir, choisis un onglet ou tout l&apos;écran, puis{" "}
          <strong>coche « Partager aussi l&apos;audio »</strong>.
          {value === "both" && " Mets un casque pour éviter l'écho."}
        </p>
      )}
    </fieldset>
  );
}
