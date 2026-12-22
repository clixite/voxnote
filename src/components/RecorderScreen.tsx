"use client";

import { useEffect, useRef, useState } from "react";

import type { CreateAudioContextFn, GetUserMediaFn } from "@/hooks/useRecorder";
import { useRecorder } from "@/hooks/useRecorder";
import type { DocumentVisibilityLike, WakeLockLike } from "@/hooks/useWakeLock";
import { useWakeLock } from "@/hooks/useWakeLock";
import type { RecordingSource } from "@/lib/recorder/capture";
import type { CreateMediaRecorderFn } from "@/lib/recorder/engine";
import type { IsTypeSupportedFn } from "@/lib/recorder/mime-types";
import { createIndexedDbNoteStore } from "@/lib/store/indexeddb";
import type { NoteStore } from "@/types/notes";

import {
  clearActiveRecordingMarker,
  HEARTBEAT_INTERVAL_MS,
  isMarkerStale,
  isOwnMarker,
  readActiveRecordingMarker,
  writeActiveRecordingMarker,
} from "./activeRecordingMarker";
import ErrorBanner from "./ErrorBanner";
import { finalizeNote } from "./finalizeNote";
import { formatDuration } from "./format";
import LevelMeter from "./LevelMeter";
import OtherTabNotice from "./OtherTabNotice";
import PauseResumeButton from "./PauseResumeButton";
import RecordButton from "./RecordButton";
import ResumeNotice, { type ResumeNoticeInfo } from "./ResumeNotice";
import SilenceAlert from "./SilenceAlert";
import SourceSelector, { SOURCE_LABELS, SystemAudioUnavailable } from "./SourceSelector";
import TimerDisplay from "./TimerDisplay";
import UploadQueueSection, { useSharedUploadQueue } from "./UploadQueueSection";
import WakeLockBanner from "./WakeLockBanner";

export interface RecorderScreenProps {
  /** Présentation de l'app et liens de bas de page : retirés pendant une session. */
  intro?: React.ReactNode;
  footer?: React.ReactNode;
  /** Injectable pour les tests ; par défaut la vraie base IndexedDB de production. */
  store?: NoteStore;
  /** Injectables pour les tests, transmis tels quels à `useRecorder`/`useWakeLock`. */
  getUserMedia?: GetUserMediaFn;
  isTypeSupported?: IsTypeSupportedFn;
  createMediaRecorder?: CreateMediaRecorderFn;
  createAudioContext?: CreateAudioContextFn;
  now?: () => number;
  /** Injectable pour les tests : `RECORDER_SEGMENT_MS` du contrat par défaut. */
  segmentMs?: number;
  /** Injectable pour les tests : `NOTE_MAX_DURATION_MS` du contrat par défaut. */
  maxDurationMs?: number;
  wakeLock?: WakeLockLike;
  documentRef?: DocumentVisibilityLike;
}

// Pas de sélecteur de langue dans ce ticket (hors périmètre de l'écran
// d'enregistrement) : "auto" est la valeur par défaut retenue par le contrat.
const DEFAULT_LANG = "auto" as const;

/** État lisible en toutes lettres, avec un signe distinct : jamais la couleur seule. */
function StatusLabel({ state }: { state: "idle" | "recording" | "paused" }) {
  return (
    <p className="text-body text-ink flex items-center gap-2 font-semibold">
      {state === "recording" && (
        <span aria-hidden="true" className="bg-rec size-3 rounded-full motion-safe:animate-pulse" />
      )}
      {state === "paused" && <span aria-hidden="true">❚❚</span>}
      {state === "recording" ? "En cours" : state === "paused" ? "En pause" : "Prêt"}
    </p>
  );
}

/**
 * Écran d'enregistrement — assemble useRecorder, useWakeLock, UploadQueueSection
 * (affichage seul : la file tourne dans le layout) et le NoteStore IndexedDB. Ne contient aucune logique
 * d'enregistrement propre : uniquement de la présentation, du câblage
 * d'état, et la détection d'une note laissée active par une session
 * précédente (voir activeRecordingMarker.ts).
 */
export default function RecorderScreen(props: RecorderScreenProps) {
  const [fallbackStore] = useState<NoteStore>(() => props.store ?? createIndexedDbNoteStore());
  const store = props.store ?? fallbackStore;

  const recorder = useRecorder({
    store,
    getUserMedia: props.getUserMedia,
    isTypeSupported: props.isTypeSupported,
    createMediaRecorder: props.createMediaRecorder,
    createAudioContext: props.createAudioContext,
    now: props.now,
    segmentMs: props.segmentMs,
    maxDurationMs: props.maxDurationMs,
  });
  const wakeLock = useWakeLock({ wakeLock: props.wakeLock, documentRef: props.documentRef });

  const [announcement, setAnnouncement] = useState("");
  const [source, setSource] = useState<RecordingSource>("mic");
  const [interruptedNote, setInterruptedNote] = useState<ResumeNoticeInfo | null>(null);
  const [recordingElsewhere, setRecordingElsewhere] = useState<{
    noteId: string;
    createdAt: number;
  } | null>(null);
  // Note dont on affiche la progression d'envoi quand cet écran n'est PAS en
  // train d'enregistrer lui-même (voir le signalement QA : après une
  // navigation incidente — reconnexion réseau qui relance un prefetch en
  // attente — `recorder.noteId` d'une note déjà arrêtée redevient
  // `undefined`, sans que rien d'autre ne le remplace).
  const [pendingNoteId, setPendingNoteId] = useState<string | undefined>(undefined);
  const sharedQueue = useSharedUploadQueue()?.queue;
  const previousStateRef = useRef(recorder.state);
  const previousSegmentCountRef = useRef(recorder.segmentCount);

  // Quitter l'écran en cours de session (navigation, bouton retour) arrête
  // l'enregistrement : on attend l'écriture du dernier segment, on clôt la note
  // et on réveille la file, qui survit à cet écran. Le marqueur reste, pour
  // proposer la reprise au retour.
  const mountedRef = useRef(true);
  const sessionRef = useRef({ recorder, store, queue: sharedQueue });
  useEffect(() => {
    sessionRef.current = { recorder, store, queue: sharedQueue };
  });
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      const { recorder: session, store: sessionStore, queue } = sessionRef.current;
      const { state, noteId, stop } = session;
      if (!noteId || (state !== "recording" && state !== "paused")) return;
      void stop()
        .catch(() => {})
        .then(() => finalizeNote(sessionStore, noteId))
        .then(() => queue?.notifyNewSegments())
        .catch(() => {});
    };
  }, []);

  // Détection d'une note laissée active par une session précédente (refresh,
  // crash, onglet fermé, ou un AUTRE onglet). Voir le commentaire en tête
  // d'activeRecordingMarker.ts : le NoteStore seul ne permet pas de distinguer
  // un arrêt propre d'un abandon, donc on s'appuie sur un marqueur
  // posé/rafraîchi/effacé côté client par cet écran lui-même.
  async function checkForInterruptedNote() {
    const marker = readActiveRecordingMarker();
    if (!marker) return;
    const [note, segments] = await Promise.all([
      store.getNote(marker.noteId),
      store.listSegments(marker.noteId),
    ]);
    if (!mountedRef.current) return;
    if (!note) {
      // Note disparue entre-temps (ex. purge) : plus rien à signaler.
      clearActiveRecordingMarker();
      return;
    }
    // Priorité absolue à cette garde, AVANT tout traitement destructeur
    // (voir S3 ci-dessous) : un marqueur frais d'un AUTRE onglet doit
    // court-circuiter toute action, y compris la suppression de coquille
    // vide. Sans cette priorité, un onglet qui vient de démarrer un
    // enregistrement — donc sans le moindre segment fermé pendant ses
    // cinq premières minutes, la durée d'un cycle — se ferait voir comme
    // une coquille vide et supprimer par n'importe quel autre onglet
    // monté entre-temps : perte totale de l'audio en cours, pire que la
    // collision de `seq` que ce marqueur visait justement à éviter (B4).
    // Un marqueur périmé (onglet mort) ou posé par CET onglet (refresh du
    // même onglet, cas nominal) retombe dans les cas normaux ci-dessous.
    if (!isOwnMarker(marker) && !isMarkerStale(marker)) {
      setRecordingElsewhere({ noteId: note.id, createdAt: note.createdAt });
      return;
    }
    if (segments.length === 0) {
      // Crash avant le moindre segment fermé (S3) : il n'y a rien à
      // reprendre, et un bandeau qui proposerait de récupérer le néant
      // serait pire que pas de bandeau. On supprime silencieusement
      // plutôt que de laisser une coquille vide traîner dans le store —
      // elle apparaîtrait sinon indéfiniment dans la future liste de notes.
      // Atteint seulement pour un marqueur périmé ou propre à cet onglet :
      // jamais pour un autre onglet encore vivant (garde ci-dessus).
      clearActiveRecordingMarker();
      await store.deleteNote(note.id).catch(() => {});
      return;
    }
    setInterruptedNote({
      noteId: note.id,
      createdAt: note.createdAt,
      segmentCount: segments.length,
      durationMs: note.durationMs,
    });
  }

  useEffect(() => {
    void Promise.resolve()
      .then(checkForInterruptedNote)
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps -- volontairement une seule fois au montage : reprise après rechargement, pas un état à revalider en continu
  }, []);

  // Retrouve, au montage, la note à suivre pour la progression d'envoi
  // quand cet écran ne vient pas de démarrer sa propre session
  // d'enregistrement (`recorder.noteId` reste `undefined` dans ce cas — voir
  // plus bas). Signalement QA : sans ceci, une note fraîchement arrêtée dont
  // les segments continuent d'être envoyés en arrière-plan perd tout
  // affichage de suivi après un rechargement — y compris un rechargement
  // provoqué par le navigateur lui-même (reprise de prefetch au retour
  // réseau), pas seulement un F5 volontaire. Rien n'est perdu côté données
  // (IndexedDB atteint bien l'état terminé), seul l'affichage disparaissait.
  useEffect(() => {
    let cancelled = false;
    store
      .listPendingSegments()
      .then((segments) => {
        if (cancelled) return;
        const [oldest] = segments;
        if (oldest) setPendingNoteId(oldest.noteId);
      })
      .catch(() => {
        // Pas de quoi bloquer l'écran : au pire, aucune progression ne
        // s'affiche tant qu'un nouveau segment ne réveille pas la file.
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- volontairement une seule fois au montage, comme la détection de reprise ci-dessus
  }, []);

  // Re-vérifie périodiquement qu'un « autre onglet » signalé l'est toujours :
  // sans ceci, une fois `recordingElsewhere` posé, ni le bandeau ni la file
  // d'upload (voir plus bas) ne se rétabliraient jamais sur cette page tant
  // qu'elle reste ouverte, même longtemps après que l'autre onglet a
  // terminé ou est mort. Même cadence que le heartbeat, pour rester cohérent
  // avec le seuil de péremption (voir activeRecordingMarker.ts).
  useEffect(() => {
    if (!recordingElsewhere) return;
    const id = setInterval(() => {
      const marker = readActiveRecordingMarker();
      const stillOwnedElsewhere =
        marker !== undefined &&
        marker.noteId === recordingElsewhere.noteId &&
        !isOwnMarker(marker) &&
        !isMarkerStale(marker);
      if (!stillOwnedElsewhere) {
        setRecordingElsewhere(null);
        // L'autre onglet est mort sans clore sa note : la proposer ici, sinon
        // le prochain enregistrement écraserait le marqueur et l'oublierait.
        if (recorder.state === "idle") void checkForInterruptedNote().catch(() => {});
      }
    }, HEARTBEAT_INTERVAL_MS);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- relancé quand le signalement change, pas à chaque rendu
  }, [recordingElsewhere]);

  // Le segment en cours (jusqu'à 5 minutes) n'est qu'en mémoire : on demande
  // confirmation avant de fermer ou recharger, seulement pendant une session.
  const isSessionActive = recorder.state === "recording" || recorder.state === "paused";
  useEffect(() => {
    if (!isSessionActive) return;
    const confirmLeave = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      // Exigé par les navigateurs qui ignorent encore `preventDefault`.
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", confirmLeave);
    return () => window.removeEventListener("beforeunload", confirmLeave);
  }, [isSessionActive]);

  // Heartbeat : rafraîchit `updatedAt` pendant toute la durée de la session
  // (recording ET paused — un autre onglet ne doit pas croire cette note
  // abandonnée pendant une pause), pour que la détection ci-dessus distingue
  // un autre onglet vivant d'un autre onglet mort. Voir activeRecordingMarker.ts
  // pour la justification des seuils.
  useEffect(() => {
    const sessionActive = recorder.state === "recording" || recorder.state === "paused";
    if (!sessionActive) return;
    const activeNoteId = recorder.noteId;
    if (!activeNoteId) return;
    const id = setInterval(() => {
      writeActiveRecordingMarker(activeNoteId);
    }, HEARTBEAT_INTERVAL_MS);
    return () => clearInterval(id);
  }, [recorder.state, recorder.noteId]);

  // Marqueur de session active + wake lock, câblés sur les transitions de la
  // machine à états exposée par useRecorder.
  useEffect(() => {
    const previous = previousStateRef.current;
    previousStateRef.current = recorder.state;
    if (previous === recorder.state) return;

    if (recorder.state === "recording") {
      if (recorder.noteId) writeActiveRecordingMarker(recorder.noteId);
      void wakeLock.request();
      setAnnouncement(previous === "paused" ? "Enregistrement repris." : "Enregistrement démarré.");
    } else if (recorder.state === "paused") {
      setAnnouncement(
        `Enregistrement en pause. Durée enregistrée : ${formatDuration(recorder.elapsedMs)}.`,
      );
    } else if (recorder.state === "stopped") {
      clearActiveRecordingMarker();
      void wakeLock.release();
      const plural = recorder.segmentCount > 1;
      setAnnouncement(
        `Enregistrement arrêté. Durée totale : ${formatDuration(recorder.elapsedMs)}, ${recorder.segmentCount} segment${plural ? "s" : ""} sauvegardé${plural ? "s" : ""}.`,
      );
      // Seul moment où l'écran sait que la session est terminée (arrêt
      // manuel ou plafond de durée).
      if (recorder.noteId) void finalizeNote(store, recorder.noteId).catch(() => {});
    } else if (recorder.state === "error") {
      void wakeLock.release();
      // Plus personne n'enregistre cette note, et « Réessayer » en créera une
      // autre. Le marqueur reste : un rechargement proposera de la reprendre.
      const marker = readActiveRecordingMarker();
      const heldElsewhere =
        marker !== undefined &&
        marker.noteId === recorder.noteId &&
        !isOwnMarker(marker) &&
        !isMarkerStale(marker);
      if (recorder.noteId && !heldElsewhere) {
        void finalizeNote(store, recorder.noteId, { discardIfEmpty: true }).catch(() => {});
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ne doit se déclencher qu'aux transitions de `state`, pas à chaque changement de noteId/elapsedMs/segmentCount qui l'accompagnent déjà
  }, [recorder.state]);

  // Nombre de segments sauvegardés : annoncé séparément du minuteur (qui, lui,
  // ne doit jamais passer par aria-live — voir TimerDisplay).
  useEffect(() => {
    const previous = previousSegmentCountRef.current;
    previousSegmentCountRef.current = recorder.segmentCount;
    if (recorder.segmentCount > previous) {
      const plural = recorder.segmentCount > 1;
      setAnnouncement(
        `${recorder.segmentCount} segment${plural ? "s" : ""} enregistré${plural ? "s" : ""} et sauvegardé${plural ? "s" : ""}.`,
      );
    }
  }, [recorder.segmentCount]);

  // Clôt la note interrompue que l'utilisateur abandonne. Le marqueur n'est
  // effacé qu'en cas de succès, et seulement s'il désigne encore cette note.
  function closeInterruptedNote(noteId: string) {
    void finalizeNote(store, noteId)
      .then(() => {
        if (readActiveRecordingMarker()?.noteId === noteId) clearActiveRecordingMarker();
      })
      .catch(() => {});
  }

  function handleStart() {
    const abandoned = interruptedNote;
    recorder
      .start(DEFAULT_LANG, { source })
      .then(() => {
        if (!abandoned) return;
        // Un nouvel enregistrement écrase le marqueur : sans cette clôture,
        // l'ancienne note ne serait plus jamais reprise ni terminée.
        setInterruptedNote(null);
        closeInterruptedNote(abandoned.noteId);
      })
      .catch(() => {
        // Déjà reflété dans errorMessage/state par le hook ; rien de plus ici.
      });
  }

  // Reprend réellement la note interrompue détectée au montage : le hook
  // relit ses segments existants et poursuit la numérotation, sans rien
  // recréer (voir ResumeNotice). `lang` est ignoré par le hook dès qu'un
  // `noteId` est fourni — "auto" n'est là que comme valeur neutre du
  // paramètre. Si la reprise échoue (micro refusé...), le bandeau revient :
  // la note n'est ni reprise ni terminée.
  function handleResumeInterruptedNote(info: ResumeNoticeInfo) {
    setInterruptedNote(null);
    recorder.start(DEFAULT_LANG, { noteId: info.noteId, source }).catch(async () => {
      // Erreur déjà reflétée dans errorMessage/errorCode par le hook.
      const note = await store.getNote(info.noteId).catch(() => undefined);
      if (note && mountedRef.current) setInterruptedNote(info);
    });
  }

  function handleStop() {
    recorder.stop().catch(() => {});
  }

  function handlePause() {
    recorder.pause().catch(() => {});
  }

  function handleResume() {
    recorder.resume().catch(() => {});
  }

  function handleFinishInterrupted(noteId: string) {
    setInterruptedNote(null);
    closeInterruptedNote(noteId);
  }

  const showWakeLockBanner =
    isSessionActive && (wakeLock.status === "unsupported" || wakeLock.status === "error");
  const showSegmentStatus = recorder.state !== "idle";
  const segmentsPlural = recorder.segmentCount > 1;

  // Note dont la progression d'envoi est affichée : la session active en
  // cours si elle existe, sinon la dernière note retrouvée avec des
  // segments en attente (voir l'effet ci-dessus).
  const trackedNoteId = recorder.noteId ?? pendingNoteId;
  const sessionState =
    recorder.state === "recording" || recorder.state === "paused" ? recorder.state : "idle";
  const hasSources = recorder.availableSources.length > 1;

  // Deux zones : le contexte, qui défile, et la barre au pouce (compteur et
  // boutons), toujours visible. L'ordre du contexte est celui de l'urgence.
  return (
    <>
      {/* Annonces d'état pour lecteur d'écran : jamais le tick du minuteur. */}
      <div aria-live="polite" className="sr-only">
        {announcement}
      </div>

      {!isSessionActive && props.intro}

      {/* 1. Ce qui empêche d'enregistrer ou de capter. */}
      <ErrorBanner message={recorder.errorMessage} code={recorder.errorCode} onRetry={handleStart} />
      <SilenceAlert silentInputs={recorder.silentInputs} mixed={source === "both"} />
      {recorder.sourceNotice && (
        <p role="alert" className="notice tone-warn">
          {recorder.sourceNotice}
        </p>
      )}

      {/* 2. Ce qui demande une décision avant d'appuyer. */}
      {recordingElsewhere && <OtherTabNotice createdAt={recordingElsewhere.createdAt} />}
      {interruptedNote && (
        <ResumeNotice
          note={interruptedNote}
          onResume={() => handleResumeInterruptedNote(interruptedNote)}
          onFinish={() => handleFinishInterrupted(interruptedNote.noteId)}
        />
      )}

      {/* 3. Précautions et suivi, en retrait. */}
      <WakeLockBanner show={showWakeLockBanner} />

      {hasSources && isSessionActive && (
        <p className="text-meta text-ink-muted text-center">Source : {SOURCE_LABELS[source]}</p>
      )}

      {showSegmentStatus && (
        <p data-testid="segment-status" className="text-meta text-ink-muted text-center">
          {recorder.segmentCount} segment{segmentsPlural ? "s" : ""} enregistré
          {segmentsPlural ? "s" : ""} et sauvegardé{segmentsPlural ? "s" : ""}.
        </p>
      )}

      {recorder.silentSegmentCount > 0 && (
        <p className="notice tone-neutral">
          Aucun son détecté sur {recorder.silentSegmentCount} passage
          {recorder.silentSegmentCount > 1 ? "s" : ""}. L&apos;audio est conservé.
        </p>
      )}

      {!recordingElsewhere && (
        <UploadQueueSection
          noteId={trackedNoteId}
          segmentCount={recorder.segmentCount}
          onAnnounce={setAnnouncement}
        />
      )}

      <div className="mt-auto flex flex-col gap-4">
        {hasSources && !isSessionActive && (
          <SourceSelector
            sources={recorder.availableSources}
            value={source}
            disabled={recorder.isStarting}
            onChange={setSource}
          />
        )}
        {!hasSources && !isSessionActive && <SystemAudioUnavailable />}
        {/* Retiré en session : se déconnecter arrêterait l'enregistrement. */}
        {!isSessionActive && props.footer}
      </div>

      <div className="dock gap-3">
        <div className="flex min-h-6 items-center justify-center gap-4">
          <StatusLabel state={sessionState} />
          {isSessionActive && <LevelMeter level={recorder.level} />}
        </div>

        <TimerDisplay elapsedMs={recorder.elapsedMs} state={recorder.state} />

        {/* Au-dessus du bouton principal, qui ne change ainsi jamais de place. */}
        {isSessionActive && (
          <PauseResumeButton state={recorder.state} onPause={handlePause} onResume={handleResume} />
        )}

        <RecordButton
          state={recorder.state}
          disabled={!recorder.mimeTypeSupported || recorder.isStarting}
          onStart={handleStart}
          onStop={handleStop}
        />
      </div>
    </>
  );
}
