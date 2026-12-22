import {
  isMarkerStale,
  isOwnMarker,
  readActiveRecordingMarker,
} from "@/components/activeRecordingMarker";

/**
 * Note qu'un AUTRE onglet vivant est en train d'enregistrer. Un marqueur posé
 * par cet onglet ne compte pas : hors de l'écran d'enregistrement, plus rien
 * n'enregistre ici.
 */
export function getNoteRecordingElsewhere(): string | undefined {
  const marker = readActiveRecordingMarker();
  if (!marker || isOwnMarker(marker) || isMarkerStale(marker)) return undefined;
  return marker.noteId;
}
