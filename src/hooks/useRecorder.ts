"use client";

/**
 * Hook d'enregistrement vocal. Toute la logique de segmentation vit dans
 * `RecorderEngine` (src/lib/recorder/engine.ts), testable sans React : ce
 * hook se contente de gérer le cycle de vie React (`getUserMedia`, montage/
 * démontage, VU-mètre) et d'exposer un état simple à l'UI.
 *
 * Le hook ne dépend que de l'interface `NoteStore` (src/types/notes.ts),
 * jamais d'une implémentation concrète — elle est développée en parallèle.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import {
  detectSystemAudioSupport,
  openCapture,
  type CaptureInput,
  type CaptureSession,
  type RecordingSource,
} from "@/lib/recorder/capture";
import type { RecorderState } from "@/lib/recorder/machine";
import {
  RecorderEngine,
  type CreateMediaRecorderFn,
  type RecorderEngineSnapshot,
} from "@/lib/recorder/engine";
import {
  noSupportedMimeTypeError,
  messageFor,
  noteNotFoundError,
  RecorderError,
  toRecorderError,
  type RecorderErrorCode,
} from "@/lib/recorder/errors";
import { pickSupportedMimeType, type IsTypeSupportedFn } from "@/lib/recorder/mime-types";
import { SegmentActivity, SilenceDetector } from "@/lib/recorder/silence";
import { createLevelReader } from "@/lib/recorder/vu-meter";
import type { LangSetting, NoteStore } from "@/types/notes";

export type GetUserMediaFn = (constraints: MediaStreamConstraints) => Promise<MediaStream>;
export type CreateAudioContextFn = () => AudioContext;

export interface UseRecorderOptions {
  store: NoteStore;
  segmentMs?: number;
  maxDurationMs?: number;
  /** Injectables pour les tests ; par défaut les API navigateur réelles. */
  getUserMedia?: GetUserMediaFn;
  isTypeSupported?: IsTypeSupportedFn;
  createMediaRecorder?: CreateMediaRecorderFn;
  createAudioContext?: CreateAudioContextFn;
  now?: () => number;
}

export interface StartRecordingOptions {
  /**
   * Reprend une note existante (déjà connue du `NoteStore`, avec ses
   * segments déjà persistés — typiquement après un refresh en cours
   * d'enregistrement) plutôt que d'en créer une nouvelle. `lang` est alors
   * ignoré : la note conserve la langue choisie à sa création. La numérotation
   * des segments et la durée cumulée repartent de l'existant, jamais de zéro
   * (voir `RecorderEngine.start`).
   *
   * Trouver le `noteId` à reprendre est hors du périmètre de ce hook, qui ne
   * dépend que de l'interface `NoteStore` : l'appelant (l'écran d'enregistrement)
   * garde son propre marqueur de session active et lit le `NoteStore`
   * directement pour retrouver la note interrompue et ses segments.
   */
  noteId?: string;
  /** Ce qu'on enregistre. Défaut : le micro seul. */
  source?: RecordingSource;
}

export interface UseRecorderResult {
  state: RecorderState;
  noteId: string | undefined;
  /** Nombre de segments déjà fermés et persistés. */
  segmentCount: number;
  /** Segments où aucun son n'a été détecté. */
  silentSegmentCount: number;
  /** Durée cumulée hors pause, en millisecondes. */
  elapsedMs: number;
  /** Message d'erreur en français, prêt à afficher tel quel. */
  errorMessage: string | undefined;
  /**
   * Code discriminant de la dernière erreur, à côté du message français :
   * permet à l'UI d'afficher un conseil spécifique (ex. « aucun micro » vs
   * « permission refusée ») sans analyser le texte du message.
   */
  errorCode: RecorderErrorCode | undefined;
  /** `false` si aucun mimeType audio n'est supporté par ce navigateur. */
  mimeTypeSupported: boolean;
  /** Niveau sonore normalisé (0..1) pour un VU-mètre ; 0 si non disponible. */
  level: number;
  /** Entrées muettes depuis trop longtemps ; vide hors enregistrement. */
  silentInputs: readonly CaptureInput[];
  /** Sources que ce navigateur sait réellement capter. */
  availableSources: readonly RecordingSource[];
  /** `true` pendant la demande d'accès (fenêtre de partage, permission micro). */
  isStarting: boolean;
  /** Message quand une source a été coupée en cours d'enregistrement. */
  sourceNotice: string | undefined;
  /**
   * Démarre un enregistrement. `lang` sert à créer une nouvelle note ; passer
   * `{ noteId }` reprend une note existante à la place (voir `StartRecordingOptions`).
   */
  start: (lang: LangSetting, options?: StartRecordingOptions) => Promise<void>;
  pause: () => Promise<void>;
  resume: () => Promise<void>;
  stop: () => Promise<void>;
  /**
   * À appeler depuis un geste utilisateur si l'`AudioContext` reste suspendu
   * (piège iOS documenté dans la skill audio-web) : `start()` tente déjà un
   * `resume()`, ce bouton de secours couvre les cas où ce n'est pas suffisant.
   */
  resumeAudioContext: () => Promise<void>;
}

const MIC_ONLY: readonly RecordingSource[] = ["mic"];
const ALL_SOURCES: readonly RecordingSource[] = ["mic", "system", "both"];
const subscribeNever = () => () => {};

/** Un minuteur et non `requestAnimationFrame`, qui s'arrête quand l'onglet est masqué. */
const LEVEL_INTERVAL_MS = 100;
const NO_INPUT: readonly CaptureInput[] = [];

function lostInputNotice(lost: CaptureInput, remaining: CaptureInput[]): string {
  const what = lost === "system" ? "Le partage du son de l'ordinateur a été arrêté" : "Le micro a été coupé";
  if (remaining.length === 0) {
    return `${what} : l'enregistrement s'est terminé. Tout ce qui a été enregistré est sauvegardé.`;
  }
  const rest = remaining.includes("mic") ? "ton micro" : "le son de l'ordinateur";
  return `${what}. L'enregistrement continue avec ${rest} seulement.`;
}

const EMPTY_SNAPSHOT: RecorderEngineSnapshot = {
  state: "idle",
  segmentCount: 0,
  silentSegmentCount: 0,
  elapsedMs: 0,
};

function defaultGetUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia(constraints);
}

function defaultIsTypeSupported(type: string): boolean {
  return MediaRecorder.isTypeSupported(type);
}

export function useRecorder(options: UseRecorderOptions): UseRecorderResult {
  const { store } = options;

  const engineRef = useRef<RecorderEngine | null>(null);
  const captureRef = useRef<CaptureSession | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const detectorRef = useRef<SilenceDetector | null>(null);
  // Incrémenté à chaque `start()` et au démontage : un démarrage dont le numéro
  // n'est plus courant n'a plus personne pour l'arrêter et doit renoncer.
  const startGenerationRef = useRef(0);

  const [noteId, setNoteId] = useState<string | undefined>(undefined);
  const [snapshot, setSnapshot] = useState<RecorderEngineSnapshot>(EMPTY_SNAPSHOT);
  const [errorMessage, setErrorMessage] = useState<string | undefined>(undefined);
  const [errorCode, setErrorCode] = useState<RecorderErrorCode | undefined>(undefined);
  const [mimeTypeSupported, setMimeTypeSupported] = useState(true);
  const [level, setLevel] = useState(0);
  const [silentInputs, setSilentInputs] = useState<readonly CaptureInput[]>(NO_INPUT);
  const [isStarting, setIsStarting] = useState(false);
  const [sourceNotice, setSourceNotice] = useState<string | undefined>(undefined);
  // Lu côté client seulement : le rendu serveur ne propose que le micro.
  const systemAudioSupported = useSyncExternalStore(
    subscribeNever,
    detectSystemAudioSupport,
    () => false,
  );

  const getUserMedia = useMemo<GetUserMediaFn>(
    () => options.getUserMedia ?? defaultGetUserMedia,
    [options.getUserMedia],
  );
  const isTypeSupported = useMemo<IsTypeSupportedFn>(
    () => options.isTypeSupported ?? defaultIsTypeSupported,
    [options.isTypeSupported],
  );

  const now = useMemo<() => number>(() => options.now ?? (() => Date.now()), [options.now]);

  const stopVuMeter = useCallback(() => {
    if (timerRef.current !== null) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    detectorRef.current = null;
    const ctx = audioContextRef.current;
    audioContextRef.current = null;
    // Pas de setLevel(0) ici : cette fonction est appelée depuis un effet
    // (état terminal, voir plus bas), et déclencher un setState synchrone
    // depuis un effet est ce que `react-hooks/set-state-in-effect` signale à
    // raison. Le niveau affiché à 0 en fin de vie est dérivé plus bas à
    // partir de `snapshot.state` à la place — même résultat, sans render en
    // cascade.
    if (ctx) void ctx.close().catch(() => {});
  }, []);

  const createAudioContext = useMemo<CreateAudioContextFn | undefined>(
    () =>
      options.createAudioContext ??
      (typeof AudioContext !== "undefined" ? () => new AudioContext() : undefined),
    [options.createAudioContext],
  );

  const startVuMeter = useCallback(
    async (capture: CaptureSession, activity: SegmentActivity) => {
      if (!createAudioContext) return; // VU-mètre indisponible : dégradation silencieuse, hors périmètre bloquant

      try {
        const ctx = createAudioContext();
        audioContextRef.current = ctx;
        if (ctx.state === "suspended") {
          // Piège iOS (skill audio-web) : resume() doit suivre un geste
          // utilisateur. start() est lui-même déclenché par un tap, donc on
          // tente ici ; un échec (activation déjà "consommée" par l'attente de
          // getUserMedia sur certains Safari) n'est vérifiable que sur device
          // réel, pas reproductible en jsdom — voir resumeAudioContext().
          await ctx.resume().catch(() => {});
        }
        // Arrêté entre-temps : ne pas lancer une boucle que plus rien n'annulerait.
        if (audioContextRef.current !== ctx) return;
        const listen = (stream: MediaStream) => {
          const analyser = ctx.createAnalyser();
          ctx.createMediaStreamSource(stream).connect(analyser);
          return createLevelReader(analyser);
        };
        const readRecorded = listen(capture.stream);
        const names = Object.keys(capture.inputs) as CaptureInput[];
        // Une seule entrée : c'est le flux enregistré, inutile de l'écouter deux fois.
        const readers = names.map((name) => ({
          name,
          read: names.length > 1 ? listen(capture.inputs[name]!) : undefined,
        }));
        const detector = new SilenceDetector(names);
        detectorRef.current = detector;

        const tick = () => {
          // Un contexte suspendu lit des zéros : ce n'est pas une mesure.
          if (ctx.state !== "running") return;
          const recorded = readRecorded();
          const at = now();
          setLevel(recorded.current);
          activity.sample(recorded.peak, at);
          if (engineRef.current?.getSnapshot().state !== "recording") {
            detector.interrupt();
          } else {
            for (const { name, read } of readers) {
              detector.sample(name, (read ? read() : recorded).peak, at);
            }
          }
          const next = detector.silentInputs();
          setSilentInputs((previous) => (previous.join() === next.join() ? previous : next));
        };
        timerRef.current = setInterval(tick, LEVEL_INTERVAL_MS);
      } catch {
        // Le VU-mètre est un bonus visuel : son échec ne doit jamais bloquer l'enregistrement.
      }
    },
    [createAudioContext, now],
  );

  const resumeAudioContext = useCallback(async () => {
    const ctx = audioContextRef.current;
    if (ctx && ctx.state === "suspended") {
      await ctx.resume().catch(() => {});
    }
  }, []);

  const teardownStream = useCallback(() => {
    captureRef.current?.release();
    captureRef.current = null;
  }, []);

  // Relâchement quand le segment en cours peut ne pas être écrit (démontage,
  // nouveau démarrage) : les pistes ne sont coupées qu'APRÈS sa persistance.
  // `engineRef` est conservé, pour qu'un `stop()` appelé ensuite par l'écran
  // attende la même écriture.
  const releaseCapture = useCallback(() => {
    const engine = engineRef.current;
    const capture = captureRef.current;
    captureRef.current = null;
    const stopTracks = () => capture?.release();
    if (engine) void engine.dispose().then(stopTracks);
    else stopTracks();
  }, []);

  const startSession = useCallback(
    async (lang: LangSetting, startOptions: StartRecordingOptions = {}) => {
      const generation = ++startGenerationRef.current;
      const isAbandoned = () => generation !== startGenerationRef.current;
      const abandonedError = () => new RecorderError("unknown", messageFor("unknown"));

      // Défensif, avant tout le reste : si un stream ou un AudioContext
      // précédent traîne encore (ex. un appui sur "Réessayer" juste après une
      // erreur), on ne les écrase jamais sans les arrêter d'abord — sinon
      // leur micro reste ouvert indéfiniment, le premier devenant impossible
      // à arrêter (BLOQUANT B2 de la revue d'architecture).
      releaseCapture();
      stopVuMeter();

      setErrorMessage(undefined);
      setErrorCode(undefined);
      setMimeTypeSupported(true);
      setSourceNotice(undefined);
      setSilentInputs(NO_INPUT);

      // Vérifié avant toute demande de permission : inutile de faire prompter
      // le micro sur un navigateur qui ne pourra de toute façon rien enregistrer.
      const mimeType = pickSupportedMimeType(isTypeSupported);
      if (!mimeType) {
        setMimeTypeSupported(false);
        setSnapshot((s) => ({ ...s, state: "error" }));
        const err = noSupportedMimeTypeError();
        setErrorMessage(err.message);
        setErrorCode(err.code);
        throw err;
      }

      // Reprise d'une note existante : vérifiée avant la permission micro elle
      // aussi, pour la même raison (RecorderEngine.start() revalide de toute
      // façon, utile à qui instancie le moteur directement hors du hook).
      if (startOptions.noteId) {
        const existing = await store.getNote(startOptions.noteId);
        if (!existing) {
          setSnapshot((s) => ({ ...s, state: "error" }));
          const err = noteNotFoundError();
          setErrorMessage(err.message);
          setErrorCode(err.code);
          throw err;
        }
      }

      if (isAbandoned()) throw abandonedError();

      let capture: CaptureSession;
      try {
        capture = await openCapture(startOptions.source ?? "mic", {
          getUserMedia,
          createAudioContext,
        });
      } catch (rawError) {
        if (isAbandoned()) throw abandonedError();
        const err = toRecorderError(rawError);
        setSnapshot((s) => ({ ...s, state: "error" }));
        setErrorMessage(err.message);
        setErrorCode(err.code);
        throw err;
      }
      const { stream } = capture;
      const stopOwnTracks = () => capture.release();
      // Écran quitté pendant la demande d'accès.
      if (isAbandoned()) {
        stopOwnTracks();
        throw abandonedError();
      }
      captureRef.current = capture;

      // Ne supprime jamais une note reprise, ni une note qui a déjà de l'audio.
      const discardNewNote = async (id: string) => {
        if (startOptions.noteId) return;
        const segments = await store.listSegments(id).catch(() => undefined);
        if (segments?.length === 0) await store.deleteNote(id).catch(() => {});
      };

      let recordingNoteId: string;
      if (startOptions.noteId) {
        recordingNoteId = startOptions.noteId;
      } else {
        const note = await store.createNote({ lang });
        recordingNoteId = note.id;
      }
      if (isAbandoned()) {
        stopOwnTracks();
        await discardNewNote(recordingNoteId);
        throw abandonedError();
      }
      setNoteId(recordingNoteId);

      const activity = new SegmentActivity();
      const engine = new RecorderEngine({
        activity,
        store,
        noteId: recordingNoteId,
        stream,
        mimeType,
        segmentMs: options.segmentMs,
        maxDurationMs: options.maxDurationMs,
        isTypeSupported,
        createMediaRecorder: options.createMediaRecorder,
        now: options.now,
      });
      engineRef.current = engine;
      engine.subscribe((next) => {
        setSnapshot(next);
        if (next.error) {
          setErrorMessage(next.error.message);
          setErrorCode(next.error.code);
        }
      });

      try {
        await engine.start();
      } catch (rawError) {
        teardownStream();
        // Une note REPRISE préexistante ne doit jamais être supprimée sur un
        // échec de démarrage : ses segments d'avant le refresh doivent
        // survivre. On ne supprime que la note qu'on vient de créer ici même.
        if (!startOptions.noteId) {
          await store.deleteNote(recordingNoteId).catch(() => {});
        }
        const err = rawError instanceof RecorderError ? rawError : toRecorderError(rawError);
        setErrorMessage(err.message);
        setErrorCode(err.code);
        throw err;
      }

      if (isAbandoned()) {
        await engine.dispose();
        stopOwnTracks();
        await discardNewNote(recordingNoteId);
        throw abandonedError();
      }

      // La segmentation ne voit rien de tout ça : quand il reste une entrée, le
      // flux mélangé continue ; sinon on arrête comme sur un appui « Arrêter ».
      capture.onInputLost((lost, remaining) => {
        if (captureRef.current !== capture) return;
        setSourceNotice(lostInputNotice(lost, remaining));
        detectorRef.current?.remove(lost);
        if (remaining.length === 0) void engine.stop().catch(() => {});
      });
      void startVuMeter(capture, activity);
    },
    [
      getUserMedia,
      createAudioContext,
      isTypeSupported,
      store,
      options.segmentMs,
      options.maxDurationMs,
      options.createMediaRecorder,
      options.now,
      startVuMeter,
      stopVuMeter,
      teardownStream,
      releaseCapture,
    ],
  );

  // Couvre toutes les sorties de `startSession`, erreurs comprises : un bouton
  // ne doit jamais rester bloqué sur « démarrage en cours ».
  const start = useCallback(
    async (lang: LangSetting, startOptions?: StartRecordingOptions) => {
      setIsStarting(true);
      const session = startSession(lang, startOptions);
      // Incrémenté par `startSession` avant son premier `await`.
      const generation = startGenerationRef.current;
      try {
        await session;
      } finally {
        if (generation === startGenerationRef.current) setIsStarting(false);
      }
    },
    [startSession],
  );

  const pause = useCallback(async () => {
    await engineRef.current?.pause();
  }, []);

  const resume = useCallback(async () => {
    await engineRef.current?.resume();
  }, []);

  const stop = useCallback(async () => {
    // Le nettoyage (stream, VU-mètre) n'est plus un effet de bord de cet
    // appel : voir l'effet ci-dessous, qui réagit à l'état terminal quelle
    // qu'en soit l'origine (BLOQUANT B2). Un stop() manuel y mène comme les
    // autres, donc reste couvert.
    await engineRef.current?.stop();
  }, []);

  // BLOQUANT B2 (revue d'architecture) : trois chemins sur quatre menaient à
  // `stopped`/`error` sans jamais relâcher le stream ni le VU-mètre, parce que
  // teardownStream()/stopVuMeter() n'étaient appelés que dans stop() —
  // jamais quand le moteur bascule de sa propre initiative (plafond de 2h via
  // finishOnCap, échec de beginCycle, échec d'écriture B1/B3). En réagissant
  // à l'état terminal plutôt qu'au clic, les quatre chemins sont couverts par
  // le même code. teardownStream()/stopVuMeter() sont idempotents : les
  // rappeler après un stop() manuel (qui a déjà tout relâché en amenant l'état
  // ici) ne fait rien de plus.
  useEffect(() => {
    if (snapshot.state === "stopped" || snapshot.state === "error") {
      teardownStream();
      stopVuMeter();
    }
  }, [snapshot.state, teardownStream, stopVuMeter]);

  useEffect(() => {
    return () => {
      startGenerationRef.current += 1;
      releaseCapture();
      stopVuMeter();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- nettoyage au démontage uniquement
  }, []);

  // Dérivé plutôt qu'imposé par un setState dans l'effet de nettoyage
  // ci-dessus : le niveau affiché retombe à 0 dès que l'état est terminal,
  // que la boucle d'animation ait déjà eu le temps de tourner une dernière
  // fois ou non.
  const isTerminal = snapshot.state === "stopped" || snapshot.state === "error";

  return {
    state: snapshot.state,
    noteId,
    segmentCount: snapshot.segmentCount,
    silentSegmentCount: snapshot.silentSegmentCount,
    elapsedMs: snapshot.elapsedMs,
    errorMessage,
    errorCode,
    mimeTypeSupported,
    level: isTerminal ? 0 : level,
    silentInputs: snapshot.state === "recording" ? silentInputs : NO_INPUT,
    availableSources: systemAudioSupported ? ALL_SOURCES : MIC_ONLY,
    isStarting,
    sourceNotice,
    start,
    pause,
    resume,
    stop,
    resumeAudioContext,
  };
}
