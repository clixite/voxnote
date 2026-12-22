/**
 * Calcul pur du niveau sonore normalisé pour le VU-mètre, séparé de tout
 * `AudioContext`/`AnalyserNode` pour rester testable sans Web Audio API.
 * L'UI (autre ticket) consomme `level` (0..1) exposé par `useRecorder`.
 */

/**
 * RMS d'un buffer temporel `Uint8Array` renvoyé par
 * `AnalyserNode.getByteTimeDomainData` (échantillons 0-255, silence = 128),
 * normalisé sur 0..1.
 */
export function computeNormalizedLevel(timeDomainData: Uint8Array): number {
  if (timeDomainData.length === 0) return 0;
  let sumSquares = 0;
  for (let i = 0; i < timeDomainData.length; i += 1) {
    const centered = (timeDomainData[i] ?? 128) - 128;
    sumSquares += centered * centered;
  }
  const rms = Math.sqrt(sumSquares / timeDomainData.length);
  return Math.min(1, rms / 128);
}

/** Fenêtre d'analyse : environ 40 ms à 48 kHz. */
const WINDOW_SIZE = 2048;
/** Tampon de l'analyseur : environ 0,7 s, pour ne presque rien manquer entre deux mesures. */
export const ANALYSER_FFT_SIZE = 32768;

export interface LevelReading {
  /** Niveau de la dernière fenêtre, pour le VU-mètre. */
  current: number;
  /** Fenêtre la plus forte du tampon, pour la détection du silence. */
  peak: number;
}

function rms(samples: Float32Array, start: number, end: number): number {
  let sum = 0;
  for (let i = start; i < end; i += 1) sum += (samples[i] ?? 0) ** 2;
  return end > start ? Math.min(1, Math.sqrt(sum / (end - start))) : 0;
}

/**
 * Lit un `AnalyserNode`. Les échantillons flottants sont préférés : en 8 bits,
 * le bruit de quantification est du même ordre que le seuil de silence.
 */
export function createLevelReader(analyser: AnalyserNode): () => LevelReading {
  analyser.fftSize = ANALYSER_FFT_SIZE;
  if (typeof analyser.getFloatTimeDomainData !== "function") {
    const bytes = new Uint8Array(analyser.fftSize);
    return () => {
      analyser.getByteTimeDomainData(bytes);
      const level = computeNormalizedLevel(bytes);
      return { current: level, peak: level };
    };
  }
  const data = new Float32Array(analyser.fftSize);
  return () => {
    analyser.getFloatTimeDomainData(data);
    let peak = 0;
    for (let start = 0; start < data.length; start += WINDOW_SIZE) {
      peak = Math.max(peak, rms(data, start, Math.min(data.length, start + WINDOW_SIZE)));
    }
    return { current: rms(data, Math.max(0, data.length - WINDOW_SIZE), data.length), peak };
  };
}
