import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RecorderError } from "@/lib/recorder/errors";
import {
  createFakeMediaStream,
  createMemoryNoteStore,
  FakeMediaRecorder,
} from "@/lib/recorder/test-utils";

import { useRecorder } from "./useRecorder";

function setSupported(...types: string[]) {
  FakeMediaRecorder.resetForTests();
  FakeMediaRecorder.supportedTypes = new Set(types);
}

describe("useRecorder", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("permission refusée → message français, état error, aucune note créée", async () => {
    setSupported("audio/webm;codecs=opus");
    const store = createMemoryNoteStore();
    const createNoteSpy = vi.spyOn(store, "createNote");
    const getUserMedia = vi.fn(async () => {
      throw new DOMException("refusé", "NotAllowedError");
    });

    const { result } = renderHook(() =>
      useRecorder({
        store,
        getUserMedia,
        isTypeSupported: (t) => FakeMediaRecorder.isTypeSupported(t),
      }),
    );

    await act(async () => {
      await expect(result.current.start("fr")).rejects.toBeInstanceOf(RecorderError);
    });

    expect(result.current.state).toBe("error");
    expect(result.current.errorMessage).toMatch(/refusé/i);
    expect(result.current.errorMessage).not.toMatch(/NotAllowedError/);
    expect(result.current.errorCode).toBe("permission-denied");
    expect(createNoteSpy).not.toHaveBeenCalled();
  });

  it("aucun mimeType supporté → échec propre, aucune demande de permission, aucune note créée", async () => {
    setSupported(); // aucun type supporté
    const store = createMemoryNoteStore();
    const createNoteSpy = vi.spyOn(store, "createNote");
    const getUserMedia = vi.fn();

    const { result } = renderHook(() =>
      useRecorder({
        store,
        getUserMedia,
        isTypeSupported: (t) => FakeMediaRecorder.isTypeSupported(t),
      }),
    );

    await act(async () => {
      await expect(result.current.start("fr")).rejects.toMatchObject({
        code: "no-supported-mime-type",
      });
    });

    expect(getUserMedia).not.toHaveBeenCalled();
    expect(createNoteSpy).not.toHaveBeenCalled();
    expect(result.current.mimeTypeSupported).toBe(false);
    expect(result.current.errorMessage).toMatch(/navigateur/i);
    expect(result.current.errorCode).toBe("no-supported-mime-type");
  });

  it("micro déjà utilisé par une autre application → message français dédié", async () => {
    setSupported("audio/webm;codecs=opus");
    const store = createMemoryNoteStore();
    const getUserMedia = vi.fn(async () => {
      throw new DOMException("busy", "NotReadableError");
    });

    const { result } = renderHook(() =>
      useRecorder({ store, getUserMedia, isTypeSupported: (t) => FakeMediaRecorder.isTypeSupported(t) }),
    );

    await act(async () => {
      await expect(result.current.start("fr")).rejects.toMatchObject({ code: "microphone-busy" });
    });
    expect(result.current.errorMessage).toMatch(/déjà utilisé/);
    expect(result.current.errorCode).toBe("microphone-busy");
  });

  it("si l'engine échoue à démarrer après getUserMedia, nettoie la note orpheline et la piste micro", async () => {
    setSupported(); // engine.start() détectera aussi l'absence de mimeType, mais ici on force via createMediaRecorder qui jette
    FakeMediaRecorder.supportedTypes = new Set(["audio/webm;codecs=opus"]);
    const store = createMemoryNoteStore();
    const deleteNoteSpy = vi.spyOn(store, "deleteNote");
    const stream = createFakeMediaStream();
    const stopTrack = vi.fn();
    stream.getTracks = () => [{ kind: "audio", readyState: "live", stop: stopTrack } as unknown as MediaStreamTrack];
    const getUserMedia = vi.fn(async () => stream);
    const createMediaRecorder = vi.fn(() => {
      throw new Error("device error");
    });

    const { result } = renderHook(() =>
      useRecorder({
        store,
        getUserMedia,
        isTypeSupported: (t) => FakeMediaRecorder.isTypeSupported(t),
        createMediaRecorder,
      }),
    );

    await act(async () => {
      await expect(result.current.start("fr")).rejects.toBeTruthy();
    });

    expect(deleteNoteSpy).toHaveBeenCalledTimes(1);
    expect(stopTrack).toHaveBeenCalledTimes(1);
  });

  describe("B2 (BLOQUANT revue d'architecture) : le micro est relâché sur les 4 chemins d'arrêt, pas seulement stop()", () => {
    function fakeStreamWithStopSpy() {
      const stream = createFakeMediaStream();
      const stopTrack = vi.fn();
      stream.getTracks = () =>
        [{ kind: "audio", readyState: "live", stop: stopTrack }] as unknown as MediaStreamTrack[];
      return { stream, stopTrack };
    }

    it("le plafond de 2h (finishOnCap) relâche le micro sans aucun clic", async () => {
      vi.useFakeTimers();
      setSupported("audio/webm;codecs=opus");
      const store = createMemoryNoteStore();
      const { stream, stopTrack } = fakeStreamWithStopSpy();
      const getUserMedia = vi.fn(async () => stream);

      const { result } = renderHook(() =>
        useRecorder({
          store,
          getUserMedia,
          isTypeSupported: (t) => FakeMediaRecorder.isTypeSupported(t),
          createMediaRecorder: (s, o) => new FakeMediaRecorder(s, o) as unknown as MediaRecorder,
          segmentMs: 1000,
          maxDurationMs: 1000, // plafond atteint dès le premier cycle
        }),
      );

      await act(async () => {
        await result.current.start("fr");
      });
      expect(stopTrack).not.toHaveBeenCalled();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000); // finishOnCap bascule l'état de sa propre initiative
      });

      expect(result.current.state).toBe("stopped");
      // Avant B2 : teardownStream()/stopVuMeter() n'étaient appelés QUE dans
      // stop() — la pastille micro restait allumée indéfiniment après un
      // arrêt automatique au plafond.
      expect(stopTrack).toHaveBeenCalledTimes(1);
    });

    it("un échec de beginCycle en cours de route (pas au tout premier démarrage) relâche le micro", async () => {
      vi.useFakeTimers();
      setSupported("audio/webm;codecs=opus");
      const store = createMemoryNoteStore();
      const { stream, stopTrack } = fakeStreamWithStopSpy();
      const getUserMedia = vi.fn(async () => stream);
      let created = 0;
      const createMediaRecorder = (s: MediaStream, o: MediaRecorderOptions) => {
        created += 1;
        if (created === 2) throw new Error("device error au 2e cycle");
        return new FakeMediaRecorder(s, o) as unknown as MediaRecorder;
      };

      const { result } = renderHook(() =>
        useRecorder({
          store,
          getUserMedia,
          isTypeSupported: (t) => FakeMediaRecorder.isTypeSupported(t),
          createMediaRecorder,
          segmentMs: 1000,
        }),
      );

      await act(async () => {
        await result.current.start("fr");
      });
      expect(stopTrack).not.toHaveBeenCalled();

      await act(async () => {
        // Ferme le 1er segment avec succès, puis tente de démarrer le 2e
        // cycle : c'est CE beginCycle()-là qui échoue, pas le tout premier
        // (déjà couvert par un autre test).
        await vi.advanceTimersByTimeAsync(1000);
      });

      expect(result.current.state).toBe("error");
      expect(stopTrack).toHaveBeenCalledTimes(1);
    });

    it("un échec d'écriture définitif (B1/B3) relâche le micro, pas seulement un stop() manuel réussi", async () => {
      vi.useFakeTimers();
      setSupported("audio/webm;codecs=opus");
      const store = createMemoryNoteStore();
      vi.spyOn(store, "appendSegment").mockRejectedValue(new Error("quota simulé"));
      const { stream, stopTrack } = fakeStreamWithStopSpy();
      const getUserMedia = vi.fn(async () => stream);

      const { result } = renderHook(() =>
        useRecorder({
          store,
          getUserMedia,
          isTypeSupported: (t) => FakeMediaRecorder.isTypeSupported(t),
          createMediaRecorder: (s, o) => new FakeMediaRecorder(s, o) as unknown as MediaRecorder,
          segmentMs: 1000,
        }),
      );

      await act(async () => {
        await result.current.start("fr");
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });

      expect(result.current.state).toBe("error");
      expect(result.current.errorCode).toBe("storage-full");
      expect(stopTrack).toHaveBeenCalledTimes(1);
    });

    it("un nouveau start() (ex. \"Réessayer\") n'écrase jamais un stream précédent sans l'arrêter : jamais deux micros ouverts à la fois", async () => {
      vi.useFakeTimers();
      setSupported("audio/webm;codecs=opus");
      const store = createMemoryNoteStore();
      const { stream: firstStream, stopTrack: stopFirst } = fakeStreamWithStopSpy();
      const { stream: secondStream } = fakeStreamWithStopSpy();
      let call = 0;
      const getUserMedia = vi.fn(async () => {
        call += 1;
        return call === 1 ? firstStream : secondStream;
      });

      const { result } = renderHook(() =>
        useRecorder({
          store,
          getUserMedia,
          isTypeSupported: (t) => FakeMediaRecorder.isTypeSupported(t),
          createMediaRecorder: (s, o) => new FakeMediaRecorder(s, o) as unknown as MediaRecorder,
          segmentMs: 1000,
          maxDurationMs: 1000, // le 1er enregistrement atteint le plafond dès le 1er cycle
        }),
      );

      await act(async () => {
        await result.current.start("fr");
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000); // plafond atteint, DE SA PROPRE INITIATIVE (pas un clic "Arrêter")
      });
      expect(result.current.state).toBe("stopped");
      expect(stopFirst).toHaveBeenCalledTimes(1);

      // "Réessayer" avec un tout nouveau stream : avant B2, `streamRef.current
      // = stream` écrasait la référence sans arrêter la précédente — ici,
      // `firstStream` est déjà arrêté (effet réactif), et le
      // `teardownStream()` défensif en tête de `start()` est le filet de
      // sécurité si jamais ce n'était pas encore le cas.
      await act(async () => {
        await result.current.start("fr");
      });
      expect(result.current.state).toBe("recording");
      expect(stopFirst).toHaveBeenCalledTimes(1); // jamais rappelé pour rien, mais surtout jamais oublié
    });
  });

  describe("reprise d'une note existante (start(lang, { noteId }))", () => {
    it("reprend au lieu de créer : pas de createNote, engine reçoit le noteId fourni", async () => {
      setSupported("audio/webm;codecs=opus");
      const store = createMemoryNoteStore();
      const existingNote = await store.createNote({ lang: "fr" });
      await store.appendSegment({
        noteId: existingNote.id,
        seq: 0,
        blob: new Blob(["a"]),
        mimeType: "audio/webm;codecs=opus",
        durationMs: 4000,
      });
      const createNoteSpy = vi.spyOn(store, "createNote");
      const stream = createFakeMediaStream();
      const getUserMedia = vi.fn(async () => stream);

      const { result } = renderHook(() =>
        useRecorder({
          store,
          getUserMedia,
          isTypeSupported: (t) => FakeMediaRecorder.isTypeSupported(t),
          createMediaRecorder: (s, o) => new FakeMediaRecorder(s, o) as unknown as MediaRecorder,
        }),
      );

      await act(async () => {
        await result.current.start("fr", { noteId: existingNote.id });
      });

      expect(createNoteSpy).not.toHaveBeenCalled();
      expect(result.current.noteId).toBe(existingNote.id);
      expect(result.current.state).toBe("recording");
      // La durée déjà persistée (un segment de 4 s) est immédiatement visible.
      expect(result.current.elapsedMs).toBe(4000);
      expect(result.current.segmentCount).toBe(1);
    });

    it("noteId inexistant → échec propre, message français, aucune demande de permission micro", async () => {
      setSupported("audio/webm;codecs=opus");
      const store = createMemoryNoteStore();
      const getUserMedia = vi.fn();

      const { result } = renderHook(() =>
        useRecorder({ store, getUserMedia, isTypeSupported: (t) => FakeMediaRecorder.isTypeSupported(t) }),
      );

      await act(async () => {
        await expect(result.current.start("fr", { noteId: "note-jamais-creee" })).rejects.toMatchObject(
          { code: "note-not-found" },
        );
      });

      expect(getUserMedia).not.toHaveBeenCalled();
      expect(result.current.state).toBe("error");
      expect(result.current.errorCode).toBe("note-not-found");
      expect(result.current.errorMessage).toMatch(/n'existe plus/);
    });

    it("si le démarrage échoue après permission accordée, NE supprime PAS la note reprise (contrairement à une note fraîchement créée)", async () => {
      setSupported("audio/webm;codecs=opus");
      const store = createMemoryNoteStore();
      const existingNote = await store.createNote({ lang: "fr" });
      const deleteNoteSpy = vi.spyOn(store, "deleteNote");
      const stream = createFakeMediaStream();
      const getUserMedia = vi.fn(async () => stream);
      const createMediaRecorder = vi.fn(() => {
        throw new Error("device error");
      });

      const { result } = renderHook(() =>
        useRecorder({ store, getUserMedia, isTypeSupported: (t) => FakeMediaRecorder.isTypeSupported(t), createMediaRecorder }),
      );

      await act(async () => {
        await expect(result.current.start("fr", { noteId: existingNote.id })).rejects.toBeTruthy();
      });

      expect(deleteNoteSpy).not.toHaveBeenCalled();
      expect(await store.getNote(existingNote.id)).toBeDefined();
    });
  });

  it("enregistre, segmente via RecorderEngine, et s'arrête proprement", async () => {
    vi.useFakeTimers();
    setSupported("audio/webm;codecs=opus");
    const store = createMemoryNoteStore();
    const stream = createFakeMediaStream();
    const getUserMedia = vi.fn(async () => stream);

    const { result } = renderHook(() =>
      useRecorder({
        store,
        getUserMedia,
        isTypeSupported: (t) => FakeMediaRecorder.isTypeSupported(t),
        createMediaRecorder: (s, o) => new FakeMediaRecorder(s, o) as unknown as MediaRecorder,
        segmentMs: 1000,
      }),
    );

    await act(async () => {
      await result.current.start("fr");
    });
    expect(result.current.state).toBe("recording");
    expect(result.current.noteId).toBeDefined();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(result.current.segmentCount).toBe(1);

    await act(async () => {
      await result.current.pause();
    });
    expect(result.current.state).toBe("paused");

    await act(async () => {
      await result.current.resume();
    });
    expect(result.current.state).toBe("recording");

    await act(async () => {
      await result.current.stop();
    });
    expect(result.current.state).toBe("stopped");
  });

  describe("VU-mètre / AudioContext (piège iOS, skill audio-web)", () => {
    class FakeAnalyser {
      fftSize = 512;
      getByteTimeDomainData = vi.fn();
    }

    function makeFakeAudioContextClass(resumeChangesState: boolean) {
      return class {
        state: "suspended" | "running" | "closed" = "suspended";
        resume = vi.fn(async () => {
          if (resumeChangesState) this.state = "running";
        });
        close = vi.fn(async () => {
          this.state = "closed";
        });
        createMediaStreamSource = vi.fn(() => ({ connect: vi.fn() }));
        createAnalyser = vi.fn(() => new FakeAnalyser());
      };
    }

    beforeEach(() => {
      vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
      vi.stubGlobal("cancelAnimationFrame", vi.fn());
    });

    it("tente resume() sur un AudioContext suspendu dès le démarrage", async () => {
      setSupported("audio/webm;codecs=opus");
      const store = createMemoryNoteStore();
      const stream = createFakeMediaStream();
      const getUserMedia = vi.fn(async () => stream);
      const FakeCtx = makeFakeAudioContextClass(true);
      let created: InstanceType<typeof FakeCtx> | undefined;

      const { result } = renderHook(() =>
        useRecorder({
          store,
          getUserMedia,
          isTypeSupported: (t) => FakeMediaRecorder.isTypeSupported(t),
          createMediaRecorder: (s, o) => new FakeMediaRecorder(s, o) as unknown as MediaRecorder,
          createAudioContext: () => {
            created = new FakeCtx();
            return created as unknown as AudioContext;
          },
        }),
      );

      await act(async () => {
        await result.current.start("fr");
      });

      expect(created?.resume).toHaveBeenCalledTimes(1);
    });

    it("resumeAudioContext() relance resume() si le contexte est resté suspendu", async () => {
      setSupported("audio/webm;codecs=opus");
      const store = createMemoryNoteStore();
      const stream = createFakeMediaStream();
      const getUserMedia = vi.fn(async () => stream);
      const FakeCtx = makeFakeAudioContextClass(false); // resume() ne change jamais l'état
      let created: InstanceType<typeof FakeCtx> | undefined;

      const { result } = renderHook(() =>
        useRecorder({
          store,
          getUserMedia,
          isTypeSupported: (t) => FakeMediaRecorder.isTypeSupported(t),
          createMediaRecorder: (s, o) => new FakeMediaRecorder(s, o) as unknown as MediaRecorder,
          createAudioContext: () => {
            created = new FakeCtx();
            return created as unknown as AudioContext;
          },
        }),
      );

      await act(async () => {
        await result.current.start("fr");
      });
      expect(created?.resume).toHaveBeenCalledTimes(1);

      await act(async () => {
        await result.current.resumeAudioContext();
      });
      expect(created?.resume).toHaveBeenCalledTimes(2);
    });
  });
});

/** Flux dont les pistes passent réellement à `ended`, pour observer le relâchement. */
function liveStream() {
  const stream = createFakeMediaStream();
  const track = stream.getTracks()[0]!;
  return { stream, track };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function recorderOptions(store: ReturnType<typeof createMemoryNoteStore>, getUserMedia: () => Promise<MediaStream>) {
  return {
    store,
    getUserMedia,
    isTypeSupported: (t: string) => FakeMediaRecorder.isTypeSupported(t),
    createMediaRecorder: (s: MediaStream, o: MediaRecorderOptions) =>
      new FakeMediaRecorder(s, o) as unknown as MediaRecorder,
  };
}

async function settle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

describe("quitter l'écran en cours d'enregistrement : le dernier segment survit", () => {
  beforeEach(() => setSupported("audio/webm;codecs=opus"));

  it("le segment en cours est persisté AVEC ses données avant que les pistes soient coupées", async () => {
    const store = createMemoryNoteStore();
    const { stream, track } = liveStream();
    const gate = deferred<void>();
    const append = store.appendSegment.bind(store);
    const appendSpy = vi.spyOn(store, "appendSegment").mockImplementation(async (input) => {
      await gate.promise;
      return append(input);
    });

    const { result, unmount } = renderHook(() =>
      useRecorder(recorderOptions(store, async () => stream)),
    );
    await act(async () => {
      await result.current.start("fr");
    });
    const { noteId, stop } = result.current;

    unmount();
    // Comme l'écran : `stop()` après le nettoyage du hook, puis clôture de la note.
    let stopped = false;
    const stopping = stop().then(() => {
      stopped = true;
    });
    await settle();

    expect(appendSpy).toHaveBeenCalledTimes(1);
    expect(appendSpy.mock.calls[0]![0].blob.size).toBeGreaterThan(0);
    expect(track.readyState).toBe("live"); // écriture encore en cours
    expect(stopped).toBe(false);

    gate.resolve();
    await stopping;
    await settle();

    const segments = await store.listSegments(noteId!);
    expect(segments).toHaveLength(1);
    expect(segments[0]!.blob.size).toBeGreaterThan(0);
    expect(track.readyState).toBe("ended");
  });
});

describe("abandon pendant le démarrage : jamais de micro ouvert sans personne pour l'arrêter", () => {
  beforeEach(() => setSupported("audio/webm;codecs=opus"));

  it("écran quitté pendant la demande d'accès au micro : piste coupée, aucune note, aucun recorder", async () => {
    const store = createMemoryNoteStore();
    const { stream, track } = liveStream();
    const permission = deferred<MediaStream>();
    const { result, unmount } = renderHook(() =>
      useRecorder(recorderOptions(store, () => permission.promise)),
    );

    const starting = result.current.start("fr");
    const rejected = expect(starting).rejects.toBeInstanceOf(RecorderError);
    await settle();
    unmount();
    permission.resolve(stream);
    await rejected;

    expect(track.readyState).toBe("ended");
    expect(await store.listNotes()).toEqual([]);
    expect(FakeMediaRecorder.instances).toHaveLength(0);
  });

  it.each(["createNote", "listSegments"] as const)(
    "écran quitté pendant %s : piste coupée, coquille vide supprimée, aucun recorder",
    async (method) => {
      const store = createMemoryNoteStore();
      const { stream, track } = liveStream();
      const gate = deferred<void>();
      const original = store[method].bind(store) as (arg: never) => Promise<never>;
      const spy = vi.spyOn(store, method).mockImplementationOnce((async (arg: never) => {
        await gate.promise;
        return original(arg);
      }) as never);
      const { result, unmount } = renderHook(() =>
        useRecorder(recorderOptions(store, async () => stream)),
      );

      const starting = result.current.start("fr");
      const rejected = expect(starting).rejects.toBeInstanceOf(RecorderError);
      await settle();
      expect(spy).toHaveBeenCalled();
      unmount();
      gate.resolve();
      await act(async () => {
        await rejected;
      });

      expect(track.readyState).toBe("ended");
      expect(await store.listNotes()).toEqual([]);
      expect(FakeMediaRecorder.instances).toHaveLength(0);
    },
  );

  it("double appui pendant la demande de permission : un seul micro, une seule note", async () => {
    const store = createMemoryNoteStore();
    const first = liveStream();
    const second = liveStream();
    const permissions = [deferred<MediaStream>(), deferred<MediaStream>()];
    let calls = 0;
    const { result, unmount } = renderHook(() =>
      useRecorder(recorderOptions(store, () => permissions[calls++]!.promise)),
    );

    let firstStart!: Promise<void>;
    let secondStart!: Promise<void>;
    await act(async () => {
      firstStart = result.current.start("fr");
      firstStart.catch(() => {});
      secondStart = result.current.start("fr");
    });
    await act(async () => {
      permissions[0]!.resolve(first.stream);
      permissions[1]!.resolve(second.stream);
      await secondStart;
    });

    await expect(firstStart).rejects.toBeInstanceOf(RecorderError);
    expect(first.track.readyState).toBe("ended");
    expect(second.track.readyState).toBe("live");
    expect(await store.listNotes()).toHaveLength(1);
    expect(FakeMediaRecorder.instances).toHaveLength(1);
    unmount();
    await settle();
    expect(second.track.readyState).toBe("ended");
  });
});
