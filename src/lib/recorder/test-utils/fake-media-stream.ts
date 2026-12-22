/**
 * Faux `MediaStream`/`MediaStreamTrack` minimal pour les tests : juste assez
 * pour que le moteur de segmentation et les hooks puissent le manipuler
 * (passage à `MediaRecorder`, arrêt des pistes, coupure extérieure).
 */
export interface FakeMediaStreamTrack {
  kind: "audio" | "video";
  readyState: "live" | "ended";
  stop: () => void;
  addEventListener: (type: "ended", listener: () => void) => void;
  /** Coupure extérieure (partage arrêté, micro débranché) : émet `ended`. */
  end: () => void;
}

export function createFakeTrack(kind: "audio" | "video" = "audio"): FakeMediaStreamTrack {
  const listeners: Array<() => void> = [];
  return {
    kind,
    readyState: "live",
    // Comme dans le navigateur, `stop()` n'émet pas `ended`.
    stop() {
      this.readyState = "ended";
    },
    addEventListener(_type, listener) {
      listeners.push(listener);
    },
    end() {
      if (this.readyState === "ended") return;
      this.readyState = "ended";
      listeners.forEach((listener) => listener());
    },
  };
}

export function createFakeMediaStream(
  tracks: FakeMediaStreamTrack[] = [createFakeTrack()],
): MediaStream {
  return {
    getTracks: () => [...tracks],
    getAudioTracks: () => tracks.filter((t) => t.kind === "audio"),
    getVideoTracks: () => tracks.filter((t) => t.kind === "video"),
    active: true,
  } as unknown as MediaStream;
}
