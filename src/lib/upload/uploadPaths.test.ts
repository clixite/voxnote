/**
 * Les deux chemins d'envoi (Vercel et local) passent la même batterie, à
 * travers la vraie file et le store mémoire.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import nextConfig from "../../../next.config";
import { createMemoryNoteStore } from "@/lib/store/memory";
import { MAX_SEGMENT_BYTES, type ApiErrorBody } from "@/types/api";

import { ABANDONED_ATTEMPTS, UploadQueue } from "./queue";
import { forgetAudioStorageMode, STORAGE_PROBE_URL, type AudioStorageMode } from "./storageMode";
import { uploadSegmentBlob } from "./transport";

const uploadMock = vi.fn();
vi.mock("@vercel/blob/client", () => ({
  upload: (...args: unknown[]) => uploadMock(...args),
}));

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

function apiError(status: number, error: ApiErrorBody["error"], retryable: boolean): Response {
  return json({ error, message: `message ${error}`, retryable }, status);
}

/** Serveur simulé : la sonde répond selon le mode, comme la vraie route. */
let probeResponse: () => Response;
let localPut: (url: string, init: RequestInit) => Response;
const fetchMock = vi.fn(async (url: string, init: RequestInit) =>
  url === STORAGE_PROBE_URL ? probeResponse() : localPut(url, init),
);
const localPuts = () => fetchMock.mock.calls.filter(([url]) => url !== STORAGE_PROBE_URL);
const sentCount = () => localPuts().length + uploadMock.mock.calls.length;

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  fetchMock.mockClear();
  uploadMock.mockReset();
  forgetAudioStorageMode();
});

async function queueWithOneSegment(blob = new Blob(["audio"])) {
  const store = createMemoryNoteStore();
  const note = await store.createNote({ lang: "fr" });
  await store.updateNote(note.id, { status: "processing" });
  await store.appendSegment({
    noteId: note.id,
    seq: 0,
    blob,
    mimeType: "audio/webm;codecs=opus",
    durationMs: 1000,
  });
  const queue = new UploadQueue({
    store,
    uploadSegment: uploadSegmentBlob,
    transcribeSegment: async () => ({ text: "ok", provider: "groq" }),
    baseDelayMs: 10,
    maxDelayMs: 10,
    isOnline: () => true,
  });
  const segment = async () => (await store.listSegments(note.id))[0]!;
  return { queue, noteId: note.id, segment };
}

const PATHS: {
  mode: AudioStorageMode;
  probe: () => Response;
  accept: (noteId: string) => void;
  expectedUrl: (noteId: string) => string;
}[] = [
  {
    mode: "local",
    probe: () => apiError(400, "BAD_REQUEST", false),
    accept: (noteId) => {
      localPut = () => json({ blobUrl: `local:audio/${noteId}/0` });
    },
    expectedUrl: (noteId) => `local:audio/${noteId}/0`,
  },
  {
    mode: "vercel",
    probe: () => apiError(404, "BAD_REQUEST", false),
    accept: () => uploadMock.mockResolvedValue({ url: "https://blob.example/x" }),
    expectedUrl: () => "https://blob.example/x",
  },
];

describe.each(PATHS)("envoi en mode $mode", (path) => {
  beforeEach(() => {
    probeResponse = path.probe;
  });

  it("envoie le segment et retient la référence renvoyée", async () => {
    const { queue, noteId, segment } = await queueWithOneSegment();
    path.accept(noteId);
    await queue.start();

    expect(await segment()).toMatchObject({ status: "done", blobUrl: path.expectedUrl(noteId) });
    expect(sentCount()).toBe(1);
    expect(localPuts()).toHaveLength(path.mode === "local" ? 1 : 0);
  });

  it.each([
    ["AUDIO_STORAGE invalide", () => apiError(500, "SERVER_MISCONFIGURED", false)],
    ["limite atteinte, non réessayable", () => apiError(429, "RATE_LIMITED", false)],
  ])("%s : échec visible, abandonné, rien n'est envoyé", async (_label, response) => {
    vi.useFakeTimers();
    probeResponse = response;
    const { queue, segment } = await queueWithOneSegment();
    await queue.start();
    await vi.advanceTimersByTimeAsync(60_000);

    const failed = await segment();
    expect(failed.status).toBe("error");
    expect(failed.attempts).toBe(ABANDONED_ATTEMPTS);
    expect(failed.error).toContain("message ");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sentCount()).toBe(0);
  });

  it.each([
    ["page HTML en 404", () => new Response("<html>", { status: 404 })],
    ["200 inattendu", () => json({})],
  ])("réponse inconnue (%s) : aucun mode par défaut", async (_label, response) => {
    probeResponse = response;
    const { queue, segment } = await queueWithOneSegment();
    await queue.start();

    expect((await segment()).status).toBe("error");
    expect((await segment()).blobUrl).toBeUndefined();
    expect(sentCount()).toBe(0);
    queue.stop();
  });

  it("redemande le mode après un échec de la sonde", async () => {
    vi.useFakeTimers();
    probeResponse = () => apiError(429, "RATE_LIMITED", true);
    const { queue, noteId, segment } = await queueWithOneSegment();
    path.accept(noteId);
    await queue.start();
    probeResponse = path.probe;
    await vi.advanceTimersByTimeAsync(60_000);

    expect((await segment()).status).toBe("done");
  });

  it("refuse un segment au-dessus du plafond, sans l'envoyer ni le réessayer", async () => {
    vi.useFakeTimers();
    const { queue, noteId, segment } = await queueWithOneSegment(
      new Blob([new Uint8Array(MAX_SEGMENT_BYTES + 1)]),
    );
    path.accept(noteId);
    await queue.start();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(await segment()).toMatchObject({ status: "error", attempts: ABANDONED_ATTEMPTS });
    expect((await segment()).error).toContain("trop volumineux");
    expect(sentCount()).toBe(0);
  });

  it("n'envoie rien si la note est annulée pendant la question du mode", async () => {
    let answer!: (response: Response) => void;
    fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => (answer = resolve)));
    const { queue, noteId } = await queueWithOneSegment();
    path.accept(noteId);
    const done = queue.start();
    await vi.waitFor(() => expect(answer).toBeDefined());

    // La suppression n'attend pas la réponse à la sonde.
    await queue.cancelNote(noteId);
    await done;
    answer(path.probe());
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(sentCount()).toBe(0);
    queue.restoreNote(noteId);
    queue.stop();
  });
});

describe("requête d'envoi local", () => {
  beforeEach(() => {
    probeResponse = () => apiError(400, "BAD_REQUEST", false);
  });

  const input = {
    noteId: "note-1",
    seq: 2,
    blob: new Blob(["audio"]),
    mimeType: "audio/mp4",
  };

  it("PUT le binaire brut avec son type, sur le chemin contractuel", async () => {
    localPut = () => json({ blobUrl: "local:audio/note-1/2" });
    await uploadSegmentBlob(input);

    expect(localPuts()[0]).toEqual([
      "/api/audio/note-1/2",
      { method: "PUT", headers: { "content-type": "audio/mp4" }, body: input.blob, signal: undefined },
    ]);
  });

  it("suit retryable tel que le serveur le dit", async () => {
    localPut = () => apiError(503, "PROVIDER_UNAVAILABLE", true);
    await expect(uploadSegmentBlob(input)).rejects.toMatchObject({ retryable: true });
    localPut = () => apiError(400, "BAD_REQUEST", false);
    await expect(uploadSegmentBlob(input)).rejects.toMatchObject({ retryable: false });
  });

  it("classe un 413 de proxy, sans corps exploitable, comme définitif", async () => {
    localPut = () => new Response("<html>413</html>", { status: 413 });
    await expect(uploadSegmentBlob(input)).rejects.toMatchObject({
      code: "PAYLOAD_TOO_LARGE",
      retryable: false,
    });
  });

  it("refuse un 200 sans la référence attendue", async () => {
    localPut = () => new Response("<html>portail wifi</html>");
    await expect(uploadSegmentBlob(input)).rejects.toThrow("référence");
  });

  it("redemande le mode après un 404 de la route (serveur reconfiguré)", async () => {
    localPut = () => apiError(404, "BAD_REQUEST", false);
    await expect(uploadSegmentBlob(input)).rejects.toMatchObject({ retryable: false });
    probeResponse = () => apiError(404, "BAD_REQUEST", false);
    uploadMock.mockResolvedValue({ url: "https://blob.example/x" });
    await expect(uploadSegmentBlob(input)).resolves.toBe("https://blob.example/x");
  });

  it("ne pose la question du mode qu'une fois pour plusieurs envois", async () => {
    localPut = () => json({ blobUrl: "local:audio/note-1/2" });
    await Promise.all([uploadSegmentBlob(input), uploadSegmentBlob(input)]);
    await uploadSegmentBlob(input);

    expect(fetchMock.mock.calls.filter(([url]) => url === STORAGE_PROBE_URL)).toHaveLength(1);
  });
});

describe("next.config", () => {
  it("laisse passer un segment entier à travers le middleware", () => {
    const limit = nextConfig.experimental?.proxyClientMaxBodySize;
    expect(limit).toBe("26mb");
    expect(26 * 1024 * 1024).toBeGreaterThan(MAX_SEGMENT_BYTES);
  });
});
