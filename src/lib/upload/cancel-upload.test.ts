// @vitest-environment node
/**
 * Séquence du QA contre le VRAI `@vercel/blob/client` et un vrai serveur HTTP
 * local : jeton lent, annulation pendant le vol, aucun `PUT` d'audio ensuite.
 */
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createMemoryNoteStore } from "@/lib/store/memory";

import { NoteCancellations } from "./cancellation";
import { UploadQueue } from "./queue";
import { forgetAudioStorageMode } from "./storageMode";
import { uploadSegmentBlob } from "./transport";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  forgetAudioStorageMode();
});

async function startServer() {
  const received: string[] = [];
  const pendingTokens: ServerResponse[] = [];
  const server = createServer((request, response) => {
    request.resume();
    if (request.url === "/api/audio/probe/0") {
      response.statusCode = 404;
      response.end(JSON.stringify({ error: "BAD_REQUEST", message: "x", retryable: false }));
      return;
    }
    received.push(`${request.method} ${request.url}`);
    if (request.url === "/api/blob/upload-token") {
      pendingTokens.push(response);
      return;
    }
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ url: "https://blob.example/x" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  vi.stubGlobal("location", new URL(url));
  // Node n'accepte pas les URL relatives : on les résout comme un navigateur.
  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", (input: string, init?: RequestInit) =>
    realFetch(new URL(input, url), init),
  );
  vi.stubEnv("NEXT_PUBLIC_VERCEL_BLOB_API_URL", `${url}/blob`);

  return {
    received,
    deliverTokens() {
      for (const response of pendingTokens.splice(0)) {
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ clientToken: "vercel_blob_client_store_jeton" }));
      }
    },
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}

async function setup() {
  const store = createMemoryNoteStore();
  const note = await store.createNote({ lang: "fr" });
  await store.updateNote(note.id, { status: "processing" });
  await store.appendSegment({
    noteId: note.id,
    seq: 0,
    blob: new Blob(["audio"]),
    mimeType: "audio/webm",
    durationMs: 1000,
  });
  const queue = new UploadQueue({
    store,
    uploadSegment: uploadSegmentBlob,
    transcribeSegment: async () => ({ text: "ok", provider: "groq" }),
    cancellations: new NoteCancellations(),
    isOnline: () => true,
  });
  return { queue, noteId: note.id };
}

describe("annulation pendant la demande de jeton", () => {
  it("témoin : sans annulation, le PUT de l'audio part bien", async () => {
    const server = await startServer();
    const { queue } = await setup();
    const done = queue.start();
    await vi.waitFor(() => expect(server.received).toHaveLength(1));
    server.deliverTokens();
    await done;

    expect(server.received.filter((line) => line.startsWith("PUT "))).toHaveLength(1);
    queue.stop();
    server.close();
  });

  it("aucune requête d'upload ne part après", async () => {
    const server = await startServer();
    const { queue, noteId } = await setup();
    const done = queue.start();
    await vi.waitFor(() => expect(server.received).toHaveLength(1));

    const cancelled = queue.cancelNote(noteId);
    server.deliverTokens();
    await cancelled;
    await done;

    expect(server.received).toEqual(["POST /api/blob/upload-token"]);
    queue.stop();
    server.close();
  });
});
