import { describe, expect, it } from "vitest";

import type { CaptureInput } from "./capture";
import { SegmentActivity, SilenceDetector } from "./silence";

const LOUD = 0.1;
const QUIET = 0.0005;

/** Alimente les entrées toutes les 100 ms entre `from` et `to`, et note chaque alerte vue. */
function run(
  detector: SilenceDetector,
  levels: Partial<Record<CaptureInput, (at: number) => number>>,
  from: number,
  to: number,
) {
  const seen: CaptureInput[][] = [];
  for (let at = from; at <= to; at += 100) {
    for (const [name, level] of Object.entries(levels)) {
      detector.sample(name as CaptureInput, level(at), at);
    }
    const silent = detector.silentInputs();
    if (silent.length) seen.push(silent);
  }
  return seen;
}

describe("SilenceDetector", () => {
  it("alterner parole et pauses de 8 s pendant 10 minutes ne déclenche rien", () => {
    const detector = new SilenceDetector(["mic"]);
    const speech = (at: number) => (at % 11_000 < 3_000 ? LOUD : QUIET);
    expect(run(detector, { mic: speech }, 0, 600_000)).toEqual([]);
  });

  it("en réunion, parler ou écouter 45 s d'affilée ne déclenche rien", () => {
    const detector = new SilenceDetector(["mic", "system"]);
    const mine = (at: number) => at % 90_000 < 45_000;
    const levels = {
      mic: (at: number) => (mine(at) ? LOUD : QUIET),
      system: (at: number) => (mine(at) ? QUIET : LOUD),
    };
    // Les deux ont d'abord été entendues.
    detector.sample("system", LOUD, 0);
    expect(run(detector, levels, 100, 600_000)).toEqual([]);
  });

  it("micro jamais entendu : alerte à 10 s, levée au premier son", () => {
    const detector = new SilenceDetector(["mic"]);
    expect(run(detector, { mic: () => 0 }, 0, 9_900)).toEqual([]);
    run(detector, { mic: () => 0 }, 10_000, 10_000);
    expect(detector.silentInputs()).toEqual(["mic"]);
    detector.sample("mic", LOUD, 10_100);
    expect(detector.silentInputs()).toEqual([]);
  });

  it("partage muet : alerte dès 3 s", () => {
    const detector = new SilenceDetector(["system"]);
    run(detector, { system: () => 0 }, 0, 3_000);
    expect(detector.silentInputs()).toEqual(["system"]);
  });

  it("micro coupé en cours de route : alerte après 20 s", () => {
    const detector = new SilenceDetector(["mic"]);
    detector.sample("mic", LOUD, 0);
    expect(run(detector, { mic: () => 0 }, 100, 19_900)).toEqual([]);
    run(detector, { mic: () => 0 }, 20_000, 20_100);
    expect(detector.silentInputs()).toEqual(["mic"]);
  });

  it("en mélange, désigne la seule entrée muette", () => {
    const detector = new SilenceDetector(["mic", "system"]);
    run(detector, { mic: () => LOUD, system: () => 0 }, 0, 5_000);
    expect(detector.silentInputs()).toEqual(["system"]);
  });

  it("ni la pause ni un long trou de mesure ne comptent comme du silence", () => {
    const detector = new SilenceDetector(["mic"]);
    detector.sample("mic", 0, 0);
    detector.sample("mic", 0, 600_000);
    expect(detector.silentInputs()).toEqual([]);
    detector.interrupt();
    run(detector, { mic: () => 0 }, 700_000, 709_000);
    expect(detector.silentInputs()).toEqual([]);
  });

  it("ne surveille plus une entrée coupée", () => {
    const detector = new SilenceDetector(["mic", "system"]);
    detector.remove("system");
    expect(run(detector, { system: () => 0, mic: () => LOUD }, 0, 5_000)).toEqual([]);
  });
});

describe("SegmentActivity", () => {
  function record(level: (at: number) => number, to: number, step = 100) {
    const activity = new SegmentActivity();
    activity.begin(0);
    for (let at = step; at <= to; at += step) activity.sample(level(at), at);
    return activity;
  }

  it("muet seulement si rien n'a dépassé le seuil", () => {
    expect(record(() => QUIET, 300_000).isSilent(300_000)).toBe(true);
    expect(record((at) => (at === 150_000 ? LOUD : 0), 300_000).isSilent(300_000)).toBe(false);
  });

  it("reste mesurable à 1 Hz (onglet masqué)", () => {
    expect(record(() => 0, 60_000, 1_000).isSilent(60_000)).toBe(true);
  });

  it("au moindre trou dans la mesure, n'est pas déclaré muet", () => {
    expect(record(() => 0, 300_000, 60_000).isSilent(300_000)).toBe(false);
    expect(record(() => 0, 10_000).isSilent(60_000)).toBe(false);
    expect(record(() => 0, 0).isSilent(100)).toBe(false);
  });
});
