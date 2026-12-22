// @vitest-environment node
/**
 * Le vrai client contre un vrai serveur construit, middleware compris : les
 * tests de route appellent le handler et ne voient pas la troncature à 10 Mo.
 *
 * Ignoré par défaut. Après `pnpm build` :
 *   VOXNOTE_LIVE_SERVER=1 pnpm vitest run src/lib/upload/liveServer.test.ts
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import bcrypt from "bcryptjs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { MAX_SEGMENT_BYTES } from "@/types/api";

import { uploadSegmentBlob } from "./transport";

const MB = 1024 * 1024;
const PASSWORD = "mot-de-passe-de-test";

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  server.close();
  return port;
}

describe.runIf(process.env.VOXNOTE_LIVE_SERVER)("serveur construit, stockage local", () => {
  let server: ChildProcess;
  let audioDir: string;
  let base: string;
  const realFetch = globalThis.fetch;

  beforeAll(async () => {
    audioDir = await mkdtemp(path.join(tmpdir(), "voxnote-live-"));
    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    // `node .../next` et non `pnpm start` : `kill` doit atteindre le serveur.
    server = spawn(
      process.execPath,
      ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(port)],
      {
        stdio: "inherit",
        env: {
          ...process.env,
          NODE_ENV: "production",
          AUTH_SECRET: "secret-de-test-".repeat(3),
          APP_PASSWORD_HASH: bcrypt.hashSync(PASSWORD, 4),
          AUDIO_STORAGE: "local",
          AUDIO_DIR: audioDir,
        },
      },
    );
    await vi.waitFor(() => realFetch(`${base}/login`), { timeout: 30_000, interval: 250 });

    const login = await realFetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify({ password: PASSWORD }),
    });
    expect(login.status).toBe(204);
    const cookie = login.headers.getSetCookie()[0]!.split(";")[0]!;

    // Le navigateur résout l'URL et joint le cookie ; Node non.
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      const headers = new Headers(init.headers);
      headers.set("cookie", cookie);
      return realFetch(new URL(url, base), { ...init, headers });
    });
  }, 60_000);

  afterAll(async () => {
    vi.unstubAllGlobals();
    server?.kill();
    await rm(audioDir, { recursive: true, force: true });
  });

  const segment = (noteId: string, size: number) => ({
    noteId,
    seq: 0,
    blob: new Blob([new Uint8Array(size)]),
    mimeType: "audio/webm;codecs=opus",
  });

  it.each([24 * MB, MAX_SEGMENT_BYTES])(
    "accepte et écrit en entier un segment de %i octets",
    async (size) => {
      const noteId = randomUUID();
      await expect(uploadSegmentBlob(segment(noteId, size))).resolves.toBe(
        `local:audio/${noteId}/0`,
      );
      expect((await stat(path.join(audioDir, noteId, "0"))).size).toBe(size);
    },
    60_000,
  );

  it.each([MAX_SEGMENT_BYTES + 1, 27 * MB])(
    "le serveur refuse %i octets sans demander de réessai",
    async (size) => {
      // Sans passer par le garde-fou du client : c'est le serveur qu'on éprouve.
      const response = await fetch(`/api/audio/${randomUUID()}/0`, {
        method: "PUT",
        headers: { "content-type": "audio/webm" },
        body: new Uint8Array(size),
      });
      expect(response.status).toBe(413);
      expect(await response.json()).toMatchObject({
        error: "PAYLOAD_TOO_LARGE",
        retryable: false,
      });
    },
    60_000,
  );
});
