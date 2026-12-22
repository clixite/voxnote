// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

import { GET } from "./route";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("GET /api/config", () => {
  it.each([
    ["local", "local"],
    ["vercel", "vercel"],
    ["", "vercel"],
  ])("AUDIO_STORAGE=%j → %s, jamais mis en cache", async (value, expected) => {
    vi.stubEnv("AUDIO_STORAGE", value);
    vi.stubEnv("AUDIO_DIR", "/var/lib/voxnote");

    const response = GET();

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ audioStorage: expected });
  });

  it.each([
    ["valeur inconnue", "Local", "/var/lib/voxnote"],
    ["local sans AUDIO_DIR", "local", ""],
    ["local avec AUDIO_DIR relatif", "local", "audio"],
  ])("%s → 500 explicite, aucun mode par défaut", async (_label, storage, dir) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("AUDIO_STORAGE", storage);
    vi.stubEnv("AUDIO_DIR", dir);

    const response = GET();

    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body).toMatchObject({ error: "SERVER_MISCONFIGURED", retryable: false });
    expect(body).not.toHaveProperty("audioStorage");
  });
});
