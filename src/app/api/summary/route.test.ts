// @vitest-environment node
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MAX_SUMMARIES_PER_WINDOW, resetSummaryRateLimitForTests } from "@/lib/summary/rate-limit";
import { SUMMARY_TEMPLATE_IDS } from "@/lib/summary/types";
import { middleware } from "@/middleware";

import { POST } from "./route";

const NOTE_ID = "550e8400-e29b-41d4-a716-446655440000";
const fetchMock = vi.fn<typeof fetch>();

let ipCounter = 0;

function request(overrides: Record<string, unknown> = {}, ip = `10.8.0.${++ipCounter}`) {
  return new Request("http://localhost/api/summary", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": ip },
    body: JSON.stringify({
      noteId: NOTE_ID,
      text: "On décide de livrer vendredi. Marie envoie le devis.",
      template: "reunion",
      lang: "fr",
      ...overrides,
    }),
  });
}

function completion(content: string, finishReason = "stop") {
  return Response.json({
    choices: [{ finish_reason: finishReason, message: { content } }],
  });
}

function groqError(status: number, code: string, message = code, headers?: HeadersInit) {
  return Response.json({ error: { code, message } }, { status, headers });
}

function sentBody(call = 0) {
  return JSON.parse(fetchMock.mock.calls[call]![1]!.body as string) as {
    model: string;
    max_completion_tokens: number;
    messages: { content: string }[];
  };
}

describe("POST /api/summary", () => {
  beforeEach(() => {
    resetSummaryRateLimitForTests();
    fetchMock.mockReset();
    fetchMock.mockImplementation(async () => completion("## En bref\nOk."));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("GROQ_API_KEY", "sk-test");
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([
    ["reunion", "## Actions à faire"],
    ["entretien", "## À creuser"],
    ["idees", "une rubrique « ## » par thème"],
    ["cours", "## Notions clés"],
  ])("template %s", async (template, marker) => {
    const response = await POST(request({ template }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      noteId: NOTE_ID,
      template,
      summary: "## En bref\nOk.",
      lang: "fr",
      provider: "groq",
      model: "openai/gpt-oss-120b",
      parts: 1,
    });
    const [system, user] = sentBody().messages;
    expect(system!.content).toContain(marker);
    expect(system!.content).toContain("N'invente rien");
    expect(system!.content).toContain("français");
    expect(user!.content).toContain("Marie envoie le devis.");
  });

  it("couvre exactement quatre templates", () => {
    expect(SUMMARY_TEMPLATE_IDS).toHaveLength(4);
  });

  it("réussit après une erreur transitoire", async () => {
    fetchMock.mockResolvedValueOnce(groqError(503, "unavailable"));

    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("abandonne après 3 tentatives, réessayable", async () => {
    fetchMock.mockImplementation(async () => groqError(500, "boom"));

    const response = await POST(request());

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      error: "PROVIDER_UNAVAILABLE",
      retryable: true,
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("ne réessaie pas une erreur définitive (clé refusée)", async () => {
    fetchMock.mockImplementation(async () => groqError(401, "invalid_api_key"));

    const response = await POST(request());

    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({
      error: "SERVER_MISCONFIGURED",
      retryable: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("ne réessaie pas un quota journalier épuisé", async () => {
    fetchMock.mockImplementation(async () =>
      groqError(429, "rate_limit_exceeded", "Limit reached on tokens per day (TPD)"),
    );

    const response = await POST(request());

    expect(await response.json()).toMatchObject({
      error: "PROVIDER_QUOTA",
      retryable: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("n'attend pas un retry-after qui dépasse la durée de la fonction", async () => {
    fetchMock.mockImplementation(async () =>
      groqError(429, "rate_limit_exceeded", "tokens per minute", { "retry-after": "900" }),
    );

    const response = await POST(request());

    expect(await response.json()).toMatchObject({ error: "PROVIDER_QUOTA", retryable: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("modèle inconnu configuré : erreur de configuration, sans réessai", async () => {
    vi.stubEnv("SUMMARY_MODEL", "modele-perime");
    fetchMock.mockImplementation(async () => groqError(404, "model_not_found"));

    const response = await POST(request());

    expect(sentBody().model).toBe("modele-perime");
    expect(await response.json()).toMatchObject({
      error: "SERVER_MISCONFIGURED",
      retryable: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each(["GROQ_API_KEY", "SUMMARY_PROVIDER", "SUMMARY_TOKENS_PER_MINUTE"])(
    "%s absent ou invalide : erreur explicite, aucun appel",
    async (name) => {
      vi.stubEnv(name, name === "GROQ_API_KEY" ? "" : "bogus");

      const response = await POST(request());

      expect(response.status).toBe(500);
      expect(await response.json()).toMatchObject({ error: "SERVER_MISCONFIGURED" });
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("refuse une sortie coupée plutôt que de la rendre", async () => {
    fetchMock.mockImplementation(async () => completion("## En br", "length"));

    const response = await POST(request());

    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ retryable: false });
  });

  it("résume un transcript long par parties, sans en perdre, en respectant retry-after", async () => {
    vi.useFakeTimers();
    const text = "Une phrase ordinaire de réunion. ".repeat(1000);
    fetchMock.mockResolvedValueOnce(
      groqError(429, "rate_limit_exceeded", "tokens per minute", { "retry-after": "40" }),
    );

    const pending = POST(request({ text }));
    await vi.advanceTimersByTimeAsync(39_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    const response = await pending;

    const { parts } = (await response.json()) as { parts: number };
    expect(parts).toBeGreaterThan(1);
    // 1 refus, `parts` relevés de notes, 1 synthèse.
    expect(fetchMock).toHaveBeenCalledTimes(parts + 2);
    const sent = Array.from({ length: parts }, (_, i) =>
      sentBody(i + 1).messages[1]!.content.replace(/^<transcript>\n|\n<\/transcript>$/g, ""),
    ).join("");
    expect(sent).toBe(text);
    // Chaque requête tient dans les 8 000 tokens par minute.
    for (let i = 0; i < fetchMock.mock.calls.length; i += 1) {
      const body = sentBody(i);
      const chars = body.messages.reduce((n, m) => n + m.content.length, 0);
      expect(Math.ceil(chars / 3) + body.max_completion_tokens).toBeLessThanOrEqual(8000);
    }
  });

  it("refuse explicitement un transcript trop long, sans consommer de quota", async () => {
    const response = await POST(request({ text: "mot ".repeat(30_000) }));

    expect(response.status).toBe(413);
    const body = (await response.json()) as { message: string };
    expect(body).toMatchObject({ error: "PAYLOAD_TOO_LARGE", retryable: false });
    expect(body.message).toContain("30000 mots");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("avec un quota relevé, 2 h de parole passent en une requête", async () => {
    vi.stubEnv("SUMMARY_TOKENS_PER_MINUTE", "250000");

    const response = await POST(request({ text: "mot ".repeat(30_000) }));

    expect(await response.json()).toMatchObject({ parts: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("refuse un corps démesuré", async () => {
    const response = await POST(request({ text: "a".repeat(1024 * 1024) }));

    expect(response.status).toBe(413);
  });

  it.each([
    { noteId: "pas-un-uuid" },
    { text: "   " },
    { text: 42 },
    { template: "poeme" },
    { lang: "de" },
  ])("corps invalide %o", async (override) => {
    const response = await POST(request(override));

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "BAD_REQUEST", retryable: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("limite le débit par IP", async () => {
    for (let i = 0; i < MAX_SUMMARIES_PER_WINDOW; i += 1) {
      expect((await POST(request({}, "10.7.0.1"))).status).toBe(200);
    }

    const response = await POST(request({}, "10.7.0.1"));

    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ error: "RATE_LIMITED", retryable: true });
  });

  it("exige une session (middleware)", async () => {
    vi.stubEnv("AUTH_SECRET", "x".repeat(40));
    vi.stubEnv("APP_PASSWORD_HASH", "$2b$10$abcdefghijklmnopqrstuv");

    const response = await middleware(
      new NextRequest("http://localhost/api/summary", { method: "POST" }),
    );

    expect(response.status).toBe(401);
  });
});
