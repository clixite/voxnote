// @vitest-environment node
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BlobConfigError } from "./env";
import { localRefFor, writeSegment } from "./local";
import { deleteBlobs, getBlobStream, headBlob, listBlobsByPrefix } from "./store";

const NOTE_ID = "3fa85f64-5717-4562-b3fc-2c963f66afa6";

let sandbox = "";
let audioDir = "";
let outside = "";

/** Tout ce que contient le bac à sable, pour prouver que rien n'a fui. */
async function tree(): Promise<string[]> {
  return (await readdir(sandbox, { recursive: true })).sort();
}

beforeEach(async () => {
  sandbox = await mkdtemp(path.join(tmpdir(), "voxnote-local-"));
  audioDir = path.join(sandbox, "audio");
  outside = path.join(sandbox, "outside");
  await mkdir(audioDir);
  await mkdir(outside);
  await writeFile(path.join(outside, "0"), "secret");
  vi.stubEnv("AUDIO_STORAGE", "local");
  vi.stubEnv("AUDIO_DIR", audioDir);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(sandbox, { recursive: true, force: true });
});

const HOSTILE_NOTE_IDS = [
  "..",
  "../outside",
  "..%2Foutside",
  "%2e%2e",
  "/etc",
  `${NOTE_ID}/../../outside`,
  `..\\outside`,
  `${NOTE_ID}\0`,
  `${NOTE_ID}\n`,
];

const HOSTILE_REFS = [
  "local:audio/../outside/0",
  "local:audio/%2e%2e/0",
  `local:audio/${NOTE_ID}/../../outside/0`,
  `local:audio/${NOTE_ID}/..`,
  `local:audio/${NOTE_ID}/0\0`,
  `local:audio/${NOTE_ID}//0`,
  `local:../outside/0`,
  `local:/etc/passwd`,
  "file:///etc/passwd",
  "/etc/passwd",
  `audio/${NOTE_ID}/0`,
  "https://store.private.blob.vercel-storage.com/audio/x/0",
];

describe("traversée de chemin", () => {
  it.each(HOSTILE_NOTE_IDS)("écriture refusée pour le noteId %j, rien n'est créé", async (noteId) => {
    const before = await tree();
    await expect(writeSegment(noteId, 0, new Uint8Array([1]))).rejects.toThrow();
    expect(await tree()).toEqual(before);
  });

  it.each([-1, 1.5, Number.NaN, 1e21])("écriture refusée pour seq %j", async (seq) => {
    const before = await tree();
    await expect(writeSegment(NOTE_ID, seq, new Uint8Array([1]))).rejects.toThrow();
    expect(await tree()).toEqual(before);
  });

  it.each(HOSTILE_REFS)("lecture et suppression refusées pour %j", async (ref) => {
    await writeSegment(NOTE_ID, 0, new Uint8Array([1]));
    const before = await tree();

    expect(await getBlobStream(ref)).toBeNull();
    await expect(headBlob(ref)).rejects.toMatchObject({ name: "BlobNotFoundError" });
    await deleteBlobs([ref]);

    expect(await tree()).toEqual(before);
  });

  it.each(["audio/../", "audio/../outside/", "", "audio/x/"])("préfixe %j refusé", async (prefix) => {
    await expect(listBlobsByPrefix(prefix)).rejects.toThrow();
  });

  it("un dossier de note qui est un lien vers l'extérieur n'est ni lu, ni écrit, ni vidé", async () => {
    await symlink(outside, path.join(audioDir, NOTE_ID));
    const ref = localRefFor(NOTE_ID, 0);

    await expect(writeSegment(NOTE_ID, 0, new Uint8Array([1]))).rejects.toThrow();
    expect(await getBlobStream(ref)).toBeNull();
    expect(await listBlobsByPrefix(`audio/${NOTE_ID}/`)).toEqual([]);
    await deleteBlobs([ref]);

    expect(await readFile(path.join(outside, "0"), "utf8")).toBe("secret");
    expect(await readdir(outside)).toEqual(["0"]);
  });

  it("un segment qui est un lien n'est pas lu ; le réécrire ne touche pas sa cible", async () => {
    await mkdir(path.join(audioDir, NOTE_ID));
    await symlink(path.join(outside, "0"), path.join(audioDir, NOTE_ID, "0"));
    const ref = localRefFor(NOTE_ID, 0);

    expect(await getBlobStream(ref)).toBeNull();
    await expect(headBlob(ref)).rejects.toMatchObject({ name: "BlobNotFoundError" });
    await writeSegment(NOTE_ID, 0, new Uint8Array([1]));

    expect(await readFile(path.join(outside, "0"), "utf8")).toBe("secret");
  });
});

describe("stockage local", () => {
  it("écrit sous {AUDIO_DIR}/{noteId}/{seq}, sans fichier temporaire restant", async () => {
    await writeSegment(NOTE_ID, 2, new Uint8Array([7]));
    expect(await readdir(path.join(audioDir, NOTE_ID))).toEqual(["2"]);
  });

  it("la suppression emporte aussi une écriture interrompue, puis le dossier", async () => {
    await writeSegment(NOTE_ID, 0, new Uint8Array([1]));
    const temp = `.1.${"0".repeat(8)}-0000-0000-0000-${"0".repeat(12)}.tmp`;
    await writeFile(path.join(audioDir, NOTE_ID, temp), "audio partiel");

    const files = await listBlobsByPrefix(`audio/${NOTE_ID}/`);
    await deleteBlobs(files.map((file) => file.url));

    expect(files).toHaveLength(2);
    expect(await readdir(audioDir)).toEqual([]);
  });

  it("dossier pas encore créé : liste vide, pas d'erreur", async () => {
    await rm(audioDir, { recursive: true });
    expect(await listBlobsByPrefix("audio/")).toEqual([]);
    expect(await listBlobsByPrefix(`audio/${NOTE_ID}/`)).toEqual([]);
  });

  it.each(["", "relatif/audio"])("AUDIO_DIR %j → erreur de configuration", async (dir) => {
    vi.stubEnv("AUDIO_DIR", dir);
    await expect(listBlobsByPrefix("audio/")).rejects.toThrow(BlobConfigError);
  });

  it("AUDIO_STORAGE inconnu → erreur, jamais un repli sur un autre stockage", async () => {
    vi.stubEnv("AUDIO_STORAGE", "Local");
    await expect(listBlobsByPrefix("audio/")).rejects.toThrow(BlobConfigError);
  });
});
