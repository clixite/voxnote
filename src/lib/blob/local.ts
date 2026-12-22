/**
 * Stockage audio sur le disque du serveur (`AUDIO_STORAGE=local`), sous
 * `{AUDIO_DIR}/{noteId}/{seq}`. Appelé uniquement par `./store.ts`.
 *
 * Il n'y a pas d'URL : un segment est désigné par la référence
 * `local:audio/{noteId}/{seq}`, qui prend la place de l'URL du blob Vercel.
 * Aucune référence reçue n'est utilisée comme chemin : elle est décomposée,
 * chaque morceau est validé, puis le chemin est reconstruit ici et son
 * confinement dans `AUDIO_DIR` vérifié après résolution.
 */
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, rename, rm, rmdir } from "node:fs/promises";
import path from "node:path";

import { getAudioDir } from "./env";
import type { BlobFile } from "./store";
import { AUDIO_PREFIX, blobPathFor, isValidNoteId } from "./validation";

const REF_PREFIX = "local:";

const SEGMENT_NAME = /^(0|[1-9]\d{0,5})$/;
/** Écriture interrompue : contient de l'audio, donc listée et purgée comme un segment. */
const TEMP_NAME = /^\.(0|[1-9]\d{0,5})\.[0-9a-f-]{36}\.tmp$/;

export function localRefFor(noteId: string, seq: number): string {
  return `${REF_PREFIX}${blobPathFor(noteId, seq)}`;
}

/** Même `name` que l'erreur du SDK : `translateBlobError` la classe déjà. */
function notFound(): Error {
  const error = new Error("Segment audio introuvable.");
  error.name = "BlobNotFoundError";
  return error;
}

function hasCode(error: unknown, ...codes: string[]): boolean {
  return codes.includes((error as NodeJS.ErrnoException).code ?? "");
}

function resolveInside(root: string, ...parts: string[]): string {
  const resolved = path.resolve(root, ...parts);
  const relative = path.relative(root, resolved);
  if (
    relative === "" ||
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw notFound();
  }
  return resolved;
}

function parseRef(ref: string): { noteId: string; name: string } {
  if (!ref.startsWith(REF_PREFIX)) throw notFound();
  const [prefix, noteId, name, ...rest] = ref.slice(REF_PREFIX.length).split("/");
  if (
    `${prefix}/` !== AUDIO_PREFIX ||
    rest.length > 0 ||
    !noteId ||
    !name ||
    !isValidNoteId(noteId) ||
    !(SEGMENT_NAME.test(name) || TEMP_NAME.test(name))
  ) {
    throw notFound();
  }
  return { noteId, name };
}

/**
 * `false` si le dossier n'existe pas, ou si ce n'est pas un vrai dossier : un
 * lien symbolique placé là mènerait hors d'`AUDIO_DIR`.
 */
async function isRealDirectory(dir: string): Promise<boolean> {
  try {
    return (await lstat(dir)).isDirectory();
  } catch (error) {
    if (hasCode(error, "ENOENT")) return false;
    throw error;
  }
}

async function resolveRef(ref: string): Promise<{ dir: string; file: string; pathname: string }> {
  const { noteId, name } = parseRef(ref);
  const root = getAudioDir();
  const dir = resolveInside(root, noteId);
  if (!(await isRealDirectory(dir))) throw notFound();
  return { dir, file: resolveInside(root, noteId, name), pathname: `${AUDIO_PREFIX}${noteId}/${name}` };
}

/** Écrit (ou réécrit) un segment et renvoie sa référence. */
export async function writeSegment(noteId: string, seq: number, bytes: Uint8Array): Promise<string> {
  const name = String(seq);
  if (!isValidNoteId(noteId) || !SEGMENT_NAME.test(name)) throw notFound();

  const root = getAudioDir();
  const dir = resolveInside(root, noteId);
  await mkdir(dir, { recursive: true, mode: 0o750 });
  if (!(await isRealDirectory(dir))) throw notFound();

  // Fichier temporaire puis renommage : jamais de segment tronqué sous son nom
  // définitif, et un lien symbolique à cet emplacement est remplacé, pas suivi.
  const temp = resolveInside(root, noteId, `.${name}.${randomUUID()}.tmp`);
  try {
    const handle = await open(temp, "wx", 0o640);
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp, resolveInside(root, noteId, name));
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
  return localRefFor(noteId, seq);
}

export async function headSegment(ref: string): Promise<{ pathname: string }> {
  const { file, pathname } = await resolveRef(ref);
  try {
    if (!(await lstat(file)).isFile()) throw notFound();
  } catch (error) {
    if (hasCode(error, "ENOENT")) throw notFound();
    throw error;
  }
  return { pathname };
}

/** `null` si le segment n'existe pas, comme `get()` du SDK Vercel. */
export async function readSegment(ref: string): Promise<Uint8Array<ArrayBuffer> | null> {
  try {
    const { file } = await resolveRef(ref);
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      return new Uint8Array(await handle.readFile());
    } finally {
      await handle.close();
    }
  } catch (error) {
    if ((error as Error).name === "BlobNotFoundError" || hasCode(error, "ENOENT", "ELOOP")) {
      return null;
    }
    throw error;
  }
}

async function listNote(root: string, noteId: string): Promise<BlobFile[]> {
  const dir = resolveInside(root, noteId);
  if (!(await isRealDirectory(dir))) return [];

  const files: BlobFile[] = [];
  for (const name of await readdir(dir)) {
    if (!SEGMENT_NAME.test(name) && !TEMP_NAME.test(name)) continue;
    try {
      const stats = await lstat(path.join(dir, name));
      if (!stats.isFile()) continue;
      const pathname = `${AUDIO_PREFIX}${noteId}/${name}`;
      files.push({ url: `${REF_PREFIX}${pathname}`, pathname, uploadedAt: stats.mtime });
    } catch (error) {
      // Supprimé entre la lecture du dossier et maintenant.
      if (!hasCode(error, "ENOENT")) throw error;
    }
  }
  return files;
}

/** Une page par note. `prefix` : `audio/` ou `audio/{noteId}/`. */
export async function* listSegmentPages(prefix: string): AsyncGenerator<BlobFile[]> {
  const root = getAudioDir();

  if (prefix !== AUDIO_PREFIX) {
    const noteId = prefix.slice(AUDIO_PREFIX.length, -1);
    if (prefix !== `${AUDIO_PREFIX}${noteId}/` || !isValidNoteId(noteId)) throw notFound();
    yield await listNote(root, noteId);
    return;
  }

  let names: string[];
  try {
    names = await readdir(root);
  } catch (error) {
    // Aucun segment encore écrit.
    if (hasCode(error, "ENOENT")) return;
    throw error;
  }
  for (const noteId of names) {
    if (isValidNoteId(noteId)) yield await listNote(root, noteId);
  }
}

export async function deleteSegments(refs: string[]): Promise<void> {
  const dirs = new Set<string>();
  for (const ref of refs) {
    let target;
    try {
      target = await resolveRef(ref);
    } catch (error) {
      // Dossier déjà parti : rien à supprimer.
      if ((error as Error).name === "BlobNotFoundError") continue;
      throw error;
    }
    await rm(target.file, { force: true });
    dirs.add(target.dir);
  }
  // Ménage du dossier de la note ; il reste en place s'il n'est pas vide.
  for (const dir of dirs) {
    await rmdir(dir).catch(() => undefined);
  }
}
