/**
 * Sources de capture : micro, son de l'ordinateur, ou les deux mélangés. Tout
 * se termine par UN `MediaStream`, seule chose que voit `RecorderEngine` : la
 * segmentation, la persistance et l'envoi ignorent d'où vient le son.
 *
 * - `mic` : le flux de `getUserMedia`, tel quel.
 * - `system` : les pistes audio du partage d'écran, sans la vidéo, sans
 *   `AudioContext` intermédiaire (rien qui puisse se suspendre et enregistrer
 *   du silence).
 * - `both` : deux sources dans un `AudioContext`, un gain fixe chacune, vers
 *   une destination unique. Cette destination ne se termine jamais d'elle-même :
 *   quand une entrée disparaît, l'enregistrement continue avec l'autre.
 *
 * La piste vidéo du partage n'est pas enregistrée mais reste ouverte jusqu'à la
 * fin : l'arrêter met fin au partage (et donc au son) sur certains navigateurs.
 */
import { messageFor, RecorderError, toRecorderError } from "./errors";

export type RecordingSource = "mic" | "system" | "both";
export type CaptureInput = "mic" | "system";

/** Le son numérique d'un appel est plus fort qu'une voix captée par un micro. */
export const MIC_GAIN = 1;
export const SYSTEM_GAIN = 0.7;

/** Au-delà, l'`AudioContext` est considéré comme bloqué par le navigateur. */
const RESUME_TIMEOUT_MS = 2000;

export interface CaptureDeps {
  getUserMedia: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  createAudioContext?: () => AudioContext;
}

export type InputLostListener = (lost: CaptureInput, remaining: CaptureInput[]) => void;

export interface CaptureSession {
  /** Le flux à enregistrer, et à mesurer par le VU-mètre. */
  stream: MediaStream;
  /** Chaque entrée avant mélange, pour savoir laquelle est muette. */
  inputs: Partial<Record<CaptureInput, MediaStream>>;
  /**
   * Signale une entrée coupée de l'extérieur (partage arrêté depuis le
   * navigateur, micro débranché), y compris si c'est arrivé avant l'abonnement.
   */
  onInputLost: (listener: InputLostListener) => void;
  /** Coupe toutes les pistes. Idempotent. */
  release: () => void;
}

/**
 * Le son de l'ordinateur n'est proposé que si le navigateur sait le capter.
 * `getDisplayMedia` seul ne suffit pas : Safari l'expose sans jamais fournir de
 * son. La contrainte `suppressLocalAudioPlayback` n'existe que là où la capture
 * audio d'un partage est implémentée (Chromium). Sur un écran tactile sans
 * survol (téléphone, tablette), le partage d'écran audio n'aboutit pas.
 */
export function detectSystemAudioSupport(): boolean {
  if (typeof navigator === "undefined" || typeof window === "undefined") return false;
  const devices = navigator.mediaDevices;
  if (typeof devices?.getDisplayMedia !== "function") return false;
  const constraints = devices.getSupportedConstraints?.() as Record<string, boolean> | undefined;
  if (!constraints?.suppressLocalAudioPlayback) return false;
  return !window.matchMedia?.("(hover: none) and (pointer: coarse)").matches;
}

const DISPLAY_OPTIONS = {
  video: true,
  audio: {
    // Du son déjà numérique : aucun traitement pensé pour un micro.
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    // L'utilisateur doit continuer d'entendre sa réunion.
    suppressLocalAudioPlayback: false,
  },
  // Propres à Chromium, ignorées ailleurs.
  systemAudio: "include",
  selfBrowserSurface: "exclude",
};

function stopTracks(stream: MediaStream | undefined): void {
  stream?.getTracks().forEach((track) => track.stop());
}

async function openDisplayStream(): Promise<MediaStream> {
  let display: MediaStream;
  try {
    display = await navigator.mediaDevices.getDisplayMedia(DISPLAY_OPTIONS);
  } catch (rawError) {
    const name = (rawError as { name?: string } | undefined)?.name;
    const code = name === "NotAllowedError" || name === "AbortError" ? "share-cancelled" : "share-failed";
    throw new RecorderError(code, messageFor(code));
  }
  // Case « Partager l'audio » non cochée : jamais d'enregistrement muet.
  if (display.getAudioTracks().length === 0) {
    stopTracks(display);
    throw new RecorderError("no-system-audio", messageFor("no-system-audio"));
  }
  return display;
}

async function openMic(deps: CaptureDeps): Promise<MediaStream> {
  try {
    return await deps.getUserMedia({ audio: true });
  } catch (rawError) {
    throw toRecorderError(rawError);
  }
}

async function ensureRunning(context: AudioContext): Promise<void> {
  if (context.state === "suspended") {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      context.resume().catch(() => {}),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, RESUME_TIMEOUT_MS);
      }),
    ]);
    clearTimeout(timer);
  }
  // Un contexte suspendu produirait un enregistrement entièrement muet.
  if (context.state !== "running") {
    throw new RecorderError("share-failed", messageFor("share-failed"));
  }
}

function createSession(
  stream: MediaStream,
  inputs: Partial<Record<CaptureInput, MediaStream>>,
  dispose: () => void,
): CaptureSession {
  const names = Object.keys(inputs) as CaptureInput[];
  const lost = new Set<CaptureInput>();
  let listener: InputLostListener | undefined;
  let released = false;

  const markLost = (name: CaptureInput) => {
    if (released || lost.has(name)) return;
    lost.add(name);
    listener?.(name, names.filter((other) => !lost.has(other)));
  };

  for (const name of names) {
    for (const track of inputs[name]!.getAudioTracks()) {
      // `ended` n'est émis que pour une coupure extérieure, jamais par `stop()`.
      track.addEventListener?.("ended", () => markLost(name));
    }
  }

  return {
    stream,
    inputs,
    onInputLost(next) {
      listener = next;
      const gone = names.filter((name) =>
        inputs[name]!.getAudioTracks().every((track) => track.readyState === "ended"),
      );
      gone.forEach((name) => lost.add(name));
      const remaining = names.filter((name) => !lost.has(name));
      lost.forEach((name) => next(name, remaining));
    },
    release() {
      if (released) return;
      released = true;
      names.forEach((name) => stopTracks(inputs[name]));
      dispose();
    },
  };
}

async function openMix(deps: CaptureDeps): Promise<CaptureSession> {
  if (!deps.createAudioContext) {
    throw new RecorderError("share-failed", messageFor("share-failed"));
  }
  // Créé avant le premier `await`, tant que le geste utilisateur est actif.
  const context = deps.createAudioContext();
  if (context.state === "suspended") void context.resume().catch(() => {});

  let display: MediaStream | undefined;
  let mic: MediaStream | undefined;
  const dispose = () => void context.close().catch(() => {});
  try {
    // Le partage d'abord : c'est lui qui exige un geste utilisateur récent.
    display = await openDisplayStream();
    mic = await openMic(deps);
    await ensureRunning(context);

    const destination = context.createMediaStreamDestination();
    const connect = (input: MediaStream, level: number) => {
      const gain = context.createGain();
      gain.gain.value = level;
      context.createMediaStreamSource(input).connect(gain);
      gain.connect(destination);
    };
    connect(mic, MIC_GAIN);
    connect(display, SYSTEM_GAIN);
    context.onstatechange = () => {
      if (context.state === "suspended") void context.resume().catch(() => {});
    };

    return createSession(destination.stream, { mic, system: display }, () => {
      context.onstatechange = null;
      stopTracks(destination.stream);
      dispose();
    });
  } catch (error) {
    stopTracks(display);
    stopTracks(mic);
    dispose();
    throw error;
  }
}

/** Ouvre la source demandée. Rejette toujours avec une `RecorderError` en français. */
export async function openCapture(
  source: RecordingSource,
  deps: CaptureDeps,
): Promise<CaptureSession> {
  if (source === "both") return openMix(deps);
  if (source === "system") {
    const display = await openDisplayStream();
    const audioOnly = new MediaStream(display.getAudioTracks());
    // La session détient tout le partage, vidéo comprise.
    const session = createSession(audioOnly, { system: display }, () => {});
    return { ...session, inputs: { system: audioOnly } };
  }
  const mic = await openMic(deps);
  return createSession(mic, { mic }, () => {});
}
