/**
 * Moteur de segmentation de l'enregistrement, sans dépendance à React.
 *
 * Décision structurante (docs/ARCHITECTURE.md, section « Segmentation ») :
 * on NE PASSE PAS de `timeslice` à `MediaRecorder.start()` pour produire les
 * segments. Seul le premier morceau émis par un `MediaRecorder` porte l'en-tête
 * du conteneur ; les morceaux suivants ne sont pas décodables isolément, ce qui
 * ferait rejeter tous les segments sauf le premier par les providers de
 * transcription. On découpe donc en ARRÊTANT ET REDÉMARRANT le
 * `MediaRecorder` toutes les `segmentMs`, sur le même `MediaStream` (la piste
 * micro reste ouverte : aucun nouveau prompt de permission). Chaque cycle
 * produit un fichier complet et autonome.
 *
 * Pas de `timeslice` du tout, même à l'intérieur d'un cycle : un `stop()`
 * émet toujours un dernier `dataavailable` avec tout ce qui a été capté
 * depuis le début du cycle, donc un seul morceau par segment suffit. Un
 * timeslice interne avait été ajouté en pensant limiter la perte si l'onglet
 * meurt en cours de segment — c'est faux (les morceaux restent en mémoire
 * jusqu'à la fin du cycle, comme sans timeslice) et le coût n'est pas nul :
 * passer un timeslice à `start()` peut changer la structure du conteneur
 * produit par Safari, exactement le risque que cette section cherche à
 * écarter (voir docs/ARCHITECTURE.md).
 *
 * Zéro perte : chaque segment fermé est écrit dans le `NoteStore` AVANT toute
 * autre chose (avant même de démarrer le cycle suivant), avec quelques essais
 * en cas d'échec d'écriture (`persistSegment`). Le blob n'est jamais jeté tant
 * que l'écriture n'a pas réussi : `currentRecorder` et `cycleChunks` ne sont
 * libérés qu'après ce succès. Si l'écriture reste impossible (stockage
 * saturé), l'enregistrement s'arrête proprement en état `error`, jamais en
 * silence — voir `closeCurrentSegment` et `handleFatalError`.
 *
 * Toutes les erreurs du `NoteStore` ne se valent pas : `persistSegment` ne
 * retente que celles qui ont une chance de réussir au coup suivant (quota,
 * base momentanément bloquée). Une contrainte violée (`DuplicateSegmentSeqError`
 * — deux onglets sur la même note) ou une note disparue (`NoteNotFoundError`)
 * échouent immédiatement, avec un message qui reflète la vraie cause — voir
 * `nonRetryableStoreError` dans errors.ts.
 */
import {
  NOTE_MAX_DURATION_MS,
  RECORDER_SEGMENT_MS,
  type NoteStore,
} from "@/types/notes";

import {
  maxDurationReachedError,
  messageFor,
  noSupportedMimeTypeError,
  nonRetryableStoreError,
  noteNotFoundError,
  RecorderError,
  storageFullError,
} from "./errors";
import { transition, type RecorderState } from "./machine";
import { pickSupportedMimeType, type IsTypeSupportedFn } from "./mime-types";
import type { SegmentActivity } from "./silence";

/** Tentatives d'écriture d'un segment avant d'abandonner (1 essai + 2 reprises). */
const PERSIST_MAX_ATTEMPTS = 3;

export type CreateMediaRecorderFn = (
  stream: MediaStream,
  options: MediaRecorderOptions,
) => MediaRecorder;

export interface RecorderEngineOptions {
  store: NoteStore;
  noteId: string;
  stream: MediaStream;
  /** Durée visée d'un segment. Défaut : `RECORDER_SEGMENT_MS` du contrat. */
  segmentMs?: number;
  /** Plafond de durée totale. Défaut : `NOTE_MAX_DURATION_MS` du contrat. */
  maxDurationMs?: number;
  /** mimeType déjà résolu (évite une double détection si l'appelant l'a déjà fait). */
  mimeType?: string;
  isTypeSupported?: IsTypeSupportedFn;
  createMediaRecorder?: CreateMediaRecorderFn;
  /** Ce qu'on a entendu pendant chaque segment. Absent : aucun n'est marqué muet. */
  activity?: SegmentActivity;
  /** Horloge injectable pour les tests. Défaut : `Date.now`. */
  now?: () => number;
}

export interface RecorderEngineSnapshot {
  state: RecorderState;
  /** Nombre de segments fermés et persistés (le segment en cours n'est pas compté). */
  segmentCount: number;
  /** Parmi eux, ceux où aucun son n'a été détecté. */
  silentSegmentCount: number;
  /** Durée cumulée hors pause, en millisecondes, segment en cours inclus. */
  elapsedMs: number;
  error?: RecorderError;
}

export type RecorderEngineListener = (snapshot: RecorderEngineSnapshot) => void;

function defaultCreateMediaRecorder(
  stream: MediaStream,
  options: MediaRecorderOptions,
): MediaRecorder {
  return new MediaRecorder(stream, options);
}

export class RecorderEngine {
  private readonly store: NoteStore;
  private readonly noteId: string;
  private readonly stream: MediaStream;
  private readonly segmentMs: number;
  private readonly maxDurationMs: number;
  private readonly isTypeSupported: IsTypeSupportedFn;
  private readonly createMediaRecorder: CreateMediaRecorderFn;
  private readonly now: () => number;

  private state: RecorderState = "idle";
  private mimeType: string | undefined;
  private readonly activity: SegmentActivity | undefined;
  private nextSeq = 0;
  private silentCount = 0;
  private accumulatedMs = 0;
  private lastError: RecorderError | undefined;

  private currentRecorder: MediaRecorder | undefined;
  private cycleChunks: Blob[] = [];
  private cycleStartedAt = 0;
  private cappedThisCycle = false;
  private cycleTimer: ReturnType<typeof setTimeout> | undefined;
  /** Résolue quand le `MediaRecorder` du cycle a émis `stop`, donc toutes ses données. */
  private cycleFlushed: Promise<void> = Promise.resolve();
  private settleCycleFlush: () => void = () => {};
  /** Après `dispose()`, plus aucun cycle ne doit démarrer : personne ne l'arrêterait. */
  private disposed = false;

  private readonly listeners = new Set<RecorderEngineListener>();
  /** File sérialisée : évite toute réentrance entre un appel manuel (pause/stop) et le minuteur. */
  private opQueue: Promise<unknown> = Promise.resolve();

  constructor(options: RecorderEngineOptions) {
    this.store = options.store;
    this.noteId = options.noteId;
    this.stream = options.stream;
    this.segmentMs = options.segmentMs ?? RECORDER_SEGMENT_MS;
    this.maxDurationMs = options.maxDurationMs ?? NOTE_MAX_DURATION_MS;
    this.mimeType = options.mimeType;
    this.isTypeSupported =
      options.isTypeSupported ?? ((type: string) => MediaRecorder.isTypeSupported(type));
    this.createMediaRecorder = options.createMediaRecorder ?? defaultCreateMediaRecorder;
    this.now = options.now ?? (() => Date.now());
    this.activity = options.activity;
  }

  getSnapshot(): RecorderEngineSnapshot {
    return this.buildSnapshot();
  }

  subscribe(listener: RecorderEngineListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Démarre l'enregistrement. Rejette avec une `RecorderError` française en
   * cas d'échec.
   *
   * Reprise d'une note existante : `noteId` (fixé à la construction) peut
   * désigner une note qui a déjà des segments persistés (ex. après un
   * refresh en cours d'enregistrement). Dans ce cas, la numérotation du
   * prochain segment et la durée cumulée sont TOUJOURS relues depuis le
   * `NoteStore` juste avant de démarrer — jamais déduites d'un compteur en
   * mémoire, qui vaudrait 0 pour un moteur fraîchement recréé après un
   * refresh. Pour une note tout juste créée, `listSegments` renvoie
   * simplement `[]` : le comportement de départ (seq 0, durée 0) est
   * inchangé.
   */
  start(): Promise<void> {
    return this.enqueue(async () => {
      // Validée avant tout effet de bord : un start() illégitime (déjà en
      // cours, déjà arrêté...) ne doit déclencher ni détection mimeType ni
      // lecture du store.
      const startedState = transition(this.state, "START");

      if (!this.mimeType) {
        const detected = pickSupportedMimeType(this.isTypeSupported);
        if (!detected) {
          this.state = transition(this.state, "ERROR");
          this.lastError = noSupportedMimeTypeError();
          this.emit();
          throw this.lastError;
        }
        this.mimeType = detected;
      }

      const note = await this.store.getNote(this.noteId);
      if (!note) {
        this.state = transition(this.state, "ERROR");
        this.lastError = noteNotFoundError();
        this.emit();
        throw this.lastError;
      }

      const existingSegments = await this.store.listSegments(this.noteId);
      this.nextSeq = existingSegments.reduce((max, s) => Math.max(max, s.seq + 1), 0);
      this.accumulatedMs = existingSegments.reduce((sum, s) => sum + s.durationMs, 0);
      this.silentCount = existingSegments.filter((s) => s.silent).length;

      this.state = startedState;
      this.lastError = undefined;
      this.emit();
      await this.beginCycle();
    });
  }

  /**
   * Met en pause : ferme (et persiste) le segment en cours, ne perd rien.
   * L'état ne passe à `paused` qu'après le succès de cette persistance — en
   * cas d'échec définitif, `closeCurrentSegment` a déjà basculé en `error`
   * et notifié les abonnés (BLOQUANT B3 de la revue d'architecture).
   */
  pause(): Promise<void> {
    return this.enqueue(async () => {
      const nextState = transition(this.state, "PAUSE");
      this.clearCycleTimer();
      try {
        await this.closeCurrentSegment();
        this.state = nextState;
      } catch (rawError) {
        this.handleFatalError(rawError);
        throw this.lastError;
      } finally {
        this.emit();
      }
    });
  }

  /** Reprend : démarre un nouveau cycle de segment complet. */
  resume(): Promise<void> {
    return this.enqueue(async () => {
      this.state = transition(this.state, "RESUME");
      this.emit();
      await this.beginCycle();
    });
  }

  /**
   * Arrête définitivement : ferme (et persiste) le segment en cours si actif.
   * Même garde qu'à la pause : l'état ne passe à `stopped` qu'après le succès
   * de cette persistance (BLOQUANT B3).
   */
  stop(): Promise<void> {
    return this.enqueue(async () => {
      const wasRecording = this.state === "recording";
      const nextState = transition(this.state, "STOP");
      this.clearCycleTimer();
      try {
        if (wasRecording) {
          await this.closeCurrentSegment();
        }
        this.state = nextState;
      } catch (rawError) {
        this.handleFatalError(rawError);
        throw this.lastError;
      } finally {
        this.emit();
      }
    });
  }

  /**
   * Abandon par l'appelant (démontage) : plus aucun nouveau cycle, et le
   * segment en cours est fermé, assemblé et persisté. La promesse se résout
   * une fois l'écriture terminée : l'appelant ne doit relâcher les pistes du
   * `MediaStream` qu'APRÈS, sinon le `MediaRecorder` n'a plus le temps
   * d'émettre ses dernières données. Ne rejette jamais (plus personne
   * n'observe ce moteur). Ne change pas `state` : un `stop()` mis en file
   * ensuite reste valide et se résout après cette écriture.
   */
  dispose(): Promise<void> {
    this.disposed = true;
    this.clearCycleTimer();
    this.listeners.clear();
    return this.enqueue(() => this.closeCurrentSegment()).catch(() => {});
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.opQueue.then(fn);
    // On avale l'erreur dans la chaîne interne pour ne jamais bloquer les
    // opérations suivantes ; l'appelant de `enqueue` reçoit `result`, qui lui
    // continue de rejeter normalement.
    this.opQueue = result.catch(() => undefined);
    return result;
  }

  private clearCycleTimer(): void {
    if (this.cycleTimer !== undefined) {
      clearTimeout(this.cycleTimer);
      this.cycleTimer = undefined;
    }
  }

  /**
   * Bascule en `error` de façon irréprochable : appelable depuis n'importe
   * quel état actif (`recording` l'autorise toujours). Centralise la
   * traduction d'une erreur brute en `RecorderError` française — jamais un
   * message technique brut affiché à l'utilisateur.
   */
  private handleFatalError(rawError: unknown): void {
    this.clearCycleTimer();
    this.lastError =
      rawError instanceof RecorderError
        ? rawError
        : new RecorderError("unknown", messageFor("unknown"));
    this.state = transition(this.state, "ERROR");
  }

  private async beginCycle(): Promise<void> {
    if (this.disposed) return;

    const remaining = this.maxDurationMs - this.accumulatedMs;
    if (remaining <= 0) {
      await this.finishOnCap();
      return;
    }

    try {
      const cycleBudget = Math.min(this.segmentMs, remaining);
      this.cappedThisCycle = cycleBudget >= remaining;
      this.cycleChunks = [];
      this.cycleStartedAt = this.now();
      this.activity?.begin(this.cycleStartedAt);

      const recorder = this.createMediaRecorder(this.stream, { mimeType: this.mimeType! });
      recorder.ondataavailable = (event: BlobEvent) => {
        if (event.data && event.data.size > 0) this.cycleChunks.push(event.data);
      };
      // Écouté dès le départ : un recorder peut s'arrêter de lui-même (piste
      // coupée par l'OS), ses données arrivant après le passage à `inactive`.
      const flushed = new Promise<void>((resolve) => {
        this.settleCycleFlush = resolve;
        recorder.onstop = () => resolve();
      });
      // Pas de timeslice (voir le commentaire d'en-tête du fichier) : un seul
      // morceau, émis par `stop()`, couvre tout le cycle.
      recorder.start();
      // Seulement après un `start()` réussi : un recorder jamais démarré
      // n'émettra jamais `stop`, et sa fermeture attendrait sans fin.
      this.currentRecorder = recorder;
      this.cycleFlushed = flushed;

      this.cycleTimer = setTimeout(() => {
        this.enqueue(() => this.onCycleTimerFired()).catch(() => {
          // Déjà reflété dans l'état/snapshot par onCycleTimerFired lui-même
          // (son propre try/finally emet avant de laisser filer l'erreur) :
          // rien de plus à faire ici.
        });
      }, cycleBudget);
    } catch (rawError) {
      this.handleFatalError(rawError);
      this.emit();
      throw this.lastError;
    }
  }

  private async onCycleTimerFired(): Promise<void> {
    // Le minuteur peut être obsolète si pause()/stop() ont déjà traité ce
    // cycle entre-temps (annulé via clearTimeout, mais on se protège quand
    // même de toute réentrance résiduelle).
    if (this.state !== "recording") return;

    try {
      await this.closeCurrentSegment();
    } catch (rawError) {
      this.handleFatalError(rawError);
      return;
    } finally {
      this.emit();
    }

    if (this.cappedThisCycle) {
      await this.finishOnCap();
    } else {
      await this.beginCycle();
    }
  }

  private async finishOnCap(): Promise<void> {
    this.clearCycleTimer();
    this.lastError = maxDurationReachedError();
    this.state = transition(this.state, "STOP");
    this.emit();
  }

  /**
   * Ferme le cycle en cours : arrête le `MediaRecorder`, assemble le Blob,
   * PERSISTE (avec plusieurs essais), met à jour les compteurs.
   *
   * Ne touche NI `this.state` NI `emit()` en cas d'échec : c'est la
   * responsabilité de l'appelant (`pause`, `stop`, `onCycleTimerFired`), qui
   * décide dans quel état retomber. Ce qui est garanti ici, c'est que
   * `currentRecorder` et `cycleChunks` ne sont libérés qu'APRÈS un
   * `appendSegment` réussi (BLOQUANT B1 de la revue) : tant que ce n'est pas
   * le cas, le blob capté reste en mémoire, récupérable pour un nouvel essai,
   * au lieu d'être jeté silencieusement pendant qu'un compteur continue de
   * défiler côté UI.
   */
  private async closeCurrentSegment(): Promise<void> {
    const recorder = this.currentRecorder;
    if (!recorder) return;

    const closedAt = this.now();
    const durationMs = Math.max(0, closedAt - this.cycleStartedAt);
    const silent = this.activity?.isSilent(closedAt) ?? false;
    // Peut lever (MediaRecorder en erreur matérielle) : currentRecorder et
    // cycleChunks restent intacts, rien n'est perdu ni marqué comme fermé.
    await this.stopRecorderAndFlush(recorder);

    const blob = new Blob(this.cycleChunks, { type: this.mimeType });
    const seq = this.nextSeq;

    // Peut lever `storageFullError()` après plusieurs essais : le blob assemblé
    // ci-dessus n'est référencé que par cette variable locale et par
    // `this.cycleChunks`, qui n'est vidé qu'après le `return` ci-dessous.
    const segmentId = await this.persistSegment(seq, blob, durationMs);
    if (silent) await this.markSilent(segmentId);

    this.currentRecorder = undefined;
    this.cycleChunks = [];
    this.nextSeq = seq + 1;
    this.accumulatedMs += durationMs;

    // Le segment est déjà écrit à ce stade : un échec de mise à jour de la
    // note (même cause probable : stockage saturé) est un affichage de durée
    // en retard, pas une perte de données. Ne fait pas échouer tout le cycle
    // pour ça.
    await this.store.updateNote(this.noteId, { durationMs: this.accumulatedMs }).catch(() => {});
  }

  /**
   * Écrit le segment dans le `NoteStore`. La question posée à chaque échec
   * n'est jamais « comment le signaler » mais « est-ce que réessayer a un
   * sens » (voir `nonRetryableStoreError` dans errors.ts) :
   *
   * - `DuplicateSegmentSeqError`/`NoteNotFoundError` (contrainte `(noteId,
   *   seq)` violée, ou note disparue) échouent IMMÉDIATEMENT, sans consommer
   *   la moindre tentative : le même `seq` reviolera la contrainte à chaque
   *   essai, et une note supprimée ne revient pas. Les confondre avec une
   *   panne de stockage afficherait « ton stockage est plein » à quelqu'un
   *   dont la vraie note enregistre depuis un autre onglet — faux et
   *   inactionnable (sondé par la revue : l'utilisateur allait supprimer des
   *   photos pour rien).
   * - Tout le reste (quota, base momentanément bloquée...) est potentiellement
   *   transitoire : quelques essais immédiats (`PERSIST_MAX_ATTEMPTS`) avant
   *   d'abandonner sur `storageFullError()`, générique et actionnable.
   */
  private async persistSegment(seq: number, blob: Blob, durationMs: number): Promise<string> {
    for (let attempt = 1; attempt <= PERSIST_MAX_ATTEMPTS; attempt += 1) {
      try {
        const segment = await this.store.appendSegment({
          noteId: this.noteId,
          seq,
          blob,
          mimeType: this.mimeType!,
          durationMs,
        });
        return segment.id;
      } catch (rawError) {
        const fatal = nonRetryableStoreError(rawError);
        if (fatal) throw fatal;
        // Sinon, probablement transitoire : retenté silencieusement jusqu'à
        // épuisement des essais ci-dessous.
      }
    }
    throw storageFullError();
  }

  /**
   * Écrit avant tout `emit()`, donc avant que l'écran ne réveille la file. Un
   * échec laisse le segment non marqué : il sera transcrit, ce qui est le
   * défaut sans risque.
   */
  private async markSilent(segmentId: string): Promise<void> {
    try {
      await this.store.updateSegment(segmentId, { silent: true });
      this.silentCount += 1;
    } catch {
      // Voir ci-dessus.
    }
  }

  private stopRecorderAndFlush(recorder: MediaRecorder): Promise<void> {
    const flushed = this.cycleFlushed;
    const settle = this.settleCycleFlush;
    return new Promise((resolve, reject) => {
      recorder.onerror = () => {
        reject(new RecorderError("unknown", messageFor("unknown")));
        // Un nouvel essai ne doit pas attendre un `stop` qui ne viendra plus.
        settle();
      };
      // `inactive` ne veut pas dire « données reçues » : on attend `stop`.
      void flushed.then(resolve);
      if (recorder.state !== "inactive") recorder.stop();
    });
  }

  private buildSnapshot(): RecorderEngineSnapshot {
    const liveMs =
      this.state === "recording" && this.currentRecorder
        ? Math.max(0, this.now() - this.cycleStartedAt)
        : 0;
    return {
      state: this.state,
      segmentCount: this.nextSeq,
      silentSegmentCount: this.silentCount,
      elapsedMs: this.accumulatedMs + liveMs,
      error: this.lastError,
    };
  }

  private emit(): void {
    const snapshot = this.buildSnapshot();
    for (const listener of this.listeners) listener(snapshot);
  }
}
