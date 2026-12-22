import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createFakeDisplayStream,
  createFakeMediaStream,
  createFakeNoteStore,
  createFakeTrack,
  FakeAudioContext,
  FakeMediaRecorder,
  installFakeMediaDevices,
} from "@/lib/recorder/test-utils";

import RecorderScreen from "./RecorderScreen";

let restore: (() => void) | undefined;

beforeEach(() => {
  FakeMediaRecorder.resetForTests();
  FakeMediaRecorder.supportedTypes = new Set(["audio/webm;codecs=opus"]);
});

afterEach(() => {
  restore?.();
  restore = undefined;
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

function setup(options: { audio?: boolean; level?: number } = {}) {
  const display = createFakeDisplayStream(options);
  restore = installFakeMediaDevices({ getDisplayMedia: async () => display.stream });
  const micTrack = createFakeTrack();
  const contexts: FakeAudioContext[] = [];
  const store = createFakeNoteStore();
  render(
    <RecorderScreen
      store={store}
      getUserMedia={async () => createFakeMediaStream([micTrack])}
      isTypeSupported={(t) => FakeMediaRecorder.isTypeSupported(t)}
      createMediaRecorder={(stream, o) =>
        new FakeMediaRecorder(stream, o) as unknown as MediaRecorder
      }
      createAudioContext={() => {
        const context = new FakeAudioContext(() => options.level ?? 0.2);
        contexts.push(context);
        return context as unknown as AudioContext;
      }}
    />,
  );
  return { display, micTrack, contexts, store };
}

async function choose(name: string) {
  await act(async () => screen.getByRole("radio", { name }).click());
}

async function record() {
  await act(async () => screen.getByRole("button", { name: /^enregistrer$/i }).click());
  await screen.findByRole("button", { name: /arrêter/i });
}

async function segments(store: ReturnType<typeof createFakeNoteStore>) {
  const [note] = await store.listNotes();
  return store.listSegments(note!.id);
}

const recorded = () => FakeMediaRecorder.instances.at(-1)!.stream;

describe("RecorderScreen — sources", () => {
  it("capture disponible : le choix est proposé, sans message de limite", () => {
    setup();
    expect(screen.getAllByRole("radio")).toHaveLength(3);
    expect(screen.queryByText(/Chrome ou Edge/)).not.toBeInTheDocument();
  });

  it("indisponible sur téléphone ou tablette : renvoie vers un ordinateur", () => {
    restore = installFakeMediaDevices({});
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(hover: none) and (pointer: coarse)",
    }));
    render(<RecorderScreen store={createFakeNoteStore()} />);
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    expect(screen.getByText(/sur téléphone et tablette/i)).toHaveTextContent(
      /utilise un ordinateur avec Chrome ou Edge/,
    );
  });

  it("indisponible sur ordinateur : propose Chrome ou Edge", () => {
    restore = installFakeMediaDevices({ displayAudio: false });
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    render(<RecorderScreen store={createFakeNoteStore()} />);
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    expect(screen.getByText(/ce navigateur n'enregistre que le micro/i)).toHaveTextContent(
      /Chrome ou Edge sur un ordinateur/,
    );
    expect(screen.queryByText(/téléphone/i)).not.toBeInTheDocument();
  });

  it("le micro reste la source par défaut", async () => {
    const { micTrack } = setup();
    expect(screen.getByRole("radio", { name: "Micro seul" })).toBeChecked();
    await record();
    expect(recorded().getTracks()).toEqual([micTrack]);
  });

  it("son de l'ordinateur : enregistre et mesure la piste du partage", async () => {
    const { display, contexts } = setup();
    await choose("Son de l'ordinateur");
    await record();
    expect(recorded().getTracks()).toEqual([display.audio]);
    await waitFor(() => expect(contexts.at(-1)?.sources).toEqual([recorded()]));
  });

  it("les deux : un seul flux mélangé, aussi celui du VU-mètre", async () => {
    const { contexts } = setup();
    await choose("Micro + ordinateur");
    await record();
    const [mix] = contexts;
    expect(recorded()).toBe(mix!.destination);
    await waitFor(() => expect(contexts.at(-1)?.sources[0]).toBe(mix!.destination));
  });

  it("partage muet : l'écran le signale dans les premières secondes", async () => {
    setup({ level: 0 });
    await choose("Son de l'ordinateur");
    await record();
    expect(await screen.findByRole("alert", {}, { timeout: 4500 })).toHaveTextContent(
      /aucun son ne vient de l'ordinateur/i,
    );
  }, 10_000);

  it("partage sans son : message explicite, aucune note créée", async () => {
    const { store } = setup({ audio: false });
    await choose("Son de l'ordinateur");
    await act(async () => screen.getByRole("button", { name: /^enregistrer$/i }).click());
    expect(await screen.findByRole("alert")).toHaveTextContent(/aucun son.*coche/i);
    expect(FakeMediaRecorder.instances).toHaveLength(0);
    expect(await store.listNotes()).toHaveLength(0);
  });

  it("partage coupé, seule source : arrêt propre, audio conservé", async () => {
    const { display, store } = setup();
    await choose("Son de l'ordinateur");
    await record();
    await act(async () => display.audio.end());
    expect(await screen.findByRole("alert")).toHaveTextContent(/s'est terminé/);
    await waitFor(async () => expect(await segments(store)).toHaveLength(1));
    expect((await segments(store))[0]!.blob.size).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: /arrêter/i })).not.toBeInTheDocument();
    expect(display.video.readyState).toBe("ended");
  });

  it("partage coupé avec le micro : l'enregistrement continue et le dit", async () => {
    const { display, micTrack, store } = setup();
    await choose("Micro + ordinateur");
    await record();
    await act(async () => display.audio.end());
    expect(await screen.findByRole("alert")).toHaveTextContent(/continue avec ton micro/);
    expect(micTrack.readyState).toBe("live");
    expect(FakeMediaRecorder.instances.at(-1)!.state).toBe("recording");

    await act(async () => screen.getByRole("button", { name: /arrêter/i }).click());
    await waitFor(async () => expect(await segments(store)).toHaveLength(1));
    expect(micTrack.readyState).toBe("ended");
  });
});
