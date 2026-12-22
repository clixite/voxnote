// @vitest-environment node
/**
 * `/api/config` sur un vrai serveur construit : un test de handler ne voit pas
 * le middleware, ni une réponse figée au build.
 *
 * Ignoré par défaut. Après `pnpm build` :
 *   VOXNOTE_LIVE_SERVER=1 pnpm vitest run src/app/api/config/live.test.ts
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type AddressInfo } from "node:net";

import bcrypt from "bcryptjs";
import { afterEach, describe, expect, it, vi } from "vitest";

const PASSWORD = "mot-de-passe-de-test";

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  server.close();
  return port;
}

describe.runIf(process.env.VOXNOTE_LIVE_SERVER)("GET /api/config, serveur construit", () => {
  let server: ChildProcess | undefined;

  afterEach(async () => {
    if (!server || server.exitCode !== null) return;
    const exited = new Promise((resolve) => server!.once("exit", resolve));
    server.kill();
    await exited;
  });

  async function start(audioStorage: string): Promise<string> {
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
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
          AUDIO_STORAGE: audioStorage,
          AUDIO_DIR: "/tmp/voxnote-config-live",
        },
      },
    );
    await vi.waitFor(() => fetch(`${base}/login`), { timeout: 30_000, interval: 250 });
    return base;
  }

  async function signIn(base: string): Promise<RequestInit> {
    const login = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify({ password: PASSWORD }),
    });
    expect(login.status).toBe(204);
    return { headers: { cookie: login.headers.getSetCookie()[0]!.split(";")[0]! } };
  }

  it.each(["local", "vercel"])(
    "annonce %s à une session valide, rien à un anonyme",
    async (mode) => {
      // Même build pour les deux modes : la valeur est bien lue à l'exécution.
      const base = await start(mode);

      const anonymous = await fetch(`${base}/api/config`);
      expect(anonymous.status).toBe(401);
      expect(await anonymous.json()).toEqual({
        error: "UNAUTHENTICATED",
        message: "Session expirée. Reconnecte-toi.",
        retryable: false,
      });

      const response = await fetch(`${base}/api/config`, await signIn(base));
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual({ audioStorage: mode });
    },
    60_000,
  );

  it("configuration invalide : 500 explicite", async () => {
    const base = await start("s3");
    const response = await fetch(`${base}/api/config`, await signIn(base));

    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({
      error: "SERVER_MISCONFIGURED",
      retryable: false,
    });
  }, 60_000);
});
