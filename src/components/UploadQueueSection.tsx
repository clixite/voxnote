"use client";

/**
 * Tout ce qui dépend de `useUploadQueue`.
 *
 * `UploadQueueProvider`, monté par le layout racine, fait tourner la file sur
 * toutes les pages protégées. Il n'en existe qu'UNE par onglet : deux files
 * partageraient le même `tabId`, donc les mêmes réservations de segment, et
 * transcriraient (et factureraient) deux fois le même audio.
 *
 * La file vit dans `QueueRunner` — les règles de React interdisent un hook
 * conditionnel, pas un composant conditionnel. Il n'est monté ni au rendu
 * serveur, ni avant un premier passage sur une page protégée sans autre onglet
 * enregistreur. Il reste ensuite monté : sur une page publique ou tant qu'un
 * autre onglet vivant enregistre (B2), la file est mise en pause. La démonter
 * ferait retraiter (et refacturer) un segment encore en vol.
 *
 * `UploadQueueSection` ne fait qu'afficher la progression sur l'écran
 * d'enregistrement.
 */
import { usePathname } from "next/navigation";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { cancelNoteUploads, useUploadQueue, type UseUploadQueueResult, type WindowOnlineLike } from "@/hooks/useUploadQueue";
import { createIndexedDbNoteStore } from "@/lib/store/indexeddb";
import type { TranscribeSegmentFn, UploadSegmentFn } from "@/lib/upload/queue";
import type { NoteStore } from "@/types/notes";

import {
  HEARTBEAT_INTERVAL_MS,
  isMarkerStale,
  isOwnMarker,
  readActiveRecordingMarker,
} from "./activeRecordingMarker";
import { finalizeNote } from "./finalizeNote";
import OfflineQueueBanner from "./OfflineQueueBanner";
import { listServerDeleted } from "./pendingCleanup";
import UploadProgress from "./UploadProgress";

/** Mêmes pages publiques que le middleware : aucune file ni lecture de notes. */
const PUBLIC_PATHS = new Set(["/login", "/confidentialite"]);

/** Injectables pour les tests ; les défauts de production sont ceux de `useUploadQueue`. */
export interface UploadQueueOptionsProps {
  store?: NoteStore;
  uploadSegment?: UploadSegmentFn;
  transcribeSegment?: TranscribeSegmentFn;
  concurrency?: number;
  isOnline?: () => boolean;
  windowRef?: WindowOnlineLike;
}

interface UploadQueueContextValue {
  /** `undefined` tant que la file ne tourne pas. */
  queue: UseUploadQueueResult | undefined;
  setTrackedNoteId: (noteId: string | undefined) => void;
}

const UploadQueueContext = createContext<UploadQueueContextValue | undefined>(undefined);

export function useSharedUploadQueue(): UploadQueueContextValue | undefined {
  return useContext(UploadQueueContext);
}

// `storage` signale les écritures des AUTRES onglets ; l'intervalle détecte un
// marqueur devenu périmé, ce qu'aucun événement n'annonce.
function subscribeToMarker(onChange: () => void): () => void {
  window.addEventListener("storage", onChange);
  const interval = setInterval(onChange, HEARTBEAT_INTERVAL_MS);
  return () => {
    window.removeEventListener("storage", onChange);
    clearInterval(interval);
  };
}

function noOtherTabRecording(): boolean {
  const marker = readActiveRecordingMarker();
  return !marker || isOwnMarker(marker) || isMarkerStale(marker);
}

const notOnServer = () => false;

/**
 * Rattrape les notes restées ouvertes sans que rien ne puisse plus les clore.
 * La note du marqueur est laissée à l'écran d'enregistrement, qui propose de la
 * reprendre ; une note sans segment n'est pas touchée (elle vient peut-être
 * d'être créée).
 */
async function finalizeOrphanedNotes(store: NoteStore): Promise<void> {
  for (const note of await store.listNotes()) {
    if (note.status !== "recording" && note.status !== "processing") continue;
    if (readActiveRecordingMarker()?.noteId === note.id) continue;
    if ((await store.listSegments(note.id)).length === 0) continue;
    await finalizeNote(store, note.id);
  }
}

interface QueueRunnerProps extends UploadQueueOptionsProps {
  noteId: string | undefined;
  paused: boolean;
  onChange: (queue: UseUploadQueueResult | undefined) => void;
}

function QueueRunner({
  noteId,
  paused,
  onChange,
  store: injectedStore,
  ...options
}: QueueRunnerProps) {
  const [store] = useState<NoteStore>(() => injectedStore ?? createIndexedDbNoteStore());
  // Avant le démarrage de la file : une note déjà supprimée sur le serveur mais
  // encore présente ici (effacement local raté) ne doit jamais être renvoyée.
  useState(() => listServerDeleted().forEach((id) => void cancelNoteUploads(id)));
  const queue = useUploadQueue({ ...options, store, noteId, paused });

  useEffect(() => {
    onChange(queue);
  }, [queue, onChange]);
  useEffect(() => () => onChange(undefined), [onChange]);

  // Jamais pendant une pause : un autre onglet est peut-être en train
  // d'enregistrer l'une de ces notes. Rejoué à chaque reprise.
  useEffect(() => {
    if (paused) return;
    void finalizeOrphanedNotes(store).catch(() => {
      // Stockage indisponible : nouvel essai à la prochaine reprise.
    });
  }, [store, paused]);

  return null;
}

export function UploadQueueProvider({
  children,
  ...options
}: UploadQueueOptionsProps & { children: React.ReactNode }) {
  const pathname = usePathname();
  const unlocked = useSyncExternalStore(subscribeToMarker, noOtherTabRecording, notOnServer);
  const [queue, setQueue] = useState<UseUploadQueueResult | undefined>(undefined);
  const [trackedNoteId, setTrackedNoteId] = useState<string | undefined>(undefined);
  const running = unlocked && !PUBLIC_PATHS.has(pathname);
  // Verrou à sens unique, ajusté pendant le rendu : une fois la file créée, on
  // la met en pause mais on ne la démonte plus.
  const [started, setStarted] = useState(false);
  if (running && !started) setStarted(true);

  const value = useMemo(
    () => ({ queue: running ? queue : undefined, setTrackedNoteId }),
    [running, queue],
  );

  return (
    <UploadQueueContext value={value}>
      {started && (
        <QueueRunner
          {...options}
          noteId={trackedNoteId}
          paused={!running}
          onChange={setQueue}
        />
      )}
      {children}
    </UploadQueueContext>
  );
}

export interface UploadQueueSectionProps {
  /** Note dont la progression est affichée ; `undefined` = rien à suivre pour l'instant. */
  noteId: string | undefined;
  /** Nombre de segments déjà fermés, pour réveiller la file à chaque incrément. */
  segmentCount: number;
  onAnnounce: (text: string) => void;
}

export default function UploadQueueSection({
  noteId,
  segmentCount,
  onAnnounce,
}: UploadQueueSectionProps) {
  const shared = useSharedUploadQueue();
  const uploadQueue = shared?.queue;
  const setTrackedNoteId = shared?.setTrackedNoteId;

  useEffect(() => {
    setTrackedNoteId?.(noteId);
    return () => setTrackedNoteId?.(undefined);
  }, [noteId, setTrackedNoteId]);

  // Réveille la file dès qu'un nouveau segment vient d'être écrit dans le
  // NoteStore, sans attendre son prochain passage périodique.
  const previousSegmentCountRef = useRef(segmentCount);
  useEffect(() => {
    const previous = previousSegmentCountRef.current;
    previousSegmentCountRef.current = segmentCount;
    if (segmentCount > previous) uploadQueue?.notifyNewSegments();
  }, [segmentCount, uploadQueue]);

  // Annoncé seulement aux changements significatifs, jamais à chaque segment
  // envoyé/transcrit (même principe que le minuteur, voir TimerDisplay).
  // L'annonce EST la synchronisation avec un système externe ici (une
  // région aria-live consommée par un lecteur d'écran, hors de portée du
  // rendu React) — mais `onAnnounce` est un simple prop, pas un `setState`
  // local que la règle `set-state-in-effect` pourrait tracer, donc rien à
  // désactiver ici (contrairement à RecorderScreen, qui appelle `setAnnouncement`
  // directement).
  const globalStatus = uploadQueue?.globalStatus;
  const previousStatusRef = useRef(globalStatus);
  useEffect(() => {
    const previous = previousStatusRef.current;
    previousStatusRef.current = globalStatus;
    // Une file absente (pas encore montée, ou suspendue) n'est pas une fin.
    if (!globalStatus || previous === globalStatus) return;

    if (globalStatus === "offline") {
      onAnnounce(
        "Connexion perdue. Rien n'est perdu : l'envoi reprendra automatiquement au retour du réseau.",
      );
    } else if (previous === "offline") {
      onAnnounce("Connexion retrouvée : l'envoi reprend.");
    } else if (globalStatus === "idle" && previous === "syncing") {
      onAnnounce("Transcription terminée.");
    } else if (globalStatus === "error") {
      onAnnounce("Certains passages n'ont pas pu être envoyés. Vérifie les erreurs affichées ci-dessous.");
    }
  }, [globalStatus, onAnnounce]);

  if (!uploadQueue) return null;

  return (
    <>
      <OfflineQueueBanner
        show={uploadQueue.globalStatus === "offline" && uploadQueue.pendingCount > 0}
      />
      <UploadProgress
        progress={uploadQueue.noteProgress}
        globalStatus={uploadQueue.globalStatus}
        onRetry={uploadQueue.retrySegment}
      />
    </>
  );
}
