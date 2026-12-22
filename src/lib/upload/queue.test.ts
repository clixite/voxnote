import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HEARTBEAT_INTERVAL_MS, STALE_THRESHOLD_MS } from "@/components/activeRecordingMarker";
import { createMemoryNoteStore } from "@/lib/store/memory";
import type { NoteStore } from "@/types/notes";

import { DEFAULT_BASE_DELAY_MS } from "./backoff";
import { ApiRequestError } from "./errors";
import { computeNoteProgress } from "./noteRollup";
import {
  ABANDONED_ATTEMPTS,
  collectQueueItems,
  isSegmentClaimAvailable,
  SILENT_PROVIDER,
  UploadQueue,
  type QueueSegmentContext,
  type TranscribeSegmentFn,
  type UploadSegmentFn,
} from "./queue";

/** Laisse s'écouler un nombre généreux de tours de micro-tâches, sans dépendre des timers factices. */
async function flushMicrotasks(turns = 30): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

async function firstSegment(store: NoteStore, noteId: string) {
  const segments = await store.listSegments(noteId);
  const segment = segments[0];
  if (!segment) throw new Error("segment attendu introuvable dans le store de test");
  return segment;
}

async function makeProcessingNote(store: NoteStore) {
  const note = await store.createNote({ lang: "fr" });
  // La file ne touche jamais une note encore "recording" (voir queue.ts) :
  // les tests simulent un enregistrement déjà arrêté, comme le ferait
  // RecorderScreen à la fin d'une session.
  await store.updateNote(note.id, { status: "processing" });
  return note;
}

/**
 * Store dont l'écriture du statut "error" échoue systématiquement (panne de
 * stockage en écrivant l'échec lui-même — voir B1) ; tout le reste se
 * comporte comme le store en mémoire normal.
 */
function createStoreWithFailingErrorWrite(base: NoteStore): NoteStore {
  return {
    ...base,
    async updateSegment(id, patch) {
      if (patch.status === "error") {
        throw new Error("panne de stockage simulée : écriture du statut d'erreur");
      }
      return base.updateSegment(id, patch);
    },
  };
}

function immediateUpload(prefix = "https://blob.example"): UploadSegmentFn {
  return vi.fn(async (ctx: QueueSegmentContext) => `${prefix}/${ctx.noteId}/${ctx.seq}`);
}

function immediateTranscribe(textFor: (ctx: QueueSegmentContext) => string = (ctx) => `texte ${ctx.seq}`): TranscribeSegmentFn {
  return vi.fn(async (ctx) => ({ text: textFor(ctx), provider: "groq" }));
}

describe("collectQueueItems", () => {
  it("reprend les segments error/local/uploading (listPendingSegments) ET les uploaded/transcribing", async () => {
    const store = createMemoryNoteStore();
    const note = await makeProcessingNote(store);
    const local = await store.appendSegment({
      noteId: note.id,
      seq: 0,
      blob: new Blob(["a"]),
      mimeType: "audio/webm",
      durationMs: 1000,
    });
    const uploaded = await store.appendSegment({
      noteId: note.id,
      seq: 1,
      blob: new Blob(["b"]),
      mimeType: "audio/webm",
      durationMs: 1000,
    });
    await store.updateSegment(uploaded.id, {
      status: "uploaded",
      blobUrl: "https://blob.example/x/1",
    });
    const done = await store.appendSegment({
      noteId: note.id,
      seq: 2,
      blob: new Blob(["c"]),
      mimeType: "audio/webm",
      durationMs: 1000,
    });
    await store.updateSegment(done.id, { status: "done" });

    const items = await collectQueueItems(store);
    const ids = items.map((i) => i.segmentId).sort();
    expect(ids).toEqual([local.id, uploaded.id].sort());
    const uploadedItem = items.find((i) => i.segmentId === uploaded.id);
    expect(uploadedItem?.blobUrl).toBe("https://blob.example/x/1");
    expect(uploadedItem?.lang).toBe("fr");
  });

  it("ignore un segment dont la note a été supprimée entre-temps", async () => {
    const store = createMemoryNoteStore();
    const note = await makeProcessingNote(store);
    await store.appendSegment({
      noteId: note.id,
      seq: 0,
      blob: new Blob(["a"]),
      mimeType: "audio/webm",
      durationMs: 1000,
    });
    await store.deleteNote(note.id);

    const items = await collectQueueItems(store);
    expect(items).toEqual([]);
  });
});

describe("UploadQueue", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("chaîne complète d'un segment : local -> uploading -> uploaded -> transcribing -> done, transcript persisté", async () => {
    const store = createMemoryNoteStore();
    const note = await makeProcessingNote(store);
    await store.appendSegment({
      noteId: note.id,
      seq: 0,
      blob: new Blob(["audio"]),
      mimeType: "audio/webm",
      durationMs: 5000,
    });

    const uploadSegment = immediateUpload();
    const transcribeSegment = immediateTranscribe(() => "Bonjour tout le monde.");

    const queue = new UploadQueue({ store, uploadSegment, transcribeSegment, isOnline: () => true });
    await queue.start();

    const updated = await store.getNote(note.id).then((n) => n!);
    const seg = await firstSegment(store, note.id);

    expect(seg.status).toBe("done");
    expect(seg.blobUrl).toBe(`https://blob.example/${note.id}/0`);
    expect(seg.attempts).toBe(1);
    expect(seg.error).toBeUndefined();

    const transcripts = await store.listTranscripts(note.id);
    expect(transcripts).toEqual([
      expect.objectContaining({ noteId: note.id, seq: 0, text: "Bonjour tout le monde.", provider: "groq" }),
    ]);

    expect(updated.status).toBe("done");
    expect(updated.text).toBe("Bonjour tout le monde.");
    expect(uploadSegment).toHaveBeenCalledTimes(1);
    expect(transcribeSegment).toHaveBeenCalledTimes(1);
  });

  it("ne touche jamais le statut d'une note encore en cours d'enregistrement", async () => {
    const store = createMemoryNoteStore();
    const note = await store.createNote({ lang: "fr" }); // status "recording", jamais basculée en "processing" ici
    await store.appendSegment({
      noteId: note.id,
      seq: 0,
      blob: new Blob(["audio"]),
      mimeType: "audio/webm",
      durationMs: 5000,
    });

    const queue = new UploadQueue({
      store,
      uploadSegment: immediateUpload(),
      transcribeSegment: immediateTranscribe(),
      isOnline: () => true,
    });
    await queue.start();

    const seg = await firstSegment(store, note.id);
    expect(seg.status).toBe("done"); // le segment, lui, progresse normalement

    const stillRecording = await store.getNote(note.id).then((n) => n!);
    expect(stillRecording.status).toBe("recording"); // la note, non : ce n'est pas à la file de décider
    expect(stillRecording.text).toBeUndefined();
  });

  it("échec réseau (retryable) puis reprise réussie, avec backoff", async () => {
    const store = createMemoryNoteStore();
    const note = await makeProcessingNote(store);
    await store.appendSegment({
      noteId: note.id,
      seq: 0,
      blob: new Blob(["audio"]),
      mimeType: "audio/webm",
      durationMs: 5000,
    });

    let call = 0;
    const uploadSegment: UploadSegmentFn = vi.fn(async (ctx) => {
      call += 1;
      if (call === 1) throw new TypeError("Failed to fetch");
      return `https://blob.example/${ctx.noteId}/${ctx.seq}`;
    });
    const transcribeSegment = immediateTranscribe();

    const queue = new UploadQueue({ store, uploadSegment, transcribeSegment, isOnline: () => true });
    await queue.start();

    let seg = await firstSegment(store, note.id);
    expect(seg.status).toBe("error");
    expect(seg.error).toMatch(/connexion/i);
    expect(uploadSegment).toHaveBeenCalledTimes(1);

    // Rien ne se passe avant l'expiration du backoff : pas de nouvelle tentative précoce.
    await vi.advanceTimersByTimeAsync(DEFAULT_BASE_DELAY_MS - 100);
    expect(uploadSegment).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(200);

    seg = await firstSegment(store, note.id);
    expect(seg.status).toBe("done");
    expect(uploadSegment).toHaveBeenCalledTimes(2);
    expect(seg.attempts).toBe(2);
  });

  it("erreur retryable: false → arrêt immédiat, aucun réessai même après une longue attente", async () => {
    const store = createMemoryNoteStore();
    const note = await makeProcessingNote(store);
    await store.appendSegment({
      noteId: note.id,
      seq: 0,
      blob: new Blob(["audio"]),
      mimeType: "audio/webm",
      durationMs: 5000,
    });

    const uploadSegment = immediateUpload();
    const transcribeSegment: TranscribeSegmentFn = vi.fn(async () => {
      throw new ApiRequestError({
        error: "AUDIO_UNREADABLE",
        message: "Ce passage audio est illisible.",
        retryable: false,
      });
    });

    const queue = new UploadQueue({ store, uploadSegment, transcribeSegment, isOnline: () => true });
    await queue.start();

    const seg = await firstSegment(store, note.id);
    expect(seg.status).toBe("error");
    expect(seg.error).toBe("Ce passage audio est illisible.");
    expect(transcribeSegment).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    expect(transcribeSegment).toHaveBeenCalledTimes(1);

    const note2 = await store.getNote(note.id).then((n) => n!);
    expect(note2.status).toBe("error");
  });

  it("segment déjà uploadé qui échoue à la transcription n'est jamais ré-uploadé", async () => {
    const store = createMemoryNoteStore();
    const note = await makeProcessingNote(store);
    const seg0 = await store.appendSegment({
      noteId: note.id,
      seq: 0,
      blob: new Blob(["audio"]),
      mimeType: "audio/webm",
      durationMs: 5000,
    });
    await store.updateSegment(seg0.id, {
      status: "uploaded",
      blobUrl: "https://blob.example/deja-la/0",
    });

    const uploadSegment = immediateUpload();
    let transcribeCalls = 0;
    const transcribeSegment: TranscribeSegmentFn = vi.fn(async () => {
      transcribeCalls += 1;
      if (transcribeCalls === 1) throw new TypeError("Failed to fetch");
      return { text: "reprise réussie", provider: "groq" };
    });

    const queue = new UploadQueue({ store, uploadSegment, transcribeSegment, isOnline: () => true });
    await queue.start();
    await vi.advanceTimersByTimeAsync(DEFAULT_BASE_DELAY_MS + 500);

    const seg = await firstSegment(store, note.id);
    expect(seg.status).toBe("done");
    expect(seg.blobUrl).toBe("https://blob.example/deja-la/0");
    expect(uploadSegment).not.toHaveBeenCalled();
    expect(transcribeSegment).toHaveBeenCalledTimes(2);
  });

  it("reprise après refresh : une nouvelle file reconstruit tout depuis le NoteStore", async () => {
    const store = createMemoryNoteStore();
    const note = await makeProcessingNote(store);
    // Segment laissé "uploading" par un onglet mort avant la fin de l'upload
    // (voir pending.ts) : aucun blobUrl, doit reprendre l'upload depuis zéro.
    const interrupted = await store.appendSegment({
      noteId: note.id,
      seq: 0,
      blob: new Blob(["audio"]),
      mimeType: "audio/webm",
      durationMs: 5000,
    });
    await store.updateSegment(interrupted.id, { status: "uploading" });

    // Une première "session" (jamais démarrée) n'a donc rien pu faire : on
    // simule directement le refresh en créant une queue toute neuve.
    const uploadSegment = immediateUpload();
    const transcribeSegment = immediateTranscribe();
    const queue = new UploadQueue({ store, uploadSegment, transcribeSegment, isOnline: () => true });
    await queue.start();

    const seg = await firstSegment(store, note.id);
    expect(seg.status).toBe("done");
    expect(uploadSegment).toHaveBeenCalledTimes(1);
  });

  it("concurrence bornée : jamais plus de `concurrency` segments en vol simultanément", async () => {
    const store = createMemoryNoteStore();
    const note = await makeProcessingNote(store);
    for (let seq = 0; seq < 5; seq += 1) {
      await store.appendSegment({
        noteId: note.id,
        seq,
        blob: new Blob([`audio-${seq}`]),
        mimeType: "audio/webm",
        durationMs: 1000,
      });
    }

    let active = 0;
    let maxActive = 0;
    const uploadSegment: UploadSegmentFn = vi.fn(async (ctx) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await Promise.resolve();
      await Promise.resolve();
      active -= 1;
      return `https://blob.example/${ctx.noteId}/${ctx.seq}`;
    });
    const transcribeSegment = immediateTranscribe();

    const queue = new UploadQueue({
      store,
      uploadSegment,
      transcribeSegment,
      concurrency: 2,
      isOnline: () => true,
    });
    await queue.start();

    expect(maxActive).toBeLessThanOrEqual(2);
    expect(maxActive).toBeGreaterThan(1); // preuve qu'il y a bien eu du parallélisme, pas juste du séquentiel
    expect(uploadSegment).toHaveBeenCalledTimes(5);

    const segments = await store.listSegments(note.id);
    expect(segments.every((s) => s.status === "done")).toBe(true);
  });

  it("assemble le transcript par seq, même si les réponses de transcription arrivent dans le désordre", async () => {
    const store = createMemoryNoteStore();
    const note = await makeProcessingNote(store);
    for (let seq = 0; seq < 3; seq += 1) {
      await store.appendSegment({
        noteId: note.id,
        seq,
        blob: new Blob([`audio-${seq}`]),
        mimeType: "audio/webm",
        durationMs: 1000,
      });
    }

    const uploadSegment = immediateUpload();
    // Le segment 2 répond avant le 0 et le 1 : l'assemblage ne doit pas s'en soucier.
    const delayBySeq = [30, 20, 5];
    const transcribeSegment: TranscribeSegmentFn = vi.fn(async (ctx) => {
      await new Promise((resolve) => setTimeout(resolve, delayBySeq[ctx.seq]));
      return { text: `Segment ${ctx.seq}.`, provider: "groq" };
    });

    const queue = new UploadQueue({
      store,
      uploadSegment,
      transcribeSegment,
      concurrency: 3,
      isOnline: () => true,
    });
    const started = queue.start();
    await vi.advanceTimersByTimeAsync(50);
    await started;

    const finalNote = await store.getNote(note.id).then((n) => n!);
    expect(finalNote.text).toBe("Segment 0.\n\nSegment 1.\n\nSegment 2.");
    expect(finalNote.status).toBe("done");
  });

  it("hors-ligne : ne tente rien, mais le nombre de segments en attente reste visible", async () => {
    const store = createMemoryNoteStore();
    const note = await makeProcessingNote(store);
    await store.appendSegment({
      noteId: note.id,
      seq: 0,
      blob: new Blob(["audio"]),
      mimeType: "audio/webm",
      durationMs: 1000,
    });

    const uploadSegment = immediateUpload();
    const transcribeSegment = immediateTranscribe();
    const queue = new UploadQueue({ store, uploadSegment, transcribeSegment, isOnline: () => false });
    await queue.start();

    expect(uploadSegment).not.toHaveBeenCalled();
    expect(queue.getSnapshot().globalStatus).toBe("offline");
    expect(queue.getSnapshot().pendingCount).toBe(1);

    const seg = await firstSegment(store, note.id);
    expect(seg.status).toBe("local");
  });

  it("erreur ambiguë : réessayée un nombre plafonné de fois puis arrêtée, jamais indéfiniment", async () => {
    const store = createMemoryNoteStore();
    const note = await makeProcessingNote(store);
    await store.appendSegment({
      noteId: note.id,
      seq: 0,
      blob: new Blob(["audio"]),
      mimeType: "audio/webm",
      durationMs: 1000,
    });

    // Ni ApiRequestError ni TypeError réseau : lacune de contrat (voir errors.ts),
    // classée "ambiguous" — réessayée, mais pas indéfiniment.
    const uploadSegment: UploadSegmentFn = vi.fn(async () => {
      throw new Error("Failed to retrieve the client token");
    });
    const transcribeSegment = immediateTranscribe();

    const queue = new UploadQueue({
      store,
      uploadSegment,
      transcribeSegment,
      isOnline: () => true,
      maxAmbiguousAttempts: 2,
      baseDelayMs: 10,
      maxDelayMs: 40,
    });
    await queue.start();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(uploadSegment).toHaveBeenCalledTimes(3); // 1 essai + 2 réessais plafonnés
    const seg = await firstSegment(store, note.id);
    expect(seg.status).toBe("error");
    expect(seg.error).toMatch(/Réessayer/);

    // Un réessai manuel redonne un budget frais et retente immédiatement.
    await queue.retrySegment(seg.id);
    expect(uploadSegment).toHaveBeenCalledTimes(4);
  });

  it("B1 : une écriture du statut d'erreur qui échoue ne doit jamais transformer un échec en boucle serrée", async () => {
    const store = createStoreWithFailingErrorWrite(createMemoryNoteStore());
    const note = await makeProcessingNote(store);
    await store.appendSegment({
      noteId: note.id,
      seq: 0,
      blob: new Blob(["audio"]),
      mimeType: "audio/webm",
      durationMs: 1000,
    });

    // Erreur "ambiguous" (ni ApiRequestError ni TypeError réseau) : sans la
    // protection, l'échec de l'écriture du statut "error" ci-dessous laissait
    // `retryState` sans entrée, donc le segment repartait "prêt maintenant"
    // à chaque tick — une boucle microtâche pure, sans le moindre
    // `setTimeout` pour la freiner.
    const uploadSegment: UploadSegmentFn = vi.fn(async () => {
      throw new Error("échec ambigu simulé");
    });
    const transcribeSegment = immediateTranscribe();

    const queue = new UploadQueue({
      store,
      uploadSegment,
      transcribeSegment,
      isOnline: () => true,
      maxAmbiguousAttempts: 2,
      baseDelayMs: 10,
      maxDelayMs: 40,
    });

    await queue.start();
    await vi.advanceTimersByTimeAsync(10_000);

    // C'est le COMPTEUR d'appels qui révèle la boucle, pas l'état final :
    // sans le correctif, ce test observait des centaines d'appels en
    // quelques millisecondes de temps réel (voire un worker gelé, la boucle
    // affamant la file de macrotâches). Avec le correctif, le plafond
    // "ambiguous" s'applique à l'identique du cas où l'écriture réussit.
    expect(uploadSegment).toHaveBeenCalledTimes(3); // 1 essai + 2 réessais plafonnés

    // L'écriture du statut a échoué à chaque tentative : le segment reste
    // visible tel qu'avant le dernier échec dans le store (pas de perte de
    // statut fantôme), mais la file, elle, s'est bien arrêtée pour de bon.
    const seg = await firstSegment(store, note.id);
    expect(seg.status).toBe("uploading");
  });

  describe("B2 — réservation de segment par onglet", () => {
    it("deux files sur le même store ne traitent pas le même segment (sonde de la revue)", async () => {
      const store = createMemoryNoteStore();
      const note = await makeProcessingNote(store);
      const segment = await store.appendSegment({
        noteId: note.id,
        seq: 0,
        blob: new Blob(["audio"]),
        mimeType: "audio/webm",
        durationMs: 1000,
      });

      const transcriptions: string[] = [];
      let releaseUploadA: (() => void) | undefined;
      const uploadA: UploadSegmentFn = vi.fn(async (ctx) => {
        await new Promise<void>((resolve) => {
          releaseUploadA = resolve;
        });
        return `https://blob.example/${ctx.noteId}/${ctx.seq}`;
      });
      const transcribeA: TranscribeSegmentFn = vi.fn(async (ctx) => {
        transcriptions.push(`A:${ctx.segmentId}`);
        return { text: "texte A", provider: "groq" };
      });

      const uploadB = immediateUpload();
      const transcribeB: TranscribeSegmentFn = vi.fn(async (ctx) => {
        transcriptions.push(`B:${ctx.segmentId}`);
        return { text: "texte B", provider: "groq" };
      });

      const queueA = new UploadQueue({
        store,
        uploadSegment: uploadA,
        transcribeSegment: transcribeA,
        isOnline: () => true,
        tabId: "tab-a",
      });
      const queueB = new UploadQueue({
        store,
        uploadSegment: uploadB,
        transcribeSegment: transcribeB,
        isOnline: () => true,
        tabId: "tab-b",
      });

      const startA = queueA.start();
      // Laisse A poser sa réservation et entrer dans l'upload (bloqué sur
      // `releaseUploadA`) avant que B ne sonde le store à son tour — c'est
      // le scénario réaliste (un onglet déjà au travail, l'autre sondant
      // plus tard sur son propre minuteur), pas une course de micro-tâches.
      await flushMicrotasks();

      await queueB.start();

      expect(uploadB).not.toHaveBeenCalled();
      expect(transcribeB).not.toHaveBeenCalled();

      releaseUploadA?.();
      await startA;

      // Sonde de la revue : ['A:segId', 'B:segId'] attendu -> une seule entrée.
      expect(transcriptions).toEqual([`A:${segment.id}`]);
      const seg = await firstSegment(store, note.id);
      expect(seg.status).toBe("done");
    });

    it("une réservation périmée est reprise : un onglet mort ne bloque jamais un segment pour de bon", async () => {
      const store = createMemoryNoteStore();
      const note = await makeProcessingNote(store);
      const segment = await store.appendSegment({
        noteId: note.id,
        seq: 0,
        blob: new Blob(["audio"]),
        mimeType: "audio/webm",
        durationMs: 1000,
      });
      // Réservation laissée par un onglet mort avant la fin de l'upload,
      // horodatée très loin dans le passé : périmée quel que soit l'instant
      // présent du test.
      await store.updateSegment(segment.id, {
        status: "uploading",
        claimedBy: "tab-dead",
        claimedAt: 0,
      });

      const uploadSegment = immediateUpload();
      const transcribeSegment = immediateTranscribe();
      const queue = new UploadQueue({
        store,
        uploadSegment,
        transcribeSegment,
        isOnline: () => true,
        tabId: "tab-alive",
      });
      await queue.start();

      expect(uploadSegment).toHaveBeenCalledTimes(1);
      const seg = await firstSegment(store, note.id);
      expect(seg.status).toBe("done");
    });

    it("une réservation fraîche d'un autre onglet est ignorée", async () => {
      const store = createMemoryNoteStore();
      const note = await makeProcessingNote(store);
      const segment = await store.appendSegment({
        noteId: note.id,
        seq: 0,
        blob: new Blob(["audio"]),
        mimeType: "audio/webm",
        durationMs: 1000,
      });
      await store.updateSegment(segment.id, {
        status: "uploading",
        claimedBy: "tab-other",
        claimedAt: Date.now(),
      });

      const uploadSegment = immediateUpload();
      const transcribeSegment = immediateTranscribe();
      const queue = new UploadQueue({
        store,
        uploadSegment,
        transcribeSegment,
        isOnline: () => true,
        tabId: "tab-me",
      });
      await queue.start();

      expect(uploadSegment).not.toHaveBeenCalled();
      const seg = await firstSegment(store, note.id);
      expect(seg.status).toBe("uploading");
      expect(seg.claimedBy).toBe("tab-other");

      // Le compteur ne doit JAMAIS mentir (revue) : un segment réservé
      // ailleurs est en attente, pas terminé — badge "Terminé" à tort sinon.
      const snapshot = queue.getSnapshot();
      expect(snapshot.pendingCount).toBe(1);
      expect(snapshot.globalStatus).not.toBe("idle");
      expect(snapshot.globalStatus).toBe("syncing");
    });

    it("un segment réservé par un autre onglet compte comme en attente, jamais comme terminé, même seul dans la note", async () => {
      const store = createMemoryNoteStore();
      const note = await makeProcessingNote(store);
      await store.appendSegment({
        noteId: note.id,
        seq: 0,
        blob: new Blob(["audio"]),
        mimeType: "audio/webm",
        durationMs: 1000,
      });
      await store.appendSegment({
        noteId: note.id,
        seq: 1,
        blob: new Blob(["audio-2"]),
        mimeType: "audio/webm",
        durationMs: 1000,
      });
      const segments = await store.listSegments(note.id);
      for (const segment of segments) {
        await store.updateSegment(segment.id, {
          status: "uploading",
          claimedBy: "tab-other",
          claimedAt: Date.now(),
        });
      }

      const queue = new UploadQueue({
        store,
        uploadSegment: immediateUpload(),
        transcribeSegment: immediateTranscribe(),
        isOnline: () => true,
        tabId: "tab-me",
      });
      await queue.start();

      const snapshot = queue.getSnapshot();
      expect(snapshot.pendingCount).toBe(2);
      expect(snapshot.globalStatus).not.toBe("idle");
    });

    it("Réessayer un segment réservé par un autre onglet tente réellement une réservation, jamais une purge silencieuse", async () => {
      const store = createMemoryNoteStore();
      const note = await makeProcessingNote(store);
      const segment = await store.appendSegment({
        noteId: note.id,
        seq: 0,
        blob: new Blob(["audio"]),
        mimeType: "audio/webm",
        durationMs: 1000,
      });
      // Échec réessayable ailleurs : la réservation de tab-other reste
      // fraîche (voir le test dédié plus haut), le segment est en "error".
      await store.updateSegment(segment.id, {
        status: "error",
        error: "Panne réseau chez tab-other.",
        claimedBy: "tab-other",
        claimedAt: Date.now(),
      });

      const uploadSegment = immediateUpload();
      const queue = new UploadQueue({
        store,
        uploadSegment,
        transcribeSegment: immediateTranscribe(),
        isOnline: () => true,
        tabId: "tab-me",
      });
      await queue.start(); // rien à traiter (optimistiquement filtré, pas forcé) — mais démarre la file

      const claimSpy = vi.spyOn(store, "claimSegment");
      await queue.retrySegment(segment.id);

      // L'essentiel : une VRAIE tentative a eu lieu (l'arbitre atomique a
      // été consulté), jamais une demande purgée en silence faute de
      // candidat apparent dans le tri optimiste.
      expect(claimSpy).toHaveBeenCalledWith(segment.id, "tab-me", expect.any(Number));
      // Elle perd légitimement la course : tab-other tient toujours la
      // réservation fraîche, ce n'est pas un bug, c'est l'exclusion mutuelle
      // qui fonctionne — voir l'argumentaire de tête de `runTick`.
      expect(uploadSegment).not.toHaveBeenCalled();
      const seg = await firstSegment(store, note.id);
      expect(seg.claimedBy).toBe("tab-other");
    });

    it("un échec RÉESSAYABLE garde la réservation : un autre onglet ne peut pas contourner le backoff/plafond en mémoire du premier", async () => {
      const store = createMemoryNoteStore();
      const note = await makeProcessingNote(store);
      await store.appendSegment({
        noteId: note.id,
        seq: 0,
        blob: new Blob(["audio"]),
        mimeType: "audio/webm",
        durationMs: 1000,
      });

      const failingUpload: UploadSegmentFn = vi.fn(async () => {
        throw new TypeError("Failed to fetch"); // retryable
      });
      const queueA = new UploadQueue({
        store,
        uploadSegment: failingUpload,
        transcribeSegment: immediateTranscribe(),
        isOnline: () => true,
        tabId: "tab-a",
      });
      await queueA.start();

      const seg = await firstSegment(store, note.id);
      expect(seg.status).toBe("error");
      // La réservation reste tenue par tab-a : c'est lui qui réessaiera
      // après SON backoff — la libérer laisserait tab-b la reprendre tout de
      // suite, sans connaître ni ce backoff ni le plafond "ambiguous" de
      // tab-a (deuxième défaut démontré par la revue : le plafond de
      // tentatives se retrouvait contourné à deux onglets).
      expect(seg.claimedBy).toBe("tab-a");
      expect(seg.claimedAt).toBeDefined();

      const uploadB = immediateUpload();
      const queueB = new UploadQueue({
        store,
        uploadSegment: uploadB,
        transcribeSegment: immediateTranscribe(),
        isOnline: () => true,
        tabId: "tab-b",
      });
      await queueB.start();

      expect(uploadB).not.toHaveBeenCalled();
    });

    it("un arrêt DÉFINITIF (non-retryable) libère la réservation : le segment est repris immédiatement, par n'importe quel onglet", async () => {
      const store = createMemoryNoteStore();
      const note = await makeProcessingNote(store);
      await store.appendSegment({
        noteId: note.id,
        seq: 0,
        blob: new Blob(["audio"]),
        mimeType: "audio/webm",
        durationMs: 1000,
      });

      const failingUpload: UploadSegmentFn = vi.fn(async () => {
        throw new ApiRequestError({
          error: "AUDIO_UNREADABLE",
          message: "Ce passage audio est illisible.",
          retryable: false,
        });
      });
      const queueA = new UploadQueue({
        store,
        uploadSegment: failingUpload,
        transcribeSegment: immediateTranscribe(),
        isOnline: () => true,
        tabId: "tab-a",
      });
      await queueA.start();

      let seg = await firstSegment(store, note.id);
      expect(seg.status).toBe("error");
      expect(seg.claimedBy).toBeUndefined();
      expect(seg.claimedAt).toBeUndefined();

      // Plus aucun essai automatique n'est prévu côté tab-a pour ce segment :
      // rien ne justifie de continuer à le bloquer pour lui.
      const uploadB = immediateUpload();
      const queueB = new UploadQueue({
        store,
        uploadSegment: uploadB,
        transcribeSegment: immediateTranscribe(),
        isOnline: () => true,
        tabId: "tab-b",
      });
      await queueB.start();

      // Le renoncement est persisté : aucun essai automatique, même ailleurs.
      expect(uploadB).not.toHaveBeenCalled();
      await queueB.retrySegment(seg.id);

      expect(uploadB).toHaveBeenCalledTimes(1);
      seg = await firstSegment(store, note.id);
      expect(seg.status).toBe("done");
    });

    it("la réservation est rafraîchie pendant un traitement réellement en cours, jamais vue comme périmée par un autre onglet", async () => {
      const store = createMemoryNoteStore();
      const note = await makeProcessingNote(store);
      await store.appendSegment({
        noteId: note.id,
        seq: 0,
        blob: new Blob(["audio"]),
        mimeType: "audio/webm",
        durationMs: 1000,
      });

      let releaseUpload: (() => void) | undefined;
      const slowUpload: UploadSegmentFn = vi.fn(async (ctx) => {
        await new Promise<void>((resolve) => {
          releaseUpload = resolve;
        });
        return `https://blob.example/${ctx.noteId}/${ctx.seq}`;
      });
      const queueA = new UploadQueue({
        store,
        uploadSegment: slowUpload,
        transcribeSegment: immediateTranscribe(),
        isOnline: () => true,
        tabId: "tab-a",
      });

      const startA = queueA.start();
      await flushMicrotasks(); // A a réservé le segment et est bloqué dans l'upload

      // Le traitement dure plus longtemps que le seuil de péremption : sans
      // rafraîchissement de `claimedAt`, un autre onglet le croirait
      // abandonné et se remettrait à le traiter en double.
      expect(HEARTBEAT_INTERVAL_MS).toBeLessThan(STALE_THRESHOLD_MS);
      await vi.advanceTimersByTimeAsync(STALE_THRESHOLD_MS + 1000);

      const uploadB = immediateUpload();
      const queueB = new UploadQueue({
        store,
        uploadSegment: uploadB,
        transcribeSegment: immediateTranscribe(),
        isOnline: () => true,
        tabId: "tab-b",
      });
      await queueB.start();

      expect(uploadB).not.toHaveBeenCalled();

      releaseUpload?.();
      await startA;

      const seg = await firstSegment(store, note.id);
      expect(seg.status).toBe("done");
    });

    it("deux files réveillées SIMULTANÉMENT sur un backlog ne facturent jamais deux fois le même segment (sonde de la deuxième revue)", async () => {
      // Le scénario réel : l'événement 'online' est délivré à tous les
      // onglets EN MÊME TEMPS après une coupure — pas l'un après l'autre.
      // Aucun `flushMicrotasks` ni décalage volontaire ici : les deux
      // `start()` partent dans le même appel `Promise.all`, exactement comme
      // deux écouteurs 'online' déclenchés par le même événement navigateur.
      const store = createMemoryNoteStore();
      const note = await makeProcessingNote(store);
      const segmentCount = 4;
      for (let seq = 0; seq < segmentCount; seq += 1) {
        await store.appendSegment({
          noteId: note.id,
          seq,
          blob: new Blob([`audio-${seq}`]),
          mimeType: "audio/webm",
          durationMs: 1000,
        });
      }

      const transcriptions: string[] = [];
      const makeTranscribe = (tab: string): TranscribeSegmentFn =>
        vi.fn(async (ctx) => {
          transcriptions.push(`${tab}:${ctx.segmentId}`);
          return { text: `texte ${tab} seq${ctx.seq}`, provider: "groq" };
        });

      const queueA = new UploadQueue({
        store,
        uploadSegment: immediateUpload(),
        transcribeSegment: makeTranscribe("A"),
        isOnline: () => true,
        tabId: "tab-a",
        concurrency: segmentCount,
      });
      const queueB = new UploadQueue({
        store,
        uploadSegment: immediateUpload(),
        transcribeSegment: makeTranscribe("B"),
        isOnline: () => true,
        tabId: "tab-b",
        concurrency: segmentCount,
      });

      await Promise.all([queueA.start(), queueB.start()]);

      // C'est ce compteur qui révèle la double facturation : l'état final
      // (tous les segments "done") a l'air parfaitement normal dans les
      // deux cas, avec ou sans le correctif.
      expect(transcriptions).toHaveLength(segmentCount);
      const countBySegment = new Map<string, number>();
      for (const entry of transcriptions) {
        const segmentId = entry.split(":")[1] ?? "";
        countBySegment.set(segmentId, (countBySegment.get(segmentId) ?? 0) + 1);
      }
      expect(countBySegment.size).toBe(segmentCount);
      for (const count of countBySegment.values()) {
        expect(count).toBe(1);
      }

      const segments = await store.listSegments(note.id);
      expect(segments.every((s) => s.status === "done")).toBe(true);
    });
  });
});

describe("isSegmentClaimAvailable", () => {
  const NOW = 1_000_000;

  it("libre si jamais réservé", () => {
    expect(isSegmentClaimAvailable({ claimedBy: undefined, claimedAt: undefined }, "tab-a", NOW)).toBe(
      true,
    );
  });

  it("toujours disponible pour l'onglet qui détient déjà la réservation", () => {
    expect(isSegmentClaimAvailable({ claimedBy: "tab-a", claimedAt: NOW - 1 }, "tab-a", NOW)).toBe(true);
  });

  it("indisponible pour un autre onglet tant que la réservation est fraîche", () => {
    expect(
      isSegmentClaimAvailable(
        { claimedBy: "tab-a", claimedAt: NOW },
        "tab-b",
        NOW + STALE_THRESHOLD_MS - 1,
      ),
    ).toBe(false);
  });

  it("redevient disponible pour un autre onglet une fois périmée", () => {
    expect(
      isSegmentClaimAvailable(
        { claimedBy: "tab-a", claimedAt: NOW },
        "tab-b",
        NOW + STALE_THRESHOLD_MS + 1,
      ),
    ).toBe(true);
  });
});

describe("pause / reprise", () => {
  async function noteWithSegments(store: NoteStore, count: number) {
    const note = await makeProcessingNote(store);
    for (let seq = 0; seq < count; seq += 1) {
      await store.appendSegment({
        noteId: note.id,
        seq,
        blob: new Blob([`audio ${seq}`]),
        mimeType: "audio/webm",
        durationMs: 1000,
      });
    }
    return note;
  }

  /** Transcription bloquée tant que `release()` n'est pas appelé. */
  function gatedTranscribe() {
    const resolvers: Array<() => void> = [];
    const transcribe = vi.fn<TranscribeSegmentFn>(
      () =>
        new Promise((resolve) => {
          resolvers.push(() => resolve({ text: "texte", provider: "groq" }));
        }),
    );
    return { transcribe, release: () => resolvers.splice(0).forEach((r) => r()) };
  }

  it("les segments en vol vont au bout, aucun nouveau n'est pris, la reprise ne retraite rien", async () => {
    const store = createMemoryNoteStore();
    const note = await noteWithSegments(store, 3);
    const { transcribe, release } = gatedTranscribe();
    const queue = new UploadQueue({
      store,
      uploadSegment: immediateUpload(),
      transcribeSegment: transcribe,
      concurrency: 1,
      isOnline: () => true,
    });
    const done = queue.start();
    await vi.waitFor(() => expect(transcribe).toHaveBeenCalledTimes(1));

    queue.pause();
    // Reprise et pause répétées pendant le vol : jamais de second traitement.
    void queue.resume();
    queue.pause();
    void queue.wake();
    release();
    await done;

    let segments = await store.listSegments(note.id);
    expect(segments.map((s) => s.status)).toEqual(["done", "local", "local"]);
    expect(segments.slice(1).map((s) => s.claimedBy)).toEqual([undefined, undefined]);
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(queue.getSnapshot().pendingCount).toBe(2);

    const resumed = queue.resume();
    for (let call = 2; call <= 3; call += 1) {
      await vi.waitFor(() => expect(transcribe).toHaveBeenCalledTimes(call));
      release();
    }
    await resumed;

    segments = await store.listSegments(note.id);
    expect(segments.map((s) => s.status)).toEqual(["done", "done", "done"]);
    expect(transcribe).toHaveBeenCalledTimes(3);
    queue.stop();
  });

  it("démarrée en pause : rien n'est réservé ni envoyé, même sur wake() ou Réessayer", async () => {
    const store = createMemoryNoteStore();
    const note = await noteWithSegments(store, 1);
    const claim = vi.spyOn(store, "claimSegment");
    const upload = immediateUpload();
    const queue = new UploadQueue({
      store,
      uploadSegment: upload,
      transcribeSegment: immediateTranscribe(),
      isOnline: () => true,
    });
    queue.pause();
    await queue.start();
    await queue.wake();
    await queue.retrySegment((await firstSegment(store, note.id)).id);

    expect(claim).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
    expect(queue.getSnapshot().pendingCount).toBe(1);

    await queue.resume();
    expect((await firstSegment(store, note.id)).status).toBe("done");
    queue.stop();
  });

  it("pause pendant une réservation : les segments suivants ne sont pas réservés", async () => {
    const store = createMemoryNoteStore();
    await noteWithSegments(store, 3);
    const claim = store.claimSegment.bind(store);
    const queue = new UploadQueue({
      store,
      uploadSegment: immediateUpload(),
      transcribeSegment: immediateTranscribe(),
      isOnline: () => true,
    });
    const claimSpy = vi.spyOn(store, "claimSegment").mockImplementation(async (...args) => {
      queue.pause();
      return claim(...args);
    });
    await queue.start();

    expect(claimSpy).toHaveBeenCalledTimes(1);
    expect(queue.getSnapshot().pendingCount).toBe(2);
    queue.stop();
  });
});

describe("cancelNote (RGPD : suppression pendant un envoi)", () => {
  async function addSegment(store: NoteStore, noteId: string, seq = 0) {
    return store.appendSegment({
      noteId,
      seq,
      blob: new Blob(["audio"]),
      mimeType: "audio/webm",
      durationMs: 1000,
    });
  }

  /** Transport qui reste en vol jusqu'à `release()`, et rejette s'il est annulé. */
  function gated() {
    const gates = new Map<string, () => void>();
    const upload = vi.fn<UploadSegmentFn>(
      (ctx) =>
        new Promise<string>((resolve, reject) => {
          gates.set(ctx.noteId, () => resolve(`https://blob.example/${ctx.noteId}/${ctx.seq}`));
          ctx.signal?.addEventListener("abort", () =>
            reject(new DOMException("annulé", "AbortError")),
          );
        }),
    );
    return { upload, release: (noteId: string) => gates.get(noteId)?.() };
  }

  it("interrompt la note visée, laisse l'autre aboutir, ne laisse ni erreur ni réservation", async () => {
    const store = createMemoryNoteStore();
    const doomed = await makeProcessingNote(store);
    const kept = await makeProcessingNote(store);
    await addSegment(store, doomed.id, 0);
    await addSegment(store, kept.id);
    await addSegment(store, doomed.id, 1);
    const { upload, release } = gated();
    const transcribe = vi.fn<TranscribeSegmentFn>(async () => ({ text: "ok", provider: "groq" }));
    const queue = new UploadQueue({
      store,
      uploadSegment: upload,
      transcribeSegment: transcribe,
      concurrency: 2,
      isOnline: () => true,
    });
    const done = queue.start();
    await vi.waitFor(() => expect(upload).toHaveBeenCalledTimes(2));

    await queue.cancelNote(doomed.id);
    release(kept.id);
    await done;

    expect(upload.mock.calls.filter(([ctx]) => ctx.noteId === doomed.id)).toHaveLength(1);
    expect(transcribe.mock.calls.map(([ctx]) => ctx.noteId)).toEqual([kept.id]);
    for (const segment of await store.listSegments(doomed.id)) {
      expect(segment.claimedBy).toBeUndefined();
      expect(segment.error).toBeUndefined();
    }
    expect((await firstSegment(store, kept.id)).status).toBe("done");
    queue.stop();
  });

  it("ne se résout qu'une fois le transport réellement terminé", async () => {
    const store = createMemoryNoteStore();
    const note = await makeProcessingNote(store);
    await addSegment(store, note.id);
    let finish!: () => void;
    // Transport qui ignore le signal : l'annulation doit quand même l'attendre.
    const upload = vi.fn<UploadSegmentFn>(
      () => new Promise<string>((resolve) => (finish = () => resolve("https://blob.example/x"))),
    );
    const transcribe = vi.fn<TranscribeSegmentFn>(async () => ({ text: "ok", provider: "groq" }));
    const queue = new UploadQueue({ store, uploadSegment: upload, transcribeSegment: transcribe });
    const done = queue.start();
    await vi.waitFor(() => expect(upload).toHaveBeenCalled());

    // Une file arrêtée (démontée) garde son envoi en vol : il doit être attendu.
    queue.stop();
    const resolved = vi.fn();
    const cancelled = queue.cancelNote(note.id).then(resolved);
    await flushMicrotasks();
    expect(resolved).not.toHaveBeenCalled();

    finish();
    await cancelled;
    await done;
    expect(transcribe).not.toHaveBeenCalled();
  });

  it("annulation pendant la réservation : rien ne part ; restoreNote relance", async () => {
    const base = createMemoryNoteStore();
    const note = await makeProcessingNote(base);
    await addSegment(base, note.id);
    const upload = vi.fn<UploadSegmentFn>(async () => "https://blob.example/x");
    const store: NoteStore = {
      ...base,
      async claimSegment(...args) {
        const ok = await base.claimSegment(...args);
        if (upload.mock.calls.length === 0) void queue.cancelNote(note.id);
        return ok;
      },
    };
    let cancelledOnce = false;
    const claim = store.claimSegment;
    store.claimSegment = async (...args) => {
      if (cancelledOnce) return base.claimSegment(...args);
      cancelledOnce = true;
      return claim(...args);
    };
    const queue: UploadQueue = new UploadQueue({
      store,
      uploadSegment: upload,
      transcribeSegment: async () => ({ text: "ok", provider: "groq" }),
    });

    await queue.start();
    expect(upload).not.toHaveBeenCalled();
    expect((await firstSegment(base, note.id)).claimedBy).toBeUndefined();

    queue.restoreNote(note.id);
    await vi.waitFor(async () => expect((await firstSegment(base, note.id)).status).toBe("done"));
    queue.stop();
  });
});

describe("renoncement persisté", () => {
  async function setup(error: Error) {
    const store = createMemoryNoteStore();
    const note = await makeProcessingNote(store);
    await store.appendSegment({
      noteId: note.id,
      seq: 0,
      blob: new Blob(["audio"]),
      mimeType: "audio/webm",
      durationMs: 1000,
    });
    const transcribe = vi.fn<TranscribeSegmentFn>(async () => {
      throw error;
    });
    const create = () =>
      new UploadQueue({
        store,
        uploadSegment: async () => "https://blob.example/x",
        transcribeSegment: transcribe,
        baseDelayMs: 1,
        maxDelayMs: 1,
        maxAmbiguousAttempts: 2,
        tabId: "meme-onglet",
      });
    return { store, note, transcribe, create };
  }

  const definitive = new ApiRequestError({
    error: "AUDIO_UNREADABLE",
    message: "Audio illisible.",
    retryable: false,
  });

  it.each([
    ["erreur non réessayable", definitive, 1],
    ["plafond de tentatives atteint", new Error("504"), 3],
  ])("%s : pas rejoué après rechargement, mais rejoué sur Réessayer", async (_name, error, calls) => {
    const { store, note, transcribe, create } = await setup(error);
    const first = create();
    await first.start();
    await vi.waitFor(async () =>
      expect((await firstSegment(store, note.id)).attempts).toBe(ABANDONED_ATTEMPTS),
    );
    first.stop();
    expect(transcribe).toHaveBeenCalledTimes(calls);

    const reloaded = create();
    await reloaded.start();
    expect(transcribe).toHaveBeenCalledTimes(calls);
    expect(reloaded.getSnapshot().globalStatus).toBe("error");

    await reloaded.retrySegment((await firstSegment(store, note.id)).id);
    expect(transcribe.mock.calls.length).toBeGreaterThan(calls);
    reloaded.stop();
  });

  it("un échec réessayable reste repris après rechargement", async () => {
    const { transcribe, create, store, note } = await setup(new TypeError("Failed to fetch"));
    const first = create();
    await first.start();
    first.stop();
    const before = transcribe.mock.calls.length;
    expect((await firstSegment(store, note.id)).attempts).toBeGreaterThan(0);

    const reloaded = create();
    await reloaded.start();
    expect(transcribe.mock.calls.length).toBeGreaterThan(before);
    reloaded.stop();
  });
});

describe("UploadQueue — segment muet", () => {
  async function append(store: NoteStore, noteId: string, seq: number, silent: boolean) {
    return store.appendSegment({
      noteId,
      seq,
      blob: new Blob(["a"]),
      mimeType: "audio/webm",
      durationMs: 1000,
      silent,
    });
  }

  function makeQueue(store: NoteStore, isOnline: () => boolean = () => true) {
    const uploadSegment = immediateUpload();
    const transcribeSegment = immediateTranscribe();
    const queue = new UploadQueue({ store, uploadSegment, transcribeSegment, isOnline });
    return { queue, uploadSegment, transcribeSegment };
  }

  it("n'appelle ni upload ni transcription, et atteint quand même done", async () => {
    const store = createMemoryNoteStore();
    const note = await makeProcessingNote(store);
    await append(store, note.id, 0, true);
    const { queue, uploadSegment, transcribeSegment } = makeQueue(store);

    await queue.start();

    expect(uploadSegment).toHaveBeenCalledTimes(0);
    expect(transcribeSegment).toHaveBeenCalledTimes(0);
    const segment = await firstSegment(store, note.id);
    expect(segment.status).toBe("done");
    expect(segment.silent).toBe(true);
    expect(segment.blob.size).toBeGreaterThan(0);
    expect(await store.listTranscripts(note.id)).toMatchObject([
      { seq: 0, text: "", provider: SILENT_PROVIDER },
    ]);
    expect(queue.getSnapshot()).toMatchObject({ pendingCount: 0, globalStatus: "idle" });
  });

  it("une note entièrement muette se termine, comptée comme traitée", async () => {
    const store = createMemoryNoteStore();
    const note = await makeProcessingNote(store);
    await append(store, note.id, 0, true);
    await append(store, note.id, 1, true);

    await makeQueue(store).queue.start();

    expect(await store.getNote(note.id)).toMatchObject({ status: "done", text: "" });
    expect(computeNoteProgress(await store.listSegments(note.id))).toMatchObject({
      total: 2,
      uploadedCount: 2,
      transcribedCount: 2,
    });
  });

  it("n'envoie que les passages sonores d'une note mélangée", async () => {
    const store = createMemoryNoteStore();
    const note = await makeProcessingNote(store);
    await append(store, note.id, 0, true);
    await append(store, note.id, 1, false);
    const { queue, uploadSegment, transcribeSegment } = makeQueue(store);

    await queue.start();

    expect(uploadSegment).toHaveBeenCalledTimes(1);
    expect(transcribeSegment).toHaveBeenCalledTimes(1);
    expect(await store.getNote(note.id)).toMatchObject({ status: "done", text: "texte 1" });
  });

  it("se termine hors ligne, sans toucher aux passages sonores", async () => {
    const store = createMemoryNoteStore();
    const note = await makeProcessingNote(store);
    await append(store, note.id, 0, true);
    await append(store, note.id, 1, false);
    const { queue, uploadSegment } = makeQueue(store, () => false);

    await queue.start();

    expect(uploadSegment).toHaveBeenCalledTimes(0);
    const segments = await store.listSegments(note.id);
    expect(segments.map((s) => s.status)).toEqual(["done", "local"]);
  });

  it("forceTranscribe relance réellement l'envoi, une seule fois", async () => {
    const store = createMemoryNoteStore();
    const note = await makeProcessingNote(store);
    const segment = await append(store, note.id, 0, true);
    const { queue, uploadSegment, transcribeSegment } = makeQueue(store);
    await queue.start();

    await Promise.all([queue.forceTranscribe(segment.id), queue.forceTranscribe(segment.id)]);
    await queue.forceTranscribe(segment.id);

    expect(uploadSegment).toHaveBeenCalledTimes(1);
    expect(transcribeSegment).toHaveBeenCalledTimes(1);
    expect(await firstSegment(store, note.id)).toMatchObject({ status: "done", silent: false });
    expect(await store.getNote(note.id)).toMatchObject({ status: "done", text: "texte 0" });
  });

  it("forceTranscribe hors ligne remet le passage en attente, compteur à zéro", async () => {
    const store = createMemoryNoteStore();
    const note = await makeProcessingNote(store);
    const segment = await append(store, note.id, 0, true);
    await store.updateSegment(segment.id, { status: "done", attempts: 3 });
    const { queue } = makeQueue(store, () => false);
    await queue.start();

    await queue.forceTranscribe(segment.id);

    expect(await firstSegment(store, note.id)).toMatchObject({
      status: "local",
      silent: false,
      attempts: 0,
    });
    expect((await store.getNote(note.id))?.status).toBe("processing");
  });

  it("forceTranscribe pendant le saut n'est pas écrasé par lui", async () => {
    const base = createMemoryNoteStore();
    let openGate = () => {};
    const gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    const store: NoteStore = {
      ...base,
      async putTranscript(transcript) {
        if (transcript.provider === SILENT_PROVIDER) await gate;
        await base.putTranscript(transcript);
      },
    };
    const note = await makeProcessingNote(store);
    const segment = await append(store, note.id, 0, true);
    const { queue, transcribeSegment } = makeQueue(store);
    const started = queue.start();
    await flushMicrotasks();

    const forced = queue.forceTranscribe(segment.id);
    await flushMicrotasks();
    openGate();
    await Promise.all([started, forced]);

    expect(transcribeSegment).toHaveBeenCalledTimes(1);
    expect(await firstSegment(store, note.id)).toMatchObject({ status: "done", silent: false });
    expect((await store.listTranscripts(note.id))[0]?.text).toBe("texte 0");
  });
});

describe("UploadQueue — correction de l'utilisateur", () => {
  it("survit quand elle tombe entre la lecture de la note et l'écriture de la file", async () => {
    const base = createMemoryNoteStore();
    const note = await makeProcessingNote(base);
    await base.appendSegment({
      noteId: note.id,
      seq: 0,
      blob: new Blob(["audio"]),
      mimeType: "audio/webm",
      durationMs: 1000,
    });
    let corrected = false;
    const store: NoteStore = {
      ...base,
      // Dernière lecture avant l'écriture du texte : la correction s'y glisse.
      async listTranscripts(noteId) {
        const transcripts = await base.listTranscripts(noteId);
        await base.updateNote(noteId, { text: "Ma correction", textEdited: true });
        corrected = true;
        return transcripts;
      },
    };
    const queue = new UploadQueue({
      store,
      uploadSegment: immediateUpload(),
      transcribeSegment: immediateTranscribe(() => "texte machine"),
    });

    await queue.start();
    queue.stop();

    expect(corrected).toBe(true);
    expect(await base.getNote(note.id)).toMatchObject({
      status: "done",
      text: "Ma correction",
      textEdited: true,
    });
  });
});
