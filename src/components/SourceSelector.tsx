"use client";

import { useSyncExternalStore } from "react";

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

/**
 * Choix de la source avant de démarrer, en boutons radio natifs (clavier et
 * lecteur d'écran). Une seule rangée compacte : on l'oublie pour une note au
 * micro, et les trois choix restent visibles pour une réunion. Seule la
 * description du choix courant s'affiche ; les autres restent lisibles par le
 * lecteur d'écran.
 */
export default function SourceSelector({ sources, value, disabled, onChange }: SourceSelectorProps) {
  return (
    <fieldset disabled={disabled} className="flex min-w-0 flex-col gap-2 disabled:opacity-60">
      <legend className="text-meta text-ink mb-2 font-semibold">Que veux-tu enregistrer ?</legend>
      <div className="grid grid-cols-3 gap-2">
        {sources.map((source) => (
          <label
            key={source}
            className="rounded-field border-control bg-surface has-[:checked]:border-accent has-[:checked]:bg-accent-soft has-[:checked]:ring-accent has-[:focus-visible]:outline-accent-text flex min-h-20 cursor-pointer flex-col items-center justify-center gap-2 border px-1 py-2 text-center has-[:checked]:ring-2 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2"
          >
            <input
              type="radio"
              name="recording-source"
              value={source}
              checked={value === source}
              onChange={() => onChange(source)}
              aria-describedby={`source-${source}-description`}
              aria-labelledby={`source-${source}-label`}
              className="accent-accent size-5"
            />
            <span id={`source-${source}-label`} className="text-meta text-ink font-semibold">
              {SOURCE_LABELS[source]}
            </span>
          </label>
        ))}
      </div>
      {sources.map((source) => (
        <p
          key={source}
          id={`source-${source}-description`}
          className={source === value ? "text-meta text-ink-muted" : "sr-only"}
        >
          {DESCRIPTIONS[source]}
        </p>
      ))}
      {value !== "mic" && (
        <p className="notice tone-info block">
          Dans la fenêtre qui va s&apos;ouvrir, choisis un onglet ou tout l&apos;écran, puis{" "}
          <strong>coche « Partager aussi l&apos;audio »</strong>.
          {value === "both" && " Mets un casque pour éviter l'écho."}
        </p>
      )}
    </fieldset>
  );
}

/** Même critère que `detectSystemAudioSupport` pour reconnaître un écran tactile. */
const TOUCH_ONLY_QUERY = "(hover: none) and (pointer: coarse)";

const subscribeNever = () => () => {};
const readDevice = () => (window.matchMedia?.(TOUCH_ONLY_QUERY).matches ? "touch" : "desktop");
// Rien au rendu serveur : les capacités du navigateur n'y sont pas connues.
const readDeviceOnServer = () => null;

/**
 * Remplace le sélecteur quand seul le micro est possible : sans explication,
 * l'absence du choix passe pour une panne. À n'afficher que dans ce cas.
 */
export function SystemAudioUnavailable() {
  const device = useSyncExternalStore(subscribeNever, readDevice, readDeviceOnServer);
  if (!device) return null;
  return (
    <p className="text-meta text-ink-muted text-center">
      {device === "touch"
        ? "Sur téléphone et tablette, seul le micro peut être enregistré : parfait pour une note dictée. Pour le son d'une réunion ou d'une vidéo, utilise un ordinateur avec Chrome ou Edge."
        : "Ce navigateur n'enregistre que le micro. Pour le son d'une réunion ou d'une vidéo, ouvre VoxNote dans Chrome ou Edge sur un ordinateur."}
    </p>
  );
}
