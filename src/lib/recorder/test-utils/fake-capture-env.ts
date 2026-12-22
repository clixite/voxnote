/**
 * Doubles des API de partage d'écran et de mélange audio, absentes de jsdom.
 */
import { createFakeMediaStream, createFakeTrack } from "./fake-media-stream";

export class FakeAudioContext {
  state: AudioContextState = "running";
  onstatechange: (() => void) | null = null;
  /** Flux branchés en entrée : ce que ce contexte « écoute ». */
  readonly sources: MediaStream[] = [];
  readonly gains: number[] = [];
  readonly destination = createFakeMediaStream();
  private readonly gainNodes: Array<{ gain: { value: number } }> = [];

  /**
   * `levelOf` donne l'amplitude (0..1) qu'un analyseur lit sur un flux ; par
   * défaut, un son franc.
   */
  constructor(private readonly levelOf: (stream: MediaStream) => number = () => 0.2) {}

  createMediaStreamSource(stream: MediaStream) {
    this.sources.push(stream);
    return {
      connect(node: unknown) {
        (node as { input?: MediaStream }).input = stream;
      },
    };
  }
  createGain() {
    const node = { gain: { value: 1 }, connect() {} };
    this.gainNodes.push(node);
    return node;
  }
  gainValues(): number[] {
    return this.gainNodes.map((n) => n.gain.value);
  }
  createMediaStreamDestination() {
    return { stream: this.destination };
  }
  createAnalyser() {
    const levelOf = this.levelOf;
    return {
      fftSize: 2048,
      input: undefined as MediaStream | undefined,
      getFloatTimeDomainData(data: Float32Array) {
        data.fill(this.input ? levelOf(this.input) : 0);
      },
    };
  }
  async resume() {
    this.state = "running";
  }
  async close() {
    this.state = "closed";
  }
}

/** Un partage d'écran : une piste vidéo, et une piste audio sauf case décochée. */
export function createFakeDisplayStream(options: { audio?: boolean } = {}) {
  const video = createFakeTrack("video");
  const audio = options.audio === false ? undefined : createFakeTrack("audio");
  const stream = createFakeMediaStream(audio ? [video, audio] : [video]);
  return { stream, video, audio: audio! };
}

/**
 * Installe `navigator.mediaDevices` (et le constructeur `MediaStream`) comme un
 * navigateur qui sait capter le son de l'ordinateur. Renvoie de quoi défaire.
 */
export function installFakeMediaDevices(options: {
  getDisplayMedia?: () => Promise<MediaStream>;
  /** `false` : navigateur qui expose le partage d'écran sans son (Safari). */
  displayAudio?: boolean;
}): () => void {
  const previousDevices = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
  const previousMediaStream = globalThis.MediaStream;
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getDisplayMedia: options.getDisplayMedia,
      getSupportedConstraints: () =>
        options.displayAudio === false ? {} : { suppressLocalAudioPlayback: true },
    },
  });
  globalThis.MediaStream = function (tracks: never[]) {
    return createFakeMediaStream(tracks);
  } as unknown as typeof MediaStream;

  return () => {
    if (previousDevices) Object.defineProperty(navigator, "mediaDevices", previousDevices);
    else delete (navigator as { mediaDevices?: unknown }).mediaDevices;
    globalThis.MediaStream = previousMediaStream;
  };
}
