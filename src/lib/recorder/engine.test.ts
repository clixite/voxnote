import { RECORDER_SEGMENT_MS } from "@/types/notes";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createMemoryNoteStore } from "@/lib/store/memory";

import { InvalidRecorderTransitionError } from "./machine";
import { RecorderEngine, type RecorderEngineOptions } from "./engine";
import {
  createFakeMediaStream,
  createFakeNoteStore,
  FakeMediaRecorder,
} from "./test-utils";

async function setup(overrides: Partial<RecorderEngineOptions> = {}) {
  const store = createFakeNoteStore();
  const stream = createFakeMediaStream();
  const note = await store.createNote({ lang: "fr" });
  FakeMediaRecorder.supportedTypes = new Set(["audio/webm;codecs=opus"]);

  const engine = new RecorderEngine({
    store,
    noteId: note.id,
    stream,
    createMediaRecorder: (s, o) => new FakeMediaRecorder(s, o) as unknown as MediaRecorder,
    isTypeSupported: (t) => FakeMediaRecorder.isTypeSupported(t),
    ...overrides,
  });

  return { store, stream, note, engine };
}

describe("RecorderEngine", () => {
  beforeEach(() => {
    FakeMediaRecorder.resetForTests();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("le test du DoD : 30 minutes continues produisent 6 segments numérotés 0 à 5 sans trou", async () => {
    const { store, engine, note } = await setup();
    await engine.start();

    await vi.advanceTimersByTimeAsync(6 * RECORDER_SEGMENT_MS);

    const segments = await store.listSegments(note.id);
    expect(segments).toHaveLength(6);
    expect(segments.map((s) => s.seq)).toEqual([0, 1, 2, 3, 4, 5]);
    for (const segment of segments) {
      expect(segment.durationMs).toBe(RECORDER_SEGMENT_MS);
    }
    expect(engine.getSnapshot().state).toBe("recording");
    expect(engine.getSnapshot().segmentCount).toBe(6);
  });

  it("crée un segment muet en une seule écriture, déjà marqué", async () => {
    const store = createMemoryNoteStore();
    const note = await store.createNote({ lang: "fr" });
    const updateSpy = vi.spyOn(store, "updateSegment");
    const { engine } = await setup({
      store,
      noteId: note.id,
      segmentMs: 1000,
      activity: { begin: () => {}, isSilent: () => true } as unknown as RecorderEngineOptions["activity"],
    });
    await engine.start();
    await vi.advanceTimersByTimeAsync(1000);

    expect((await store.listSegments(note.id))[0]?.silent).toBe(true);
    expect(updateSpy).not.toHaveBeenCalled();
    expect(engine.getSnapshot().silentSegmentCount).toBe(1);
  });

  it("persiste chaque segment AVANT que le cycle suivant ne démarre", async () => {
    const { store, engine } = await setup({ segmentMs: 1000 });
    const appendSpy = vi.spyOn(store, "appendSegment");
    await engine.start();

    await vi.advanceTimersByTimeAsync(1000);
    expect(appendSpy).toHaveBeenCalledTimes(1);
    expect(appendSpy).toHaveBeenNthCalledWith(1, expect.objectContaining({ seq: 0 }));

    await vi.advanceTimersByTimeAsync(1000);
    expect(appendSpy).toHaveBeenCalledTimes(2);
    expect(appendSpy).toHaveBeenNthCalledWith(2, expect.objectContaining({ seq: 1 }));
  });

  it("chaque segment est complet et autonome : mimeType et blob renseignés", async () => {
    const { store, engine, note } = await setup({ segmentMs: 500 });
    await engine.start();
    await vi.advanceTimersByTimeAsync(500);

    const segments = await store.listSegments(note.id);
    expect(segments).toHaveLength(1);
    expect(segments[0]?.mimeType).toBe("audio/webm;codecs=opus");
    expect(segments[0]?.blob).toBeInstanceOf(Blob);
    expect(segments[0]?.blob.size).toBeGreaterThan(0);
  });

  it("pause puis reprise : exclut le temps de pause du calcul de durée, ne perd aucun segment", async () => {
    const { store, engine, note } = await setup({ segmentMs: 5000 });
    await engine.start();

    await vi.advanceTimersByTimeAsync(2000);
    await engine.pause();

    // Une longue pause ne doit jamais faire progresser la durée ni créer de segment.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(engine.getSnapshot().segmentCount).toBe(1);
    expect(engine.getSnapshot().elapsedMs).toBe(2000);

    await engine.resume();
    await vi.advanceTimersByTimeAsync(5000);

    const segments = await store.listSegments(note.id);
    expect(segments.map((s) => s.seq)).toEqual([0, 1]);
    expect(segments[0]?.durationMs).toBe(2000);
    expect(segments[1]?.durationMs).toBe(5000);
    // 2s + 5s de temps actif, la minute de pause n'est pas comptée.
    expect(engine.getSnapshot().elapsedMs).toBe(7000);

    const persistedNote = await store.getNote(note.id);
    expect(persistedNote?.durationMs).toBe(7000);
  });

  it("notifie les abonnés (subscribe) à chaque rotation normale de segment, pas seulement à la pause/l'arrêt/le plafond", async () => {
    const { engine } = await setup({ segmentMs: 1000 });
    const listener = vi.fn();
    engine.subscribe(listener);

    await engine.start();
    listener.mockClear(); // ignore l'émission initiale de start()

    await vi.advanceTimersByTimeAsync(1000);

    expect(listener).toHaveBeenCalled();
    const lastSnapshot = listener.mock.calls.at(-1)?.[0] as { segmentCount: number; state: string };
    expect(lastSnapshot.segmentCount).toBe(1);
    expect(lastSnapshot.state).toBe("recording");
  });

  it("pause() est refusée si l'enregistrement n'est pas en cours, sans corrompre l'état", async () => {
    const { store, engine } = await setup();
    const appendSpy = vi.spyOn(store, "appendSegment");

    await expect(engine.pause()).rejects.toBeInstanceOf(InvalidRecorderTransitionError);
    expect(engine.getSnapshot().state).toBe("idle");
    expect(appendSpy).not.toHaveBeenCalled();

    // L'état n'ayant pas été corrompu, un démarrage normal doit ensuite fonctionner.
    await engine.start();
    expect(engine.getSnapshot().state).toBe("recording");
  });

  it("stop() est refusé depuis idle, sans corrompre l'état", async () => {
    const { engine } = await setup();
    await expect(engine.stop()).rejects.toBeInstanceOf(InvalidRecorderTransitionError);
    expect(engine.getSnapshot().state).toBe("idle");
  });

  it("stop() ferme proprement le segment en cours (durée partielle) et s'arrête", async () => {
    const { store, engine, note } = await setup({ segmentMs: 10_000 });
    await engine.start();
    await vi.advanceTimersByTimeAsync(3000);
    await engine.stop();

    const segments = await store.listSegments(note.id);
    expect(segments).toHaveLength(1);
    expect(segments[0]?.durationMs).toBe(3000);
    expect(engine.getSnapshot().state).toBe("stopped");
  });

  it("plafond de durée : arrêt automatique propre avec message français, sans dépasser le plafond", async () => {
    const { store, engine, note } = await setup({ segmentMs: 5000, maxDurationMs: 12_000 });
    const listener = vi.fn();
    engine.subscribe(listener);

    await engine.start();
    await vi.advanceTimersByTimeAsync(12_000);

    const snapshot = engine.getSnapshot();
    expect(snapshot.state).toBe("stopped");
    expect(snapshot.elapsedMs).toBe(12_000);
    expect(snapshot.error?.code).toBe("max-duration-reached");
    expect(snapshot.error?.message).toMatch(/2 heures/); // message générique du code, indépendant du plafond de test

    const segments = await store.listSegments(note.id);
    expect(segments.map((s) => s.durationMs)).toEqual([5000, 5000, 2000]);
    expect(
      listener.mock.calls.some(([s]) => (s as { error?: { code?: string } }).error?.code === "max-duration-reached"),
    ).toBe(true);
  });

  it("MediaRecorder.isTypeSupported renvoyant faux partout → échec propre, message français, état error", async () => {
    const { store, engine, note } = await setup();
    FakeMediaRecorder.supportedTypes = new Set(); // aucun type supporté, appliqué après setup()

    await expect(engine.start()).rejects.toMatchObject({
      code: "no-supported-mime-type",
      message: expect.stringMatching(/navigateur/i),
    });
    expect(engine.getSnapshot().state).toBe("error");
    expect(await store.listSegments(note.id)).toEqual([]);
  });

  it("une erreur à l'arrêt du MediaRecorder remonte comme RecorderError sans planter le moteur", async () => {
    const { engine } = await setup({ segmentMs: 5000 });
    await engine.start();
    const [recorder] = FakeMediaRecorder.instances;
    if (recorder) recorder.failOnStop = true;

    await expect(engine.stop()).rejects.toMatchObject({ code: "unknown" });
  });

  it("dispose() nettoie le minuteur sans lever, y compris depuis idle", () => {
    const stream = createFakeMediaStream();
    const store = createFakeNoteStore();
    const engine = new RecorderEngine({
      store,
      noteId: "peu-importe",
      stream,
      createMediaRecorder: (s, o) => new FakeMediaRecorder(s, o) as unknown as MediaRecorder,
      isTypeSupported: (t) => FakeMediaRecorder.isTypeSupported(t),
    });
    expect(() => engine.dispose()).not.toThrow();
  });

  it("dispose() persiste en best-effort le segment en cours (résiduel Phase 4 : démontage pendant un enregistrement)", async () => {
    const { store, engine, note } = await setup({ segmentMs: 5000 });
    await engine.start();
    await vi.advanceTimersByTimeAsync(2000); // 2s de segment en cours, jamais fermé normalement

    expect(() => engine.dispose()).not.toThrow();
    // dispose() est synchrone (cleanup de useEffect) : la persistance qu'il
    // déclenche est un fire-and-forget qui se termine sur les microtâches
    // suivantes (arrêt du MediaRecorder puis écriture dans le store).
    await vi.advanceTimersByTimeAsync(0);

    const segments = await store.listSegments(note.id);
    expect(segments).toHaveLength(1);
    expect(segments[0]?.durationMs).toBe(2000);
  });

  it("dispose() ne se résout qu'une fois le segment écrit, et ne laisse démarrer aucun cycle ensuite", async () => {
    const { store, engine, note } = await setup({ segmentMs: 1000 });
    const starting = engine.start();
    await starting;

    await engine.dispose();
    await vi.advanceTimersByTimeAsync(5000);

    expect(await store.listSegments(note.id)).toHaveLength(1);
    expect(FakeMediaRecorder.instances).toHaveLength(1);
    expect(FakeMediaRecorder.instances[0]!.state).toBe("inactive");
  });

  it("dispose() pendant une rotation de segment ne redémarre pas le micro", async () => {
    const { store, engine, note } = await setup({ segmentMs: 1000 });
    await engine.start();
    const append = store.appendSegment.bind(store);
    let disposing: Promise<void> | undefined;
    vi.spyOn(store, "appendSegment").mockImplementation(async (input) => {
      disposing = engine.dispose();
      return append(input);
    });

    await vi.advanceTimersByTimeAsync(1000);
    await disposing;

    expect(await store.listSegments(note.id)).toHaveLength(1);
    expect(FakeMediaRecorder.instances).toHaveLength(1);
  });

  it("recorder déjà inactif de lui-même : attend ses dernières données avant d'assembler le segment", async () => {
    const { store, engine, note } = await setup({ segmentMs: 5000 });
    await engine.start();

    FakeMediaRecorder.instances[0]!.stop(); // arrêt hors du moteur, données pas encore émises
    await engine.stop();

    const [segment] = await store.listSegments(note.id);
    expect(segment!.blob.size).toBeGreaterThan(0);
  });

  describe("reprise d'une note existante (refresh en cours d'enregistrement)", () => {
    it("reprend la numérotation après les segments déjà persistés : le prochain seq est le max existant + 1, pas 0", async () => {
      const { store, engine, note } = await setup({ segmentMs: 1000 });
      // Simule une note déjà enregistrée sur 3 segments (seq 0, 1, 2) avant un refresh.
      for (let seq = 0; seq < 3; seq += 1) {
        await store.appendSegment({
          noteId: note.id,
          seq,
          blob: new Blob([`déjà-persisté-${seq}`]),
          mimeType: "audio/webm;codecs=opus",
          durationMs: 1000,
        });
      }

      // Même noteId qu'à la construction : c'est une reprise, pas une nouvelle note.
      await engine.start();
      expect(engine.getSnapshot().segmentCount).toBe(3);
      expect(engine.getSnapshot().elapsedMs).toBe(3000);

      await vi.advanceTimersByTimeAsync(1000); // ferme le 4e segment de la note

      const segments = await store.listSegments(note.id);
      expect(segments.map((s) => s.seq)).toEqual([0, 1, 2, 3]);
      expect(engine.getSnapshot().segmentCount).toBe(4);
    });

    it("recharge la durée cumulée depuis les segments existants, pas depuis un compteur en mémoire", async () => {
      const { store, engine, note } = await setup({ segmentMs: 1000 });
      await store.appendSegment({
        noteId: note.id,
        seq: 0,
        blob: new Blob(["a"]),
        mimeType: "audio/webm;codecs=opus",
        durationMs: 4000,
      });

      await engine.start();
      expect(engine.getSnapshot().elapsedMs).toBe(4000);

      await vi.advanceTimersByTimeAsync(1000);
      expect(engine.getSnapshot().elapsedMs).toBe(5000);

      const persistedNote = await store.getNote(note.id);
      expect(persistedNote?.durationMs).toBe(5000);
    });

    it("le plafond de durée s'applique au cumul de la note, pas à la seule session en cours", async () => {
      const { store, engine, note } = await setup({ segmentMs: 5000, maxDurationMs: 10_000 });
      await store.appendSegment({
        noteId: note.id,
        seq: 0,
        blob: new Blob(["a"]),
        mimeType: "audio/webm;codecs=opus",
        durationMs: 9000,
      });

      await engine.start();
      // Il ne reste que 1000 ms de budget avant le plafond de 10 000 ms.
      await vi.advanceTimersByTimeAsync(1000);

      const snapshot = engine.getSnapshot();
      expect(snapshot.state).toBe("stopped");
      expect(snapshot.error?.code).toBe("max-duration-reached");
      expect(snapshot.elapsedMs).toBe(10_000);
      expect((await store.listSegments(note.id)).map((s) => s.durationMs)).toEqual([9000, 1000]);
    });

    it("reprendre une note inexistante échoue proprement avec un message français, jamais une InvalidRecorderTransitionError", async () => {
      FakeMediaRecorder.supportedTypes = new Set(["audio/webm;codecs=opus"]);
      const store = createFakeNoteStore();
      const stream = createFakeMediaStream();
      const engine = new RecorderEngine({
        store,
        noteId: "note-jamais-creee",
        stream,
        createMediaRecorder: (s, o) => new FakeMediaRecorder(s, o) as unknown as MediaRecorder,
        isTypeSupported: (t) => FakeMediaRecorder.isTypeSupported(t),
      });

      await expect(engine.start()).rejects.toMatchObject({
        code: "note-not-found",
        message: expect.stringMatching(/n'existe plus/),
      });
      expect(engine.getSnapshot().state).toBe("error");

      // Un second essai sur la même note absente doit rester une RecorderError
      // propre (l'auto-boucle error→ERROR de la machine sert précisément ça).
      await expect(engine.start()).rejects.toMatchObject({ code: "note-not-found" });
      expect(engine.getSnapshot().state).toBe("error");
    });
  });

  describe("B1 (BLOQUANT revue d'architecture) : un échec d'écriture ne tue plus l'enregistrement en silence", () => {
    it("sonde de la revue : échec permanent au 3e segment sur 10 cycles possibles → error propre, pas de 'recording' fantôme", async () => {
      const { store, engine, note } = await setup({ segmentMs: 1000 });
      const original = store.appendSegment.bind(store);
      const appendSpy = vi.spyOn(store, "appendSegment").mockImplementation(async (input) => {
        if (input.seq === 2) {
          throw new Error("QuotaExceededError (simulé)");
        }
        return original(input);
      });
      const listener = vi.fn();
      engine.subscribe(listener);

      await engine.start();
      // 10 cycles seraient possibles à ce rythme ; le 3e (seq 2) échoue en
      // permanence. Avant B1 : plus aucun MediaRecorder recréé après ça,
      // `state` restait "recording", `lastError` restait `undefined`, aucun
      // `emit()` — exactement la sonde de la revue.
      await vi.advanceTimersByTimeAsync(10 * 1000);

      const segments = await store.listSegments(note.id);
      expect(segments.map((s) => s.seq)).toEqual([0, 1]);

      // 1 essai + 2 reprises pour le seul segment en échec, jamais de
      // troisième segment tenté après (avant B1 : le cycle suivant démarrait
      // quand même, silencieusement, sans jamais persister).
      expect(appendSpy.mock.calls.filter((c) => c[0].seq === 2)).toHaveLength(3);
      expect(appendSpy.mock.calls.filter((c) => c[0].seq === 3)).toHaveLength(0);

      // Le blob capté est le MÊME objet à chaque tentative : jamais jeté ni
      // recréé pendant les reprises (garde le blob en mémoire, comme demandé).
      const blobsForSeq2 = appendSpy.mock.calls
        .filter((c) => c[0].seq === 2)
        .map((c) => c[0].blob);
      expect(blobsForSeq2.every((b) => b === blobsForSeq2[0])).toBe(true);

      const snapshot = engine.getSnapshot();
      expect(snapshot.state).toBe("error"); // avant B1 : restait "recording"
      expect(snapshot.error?.code).toBe("storage-full");
      expect(snapshot.error?.message).toMatch(/plein/);
      expect(snapshot.error?.message).not.toMatch(/QuotaExceededError/); // jamais le détail technique
      // Le compteur ne défile plus : accumulatedMs (segments 0 et 1 = 2000 ms)
      // et rien de plus, malgré les 10 s écoulées côté horloge (avant B1 :
      // c'est précisément ce qui continuait à défiler côté UI).
      expect(snapshot.elapsedMs).toBe(2000);
      expect(
        listener.mock.calls.some(([s]) => (s as { state: string }).state === "error"),
      ).toBe(true); // avant B1 : aucun emit() n'était jamais déclenché sur ce chemin
    });

    it("un échec transitoire (2 échecs puis succès) est absorbé par les reprises : le segment finit par être persisté", async () => {
      const { store, engine, note } = await setup({ segmentMs: 1000 });
      const original = store.appendSegment.bind(store);
      let attemptsForSeq0 = 0;
      vi.spyOn(store, "appendSegment").mockImplementation(async (input) => {
        if (input.seq === 0) {
          attemptsForSeq0 += 1;
          if (attemptsForSeq0 < 3) throw new Error("erreur transitoire simulée");
        }
        return original(input);
      });

      await engine.start();
      await vi.advanceTimersByTimeAsync(1000);

      expect(attemptsForSeq0).toBe(3); // 2 échecs + 1 succès, dans la limite des tentatives
      const segments = await store.listSegments(note.id);
      expect(segments.map((s) => s.seq)).toEqual([0]);
      expect(engine.getSnapshot().state).toBe("recording"); // pas d'erreur visible : l'enregistrement continue
      expect(engine.getSnapshot().error).toBeUndefined();
    });
  });

  describe("discrimination des erreurs du NoteStore : ne retente que ce qui a une chance de réussir", () => {
    it("DuplicateSegmentSeqError (deux onglets sur la même note) échoue IMMÉDIATEMENT, sans retenter, avec le bon code", async () => {
      const { store, engine, note } = await setup({ segmentMs: 1000 });
      const appendSpy = vi.spyOn(store, "appendSegment").mockImplementation(async () => {
        const err = new Error(`Un segment porte déjà le seq 0 pour la note ${note.id}`);
        err.name = "DuplicateSegmentSeqError";
        throw err;
      });
      const listener = vi.fn();
      engine.subscribe(listener);

      await engine.start();
      await vi.advanceTimersByTimeAsync(1000);

      // Avant la correction : cette erreur était traitée comme n'importe
      // quelle autre panne de stockage, retentée 3 fois, puis annoncée comme
      // "storage-full" — faux (le même seq revioleraLa contrainte à chaque
      // tentative, retenter est inutile) et inactionnable pour l'utilisateur.
      expect(appendSpy).toHaveBeenCalledTimes(1);

      const snapshot = engine.getSnapshot();
      expect(snapshot.state).toBe("error");
      expect(snapshot.error?.code).toBe("duplicate-segment");
      expect(snapshot.error?.code).not.toBe("storage-full");
      expect(snapshot.error?.message).toMatch(/autre onglet/);
      expect(snapshot.error?.message).not.toMatch(/stockage|plein/i);
      expect(
        listener.mock.calls.some(([s]) => (s as { state: string }).state === "error"),
      ).toBe(true);
      expect(await store.listSegments(note.id)).toEqual([]);
    });

    it("NoteNotFoundError (note supprimée en cours d'enregistrement) échoue IMMÉDIATEMENT, sans retenter", async () => {
      const { store, engine, note } = await setup({ segmentMs: 1000 });
      const appendSpy = vi.spyOn(store, "appendSegment").mockImplementation(async () => {
        const err = new Error(`Note introuvable : ${note.id}`);
        err.name = "NoteNotFoundError";
        throw err;
      });

      await engine.start();
      await vi.advanceTimersByTimeAsync(1000);

      expect(appendSpy).toHaveBeenCalledTimes(1); // pas 3 : réessayer ne fera pas revenir la note
      const snapshot = engine.getSnapshot();
      expect(snapshot.state).toBe("error");
      expect(snapshot.error?.code).toBe("note-not-found");
      expect(snapshot.error?.code).not.toBe("storage-full");
    });

    it("une erreur SANS nom reconnu (quota, base bloquée...) continue de retenter comme avant (pas de régression sur B1)", async () => {
      const { store, engine } = await setup({ segmentMs: 1000 });
      const appendSpy = vi
        .spyOn(store, "appendSegment")
        .mockRejectedValue(new Error("QuotaExceededError simulé"));

      await engine.start();
      await vi.advanceTimersByTimeAsync(1000);

      expect(appendSpy).toHaveBeenCalledTimes(3); // 1 essai + 2 reprises, comme avant
      expect(engine.getSnapshot().error?.code).toBe("storage-full");
    });
  });

  describe("B3 (BLOQUANT revue d'architecture) : pause()/stop() ne mutent l'état qu'après persistance réussie", () => {
    it("pause() : un échec de persistance bascule en error, jamais en 'paused' silencieux", async () => {
      const { store, engine, note } = await setup({ segmentMs: 5000 });
      vi.spyOn(store, "appendSegment").mockRejectedValue(new Error("échec simulé"));
      const listener = vi.fn();
      engine.subscribe(listener);

      await engine.start();
      await vi.advanceTimersByTimeAsync(2000);

      await expect(engine.pause()).rejects.toMatchObject({ code: "storage-full" });
      // Avant B3 : `this.state = transition(this.state, "PAUSE")` s'appliquait
      // AVANT closeCurrentSegment() — un échec ici laissait le moteur en
      // "paused" avec le segment perdu, sans que personne ne le sache.
      expect(engine.getSnapshot().state).toBe("error");
      expect(await store.listSegments(note.id)).toEqual([]);
      expect(
        listener.mock.calls.some(([s]) => (s as { state: string }).state === "error"),
      ).toBe(true);
    });

    it("stop() : un échec de persistance bascule en error, jamais en 'stopped' (état terminal) silencieux", async () => {
      const { store, engine, note } = await setup({ segmentMs: 5000 });
      vi.spyOn(store, "appendSegment").mockRejectedValue(new Error("échec simulé"));

      await engine.start();
      await vi.advanceTimersByTimeAsync(2000);

      await expect(engine.stop()).rejects.toMatchObject({ code: "storage-full" });
      // Avant B3 : le moteur se retrouvait en "stopped" (état terminal) sans
      // notification — seul un rechargement de page s'en sortait, et le
      // second appui sur "Arrêter" levait une InvalidRecorderTransitionError
      // avalée en silence.
      expect(engine.getSnapshot().state).toBe("error");
      expect(await store.listSegments(note.id)).toEqual([]);

      // Depuis "error", seul START est valide : un second stop() doit être
      // refusé EXPLICITEMENT (transition invalide propagée), jamais avalé.
      await expect(engine.stop()).rejects.toBeInstanceOf(InvalidRecorderTransitionError);
    });
  });

  describe("C1 : plus aucun timeslice interne (docs/ARCHITECTURE.md corrigé)", () => {
    it("chaque MediaRecorder est démarré SANS argument : jamais de timeslice passé à start()", async () => {
      const { engine } = await setup({ segmentMs: 1000 });
      await engine.start();
      await vi.advanceTimersByTimeAsync(3000); // 3 rotations
      await engine.stop();

      expect(FakeMediaRecorder.instances.length).toBeGreaterThanOrEqual(4);
      for (const instance of FakeMediaRecorder.instances) {
        expect(instance.startCalls).toEqual([undefined]);
      }
    });
  });

  describe("C4 : garde de régression sur la décision structurante (redémarrer le MediaRecorder, pas de timeslice de segmentation)", () => {
    it("N segments ⇒ N instances de MediaRecorder, chacune démarrée puis arrêtée exactement une fois", async () => {
      const { engine, store, note } = await setup({ segmentMs: 1000 });
      await engine.start();
      await vi.advanceTimersByTimeAsync(3000); // 3 segments complets via rotation
      await engine.stop(); // + 1 segment partiel final

      const segments = await store.listSegments(note.id);
      expect(segments).toHaveLength(4);

      // La garde la moins chère du projet (demandée par la revue) : si un
      // refactor futur revenait à `MediaRecorder.start(segmentMs)` (un seul
      // enregistreur, un timeslice long au lieu de N redémarrages), ce test
      // rougirait immédiatement — un seul MediaRecorder serait créé au lieu
      // de N, et Safari produirait des morceaux illisibles isolément.
      expect(FakeMediaRecorder.instances).toHaveLength(4);
      for (const instance of FakeMediaRecorder.instances) {
        expect(instance.startCalls).toHaveLength(1);
        expect(instance.stopCallCount).toBe(1);
      }
    });
  });
});
