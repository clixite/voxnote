"use client";

import Link from "next/link";

import {
  isMarkerStale,
  isOwnMarker,
  readActiveRecordingMarker,
} from "@/components/activeRecordingMarker";

const LEAVE_WARNING =
  "Un enregistrement est en cours. Si tu quittes cet écran, il s'arrête et le passage en cours peut être perdu. Quitter quand même ?";

/**
 * Lien vers la liste. Quitter l'écran d'enregistrement démonte le moteur, dont
 * la sauvegarde du segment en cours n'est que « best-effort » (voir
 * `RecorderEngine.dispose`) : on demande confirmation pendant une session.
 */
export default function NotesLink() {
  return (
    <Link
      href="/notes"
      onNavigate={(event) => {
        const marker = readActiveRecordingMarker();
        const recordingHere = marker && isOwnMarker(marker) && !isMarkerStale(marker);
        if (recordingHere && !window.confirm(LEAVE_WARNING)) event.preventDefault();
      }}
      className="btn btn-secondary mt-4"
    >
      Mes notes
    </Link>
  );
}
