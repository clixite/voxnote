import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createFakeDisplayStream,
  createFakeMediaStream,
  createFakeTrack,
  createMemoryNoteStore,
  FakeAudioContext,
  FakeMediaRecorder,
  installFakeMediaDevices,
} from "@/lib/recorder/test-utils";

import { useRecorder } from "./useRecorder";

let restore: (() => void) | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  FakeMediaRecorder.resetForTests();
  FakeMediaRecorder.supportedTypes = new Set(["audio/webm;codecs=opus"]);
});

afterEach(() => {
  restore?.();
  restore = undefined;
  vi.useRealTimers();
});

function setup() {
  const display = createFakeDisplayStream();
  restore = installFakeMediaDevices({ getDisplayMedia: async () => display.stream });
  const micTrack = createFakeTrack();
  const volume = { mic: 0.2, system: 0.2 };
  const contexts: FakeAudioContext[] = [];
  // Le mélange (destination sans piste) porte le plus fort des deux.
  const levelOf = (stream: MediaStream) => {
    const tracks = stream.getTracks() as unknown[];
    if (tracks.includes(micTrack) && !tracks.includes(display.audio)) return volume.mic;
    if (tracks.includes(display.audio)) return volume.system;
    return Math.max(volume.mic, volume.system);
  };
  const store = createMemoryNoteStore();
  const options = {
    store,
    segmentMs: 30_000,
    getUserMedia: async () => createFakeMediaStream([micTrack]),
    isTypeSupported: (t: string) => FakeMediaRecorder.isTypeSupported(t),
    createMediaRecorder: (stream: MediaStream, o: MediaRecorderOptions) =>
      new FakeMediaRecorder(stream, o) as unknown as MediaRecorder,
    createAudioContext: () => {
      const context = new FakeAudioContext(levelOf);
      contexts.push(context);
      return context as unknown as AudioContext;
    },
  };
  const hook = renderHook(() => useRecorder(options));
  const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  const segments = async () => {
    const [note] = await store.listNotes();
    return store.listSegments(note!.id);
  };
  return { ...hook, volume, contexts, wait, segments };
}

describe("useRecorder — silence", () => {
  it("alerte après un silence prolongé, et la retire quand le son revient", async () => {
    const { result, volume, wait } = setup();
    volume.mic = 0;
    await act(async () => result.current.start("fr"));
    await wait(9_000);
    expect(result.current.silentInputs).toEqual([]);
    await wait(2_000);
    expect(result.current.silentInputs).toEqual(["mic"]);
    volume.mic = 0.2;
    await wait(200);
    expect(result.current.silentInputs).toEqual([]);
  });

  it("parole entrecoupée de pauses : jamais d'alerte, segment non marqué", async () => {
    const { result, volume, wait, segments } = setup();
    await act(async () => result.current.start("fr"));
    for (let i = 0; i < 6; i += 1) {
      volume.mic = 0.2;
      await wait(2_000);
      volume.mic = 0;
      await wait(7_000);
      expect(result.current.silentInputs).toEqual([]);
    }
    await act(async () => result.current.stop());
    expect((await segments()).map((s) => Boolean(s.silent))).toEqual([false, false]);
    expect(result.current.silentSegmentCount).toBe(0);
  });

  it("marque le segment entièrement silencieux, garde son audio", async () => {
    const { result, volume, wait, segments } = setup();
    volume.mic = 0;
    await act(async () => result.current.start("fr"));
    await wait(31_000);
    volume.mic = 0.2;
    await wait(5_000);
    await act(async () => result.current.stop());
    const saved = await segments();
    expect(saved.map((s) => Boolean(s.silent))).toEqual([true, false]);
    expect(saved[0]!.blob.size).toBeGreaterThan(0);
    expect(result.current.silentSegmentCount).toBe(1);
  });

  it("contexte audio suspendu : aucune alerte, rien n'est marqué muet", async () => {
    const { result, volume, contexts, wait, segments } = setup();
    volume.mic = 0;
    await act(async () => result.current.start("fr"));
    contexts.at(-1)!.state = "suspended";
    await wait(29_000);
    expect(result.current.silentInputs).toEqual([]);
    await act(async () => result.current.stop());
    expect((await segments()).map((s) => Boolean(s.silent))).toEqual([false]);
  });

  it("pas d'alerte pendant la pause", async () => {
    const { result, volume, wait } = setup();
    volume.mic = 0;
    await act(async () => result.current.start("fr"));
    await wait(11_000);
    await act(async () => result.current.pause());
    await wait(60_000);
    expect(result.current.silentInputs).toEqual([]);
  });

  it.each(["mic", "system"] as const)("mélange : seule l'entrée %s muette est désignée", async (muted) => {
    const { result, volume, wait, segments } = setup();
    volume[muted] = 0;
    await act(async () => result.current.start("fr", { source: "both" }));
    await wait(12_000);
    expect(result.current.silentInputs).toEqual([muted]);
    await act(async () => result.current.stop());
    expect((await segments()).map((s) => Boolean(s.silent))).toEqual([false]);
  });

  it("partage d'une fenêtre silencieuse : signalé dès les premières secondes", async () => {
    const { result, volume, wait } = setup();
    volume.system = 0;
    await act(async () => result.current.start("fr", { source: "system" }));
    await wait(3_500);
    expect(result.current.silentInputs).toEqual(["system"]);
  });
});
