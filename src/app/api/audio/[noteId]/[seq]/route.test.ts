// @vitest-environment node
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetRateLimitStateForTests } from "@/lib/blob/rateLimit";

import { PUT } from "./route";

// Types MIME, plafond et traversées : voir `@/lib/blob/store.contract.test.ts`.

const NOTE_ID = "3fa85f64-5717-4562-b3fc-2c963f66afa6";
let audioDir = "";

function put({ seq = "0", size, body = new Uint8Array([1, 2, 3]) }: { seq?: string; size?: string | null; body?: Uint8Array<ArrayBuffer> } = {}) {
  const headers = new Headers({ "content-type": "audio/mp4" });
  if (size !== null) headers.set("content-length", size ?? String(body.byteLength));
  return PUT(
    new Request(`http://localhost/api/audio/${NOTE_ID}/${seq}`, { method: "PUT", headers, body }),
    { params: Promise.resolve({ noteId: NOTE_ID, seq }) },
  );
}

describe("PUT /api/audio/[noteId]/[seq]", () => {
  beforeEach(async () => {
    resetRateLimitStateForTests();
    audioDir = await mkdtemp(path.join(tmpdir(), "voxnote-route-"));
    vi.stubEnv("AUDIO_STORAGE", "local");
    vi.stubEnv("AUDIO_DIR", audioDir);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await rm(audioDir, { recursive: true, force: true });
  });

  it("écrit le segment et renvoie sa référence", async () => {
    const response = await put();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ blobUrl: `local:audio/${NOTE_ID}/0` });
    expect(Array.from(await readFile(path.join(audioDir, NOTE_ID, "0")))).toEqual([1, 2, 3]);
  });

  it.each([
    ["tronqué (limite de corps de Next)", "10"],
    ["plus long qu'annoncé", "2"],
  ])("corps %s → 400 réessayable, rien d'écrit", async (_label, size) => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await put({ size });

    expect(response.status).toBe(400);
    expect((await response.json()).retryable).toBe(true);
    expect(await readdir(audioDir)).toEqual([]);
  });

  it.each([null, "0", "abc"])("Content-Length %j → 400", async (size) => {
    expect((await put({ size })).status).toBe(400);
    expect(await readdir(audioDir)).toEqual([]);
  });

  it.each(["-1", "1e3", "0x1", " 1", "01", "..", "100001", "0\0"])("seq %j → 400", async (seq) => {
    expect((await put({ seq })).status).toBe(400);
    expect(await readdir(audioDir)).toEqual([]);
  });

  it("stockage Vercel → 404, rien d'écrit", async () => {
    vi.stubEnv("AUDIO_STORAGE", "vercel");
    expect((await put()).status).toBe(404);
    expect(await readdir(audioDir)).toEqual([]);
  });

  it("AUDIO_DIR manquant → 500 SERVER_MISCONFIGURED", async () => {
    vi.stubEnv("AUDIO_DIR", "");
    const response = await put();
    expect(response.status).toBe(500);
    expect((await response.json()).error).toBe("SERVER_MISCONFIGURED");
  });

  it("disque inaccessible → 503 réessayable", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("AUDIO_DIR", "/dev/null/audio");
    const response = await put();
    expect(response.status).toBe(503);
    expect((await response.json()).retryable).toBe(true);
  });

  it("limite le nombre d'envois par IP", async () => {
    for (let i = 0; i < 60; i += 1) await put();
    expect((await put()).status).toBe(429);
  });
});
