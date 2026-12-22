import type { CaptureInput } from "@/lib/recorder/capture";

export interface SilenceAlertProps {
  silentInputs: readonly CaptureInput[];
  /** Micro et ordinateur mélangés : il faut dire lequel des deux manque. */
  mixed: boolean;
}

const MIC_HELP = "Vérifie qu'il n'est pas coupé et que le bon micro est sélectionné.";
const SYSTEM_HELP =
  "La case « Partager aussi l'audio » n'a sans doute pas été cochée, ou ce que tu partages n'émet aucun son. Lance le son, ou arrête et recommence le partage.";

function message(silentInputs: readonly CaptureInput[], mixed: boolean): [string, string] {
  const mic = silentInputs.includes("mic");
  if (mic && silentInputs.includes("system")) {
    return [
      "Aucun son, ni de ton micro ni de l'ordinateur.",
      `Micro : ${MIC_HELP} Ordinateur : ${SYSTEM_HELP}`,
    ];
  }
  if (mic) {
    return [mixed ? "Ton micro est muet." : "Aucun son ne vient de ton micro.", MIC_HELP];
  }
  return [
    mixed ? "Le son de l'ordinateur n'arrive pas." : "Aucun son ne vient de l'ordinateur.",
    SYSTEM_HELP,
  ];
}

/** Alerte pendant l'enregistrement ; disparaît dès que le son revient. */
export default function SilenceAlert({ silentInputs, mixed }: SilenceAlertProps) {
  if (silentInputs.length === 0) return null;
  const [title, help] = message(silentInputs, mixed);
  return (
    <div role="alert" className="notice tone-warn w-full max-w-sm gap-1">
      <p className="font-semibold">{title}</p>
      <p>{help}</p>
    </div>
  );
}
