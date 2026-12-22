// @vitest-environment node
/**
 * Batterie d'assertions commune aux deux stockages audio (Vercel Blob et disque
 * local), à travers les vraies routes : envoi, relecture pour la transcription,
 * suppression d'une note, purge. Seul le SDK Vercel est doublé, par un store en
 * mémoire ; le stockage local écrit dans un dossier temporaire.
 */
import { mkdtemp, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface FakeBlob {
  bytes: Uint8Array;
  uploadedAt: Date;
}
const vercel = vi.hoisted(() => ({ blobs: new Map<string, FakeBlob>() }));
const URL_BASE = vi.hoisted(() => "https://store.private.blob.vercel-storage.com/");

vi.mock("@vercel/blob", () => {
  const find = (url: string) => vercel.blobs.get(url.slice(URL_BASE.length));
  return {
    list: async ({ prefix }: { prefix: string }) => ({
      hasMore: false,
      blobs: [...vercel.blobs]
        .filter(([pathname]) => pathname.startsWith(prefix))
        .map(([pathname, blob]) => ({ url: URL_BASE + pathname, pathname, uploadedAt: blob.uploadedAt })),
    }),
    del: async (urls: string[]) => {
      for (const url of urls) vercel.blobs.delete(url.slice(URL_BASE.length));
    },
    get: async (url: string) => {
      const blob = find(url);
      if (!blob) return null;
      return {
        statusCode: 200,
        stream: new Response(new Uint8Array(blob.bytes)).body,
        blob: { contentType: "audio/webm" },
      };
    },
  };
});

// L'émission du jeton est simulée jusqu'à `onBeforeGenerateToken`, qui porte
// les contrôles de la route.
vi.mock("@vercel/blob/client", () => ({
  handleUpload: async ({
    body,
    onBeforeGenerateToken,
  }: {
    body: { payload: { pathname: string; clientPayload: string } };
    onBeforeGenerateToken: (pathname: string, clientPayload: string) => Promise<unknown>;
  }) => {
    await onBeforeGenerateToken(body.payload.pathname, body.payload.clientPayload);
    return { type: "blob.generate-client-token", clientToken: "t" };
  },
}));

import { PUT } from "@/app/api/audio/[noteId]/[seq]/route";
import { POST as uploadToken } from "@/app/api/blob/upload-token/route";
import { GET as purge } from "@/app/api/cron/purge/route";
import { DELETE } from "@/app/api/notes/[noteId]/route";
import { downloadBlobAudio } from "@/lib/transcription/audio-source";
import { MAX_SEGMENT_BYTES } from "@/types/api";

import { resetRateLimitStateForTests } from "./rateLimit";

const NOTE_A = "3fa85f64-5717-4562-b3fc-2c963f66afa6";
const NOTE_B = "550e8400-e29b-41d4-a716-446655440000";

interface Upload {
  noteId?: string;
  seq?: number;
  mimeType?: string;
  bytes?: Uint8Array<ArrayBuffer>;
  declaredSize?: number;
}

interface Driver {
  setup(): Promise<void>;
  teardown(): Promise<void>;
  /** Envoi complet, comme le ferait le client. `ref` absente si refusé. */
  upload(input?: Upload): Promise<{ status: number; ref?: string }>;
  age(ref: string, days: number): Promise<void>;
}

const DEFAULT_BYTES = new Uint8Array([1, 2, 3, 4]);

let audioDir = "";
const localDriver: Driver = {
  async setup() {
    audioDir = await mkdtemp(path.join(tmpdir(), "voxnote-audio-"));
    vi.stubEnv("AUDIO_STORAGE", "local");
    vi.stubEnv("AUDIO_DIR", audioDir);
  },
  async teardown() {
    await rm(audioDir, { recursive: true, force: true });
  },
  async upload({ noteId = NOTE_A, seq = 0, mimeType = "audio/webm", bytes = DEFAULT_BYTES, declaredSize } = {}) {
    const response = await PUT(
      new Request(`http://localhost/api/audio/${noteId}/${seq}`, {
        method: "PUT",
        headers: { "content-type": mimeType, "content-length": String(declaredSize ?? bytes.byteLength) },
        body: bytes,
      }),
      { params: Promise.resolve({ noteId, seq: String(seq) }) },
    );
    const json = await response.json();
    return { status: response.status, ref: json.blobUrl };
  },
  async age(ref, days) {
    const [, , noteId, seq] = ref.split(/[:/]/);
    const date = new Date(Date.now() - days * 86_400_000);
    await utimes(path.join(audioDir, noteId!, seq!), date, date);
  },
};

const vercelDriver: Driver = {
  async setup() {
    vercel.blobs.clear();
    vi.stubEnv("AUDIO_STORAGE", "vercel");
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", "vercel_blob_rw_teststoreid_secretsecret");
  },
  async teardown() {},
  async upload({ noteId = NOTE_A, seq = 0, mimeType = "audio/webm", bytes = DEFAULT_BYTES, declaredSize } = {}) {
    const pathname = `audio/${noteId}/${seq}`;
    const response = await uploadToken(
      new Request("http://localhost/api/blob/upload-token", {
        method: "POST",
        body: JSON.stringify({
          type: "blob.generate-client-token",
          payload: {
            pathname,
            clientPayload: JSON.stringify({ noteId, seq, mimeType, sizeBytes: declaredSize ?? bytes.byteLength }),
          },
        }),
      }),
    );
    if (response.status !== 200) return { status: response.status };
    vercel.blobs.set(pathname, { bytes, uploadedAt: new Date() });
    return { status: 200, ref: URL_BASE + pathname };
  },
  async age(ref, days) {
    vercel.blobs.get(ref.slice(URL_BASE.length))!.uploadedAt = new Date(Date.now() - days * 86_400_000);
  },
};

async function uploadOk(driver: Driver, input?: Upload): Promise<string> {
  const { status, ref } = await driver.upload(input);
  expect(status).toBe(200);
  return ref!;
}

async function exists(ref: string): Promise<boolean> {
  return downloadBlobAudio(ref).then(
    () => true,
    (error: { code?: string }) => {
      expect(error.code).toBe("AUDIO_UNREADABLE");
      return false;
    },
  );
}

function deleteNote(noteId: string) {
  return DELETE(new Request(`http://localhost/api/notes/${noteId}`, { method: "DELETE" }), {
    params: Promise.resolve({ noteId }),
  });
}

describe.each([
  ["vercel", vercelDriver],
  ["local", localDriver],
])("stockage audio — %s", (_name, driver) => {
  beforeEach(async () => {
    resetRateLimitStateForTests();
    await driver.setup();
  });
  afterEach(async () => {
    await driver.teardown();
    vi.unstubAllEnvs();
  });

  it("écrit un segment puis le relit à l'identique", async () => {
    const ref = await uploadOk(driver);
    expect(Array.from((await downloadBlobAudio(ref)).bytes)).toEqual([1, 2, 3, 4]);
  });

  it("un nouvel envoi du même segment le remplace", async () => {
    await uploadOk(driver);
    const ref = await uploadOk(driver, { bytes: new Uint8Array([9]) });
    expect(Array.from((await downloadBlobAudio(ref)).bytes)).toEqual([9]);
  });

  it("supprime tous les fichiers d'une note, et seulement ceux-là", async () => {
    const first = await uploadOk(driver, { seq: 0 });
    const second = await uploadOk(driver, { seq: 1 });
    const other = await uploadOk(driver, { noteId: NOTE_B });

    expect(await (await deleteNote(NOTE_A)).json()).toEqual({ deletedBlobs: 2 });

    expect([await exists(first), await exists(second), await exists(other)]).toEqual([false, false, true]);
    expect(await (await deleteNote(NOTE_A)).json()).toEqual({ deletedBlobs: 0 });
  });

  it("purge les fichiers trop anciens et épargne les récents", async () => {
    vi.stubEnv("CRON_SECRET", "secret");
    const old = await uploadOk(driver, { seq: 0 });
    const recent = await uploadOk(driver, { seq: 1 });
    const otherOld = await uploadOk(driver, { noteId: NOTE_B });
    await driver.age(old, 8);
    await driver.age(recent, 6);
    await driver.age(otherOld, 30);

    const response = await purge(
      new Request("http://localhost/api/cron/purge", { headers: { authorization: "Bearer secret" } }),
    );

    expect(await response.json()).toEqual({ scanned: 3, deleted: 2 });
    expect([await exists(old), await exists(recent), await exists(otherOld)]).toEqual([false, true, false]);
  });

  it.each(["text/html", "audio/wav", "video/webm", ""])("refuse le type « %s »", async (mimeType) => {
    expect((await driver.upload({ mimeType })).status).toBe(400);
  });

  it("refuse une taille au-dessus du plafond", async () => {
    const { status, ref } = await driver.upload({ declaredSize: MAX_SEGMENT_BYTES + 1 });
    expect([400, 413]).toContain(status);
    expect(ref).toBeUndefined();
  });

  it.each(["..", "../..", "%2e%2e", `${NOTE_A}/..`, `..\\${NOTE_A}`, `${NOTE_A}\0`])(
    "refuse le noteId « %j »",
    async (noteId) => {
      expect((await driver.upload({ noteId })).status).toBe(400);
    },
  );
});
