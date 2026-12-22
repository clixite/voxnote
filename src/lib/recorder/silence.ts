/**
 * Détection du silence, sans Web Audio ni React.
 *
 * Deux usages aux exigences différentes :
 * - l'alerte à l'écran (`SilenceDetector`) : se trompe sans conséquence, elle
 *   disparaît au premier son ;
 * - le marquage d'un segment (`SegmentActivity`) : un segment marqué muet n'est
 *   pas transcrit. Au moindre doute (mesure trouée), il n'est donc PAS muet.
 */
import type { CaptureInput } from "./capture";

/**
 * Niveau RMS (0..1) sous lequel il n'y a « rien » : environ -50 dBFS. Une piste
 * coupée ou un onglet muet donnent 0 ; le bruit d'une pièce calme après la
 * réduction de bruit du navigateur reste en dessous ; une voix, même à un mètre
 * ou deux du micro, monte nettement au-dessus (-40 à -20 dBFS).
 */
export const SILENCE_RMS = 0.003;

/** Partage d'écran qui n'a encore jamais rien émis : on le dit tout de suite. */
export const SYSTEM_NEVER_HEARD_MS = 3_000;
/** Micro jamais entendu : laisse le temps de prendre son souffle. */
export const MIC_NEVER_HEARD_MS = 10_000;
/** Entrée déjà entendue : au-delà d'une pause de réflexion ordinaire. */
export const SILENCE_AFTER_SOUND_MS = 20_000;
/**
 * En mélange, quand l'autre entrée parle : écouter longuement (micro muet) ou
 * parler longuement (ordinateur muet) est normal en réunion.
 */
export const SILENCE_WHILE_OTHER_ACTIVE_MS = 60_000;

/**
 * Écart maximal entre deux mesures pour que la suite soit considérée continue.
 * Couvre le bridage des minuteurs à 1 Hz d'un onglet masqué, pas plus.
 */
export const MAX_SAMPLE_GAP_MS = 2_500;

/** Ce qu'on a entendu pendant le segment en cours. */
export class SegmentActivity {
  private peak = 0;
  private samples = 0;
  private lastAt = 0;
  private gapless = true;

  begin(at: number): void {
    this.peak = 0;
    this.samples = 0;
    this.lastAt = at;
    this.gapless = true;
  }

  sample(level: number, at: number): void {
    if (at - this.lastAt > MAX_SAMPLE_GAP_MS) this.gapless = false;
    this.lastAt = at;
    this.samples += 1;
    this.peak = Math.max(this.peak, level);
  }

  /** `true` seulement si tout le segment a été écouté et que rien n'a dépassé le seuil. */
  isSilent(at: number): boolean {
    return (
      this.gapless &&
      this.samples > 0 &&
      at - this.lastAt <= MAX_SAMPLE_GAP_MS &&
      this.peak < SILENCE_RMS
    );
  }
}

interface InputState {
  heard: boolean;
  silentMs: number;
  lastAt: number | undefined;
}

/** Durée de silence de chaque entrée, et lesquelles méritent une alerte. */
export class SilenceDetector {
  private readonly inputs = new Map<CaptureInput, InputState>();

  constructor(names: readonly CaptureInput[]) {
    for (const name of names) {
      this.inputs.set(name, { heard: false, silentMs: 0, lastAt: undefined });
    }
  }

  /** Entrée coupée : déjà signalée autrement, on ne la surveille plus. */
  remove(name: CaptureInput): void {
    this.inputs.delete(name);
  }

  /** Pause : le temps passé ne compte pas comme du silence. */
  interrupt(): void {
    for (const state of this.inputs.values()) {
      state.silentMs = 0;
      state.lastAt = undefined;
    }
  }

  sample(name: CaptureInput, level: number, at: number): void {
    const state = this.inputs.get(name);
    if (!state) return;
    // Plafonné : une mesure isolée après un long trou ne vaut pas un long silence.
    const elapsed = state.lastAt === undefined ? 0 : Math.min(at - state.lastAt, MAX_SAMPLE_GAP_MS);
    state.lastAt = at;
    if (level >= SILENCE_RMS) {
      state.heard = true;
      state.silentMs = 0;
    } else {
      state.silentMs += elapsed;
    }
  }

  silentInputs(): CaptureInput[] {
    const silent: CaptureInput[] = [];
    for (const [name, state] of this.inputs) {
      const otherActive = [...this.inputs].some(
        ([other, s]) => other !== name && s.heard && s.silentMs < SILENCE_AFTER_SOUND_MS,
      );
      let threshold: number;
      if (!state.heard) {
        threshold = name === "system" ? SYSTEM_NEVER_HEARD_MS : MIC_NEVER_HEARD_MS;
      } else {
        threshold = otherActive ? SILENCE_WHILE_OTHER_ACTIVE_MS : SILENCE_AFTER_SOUND_MS;
      }
      if (state.silentMs >= threshold) silent.push(name);
    }
    return silent;
  }
}
