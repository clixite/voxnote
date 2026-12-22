// @vitest-environment node
/** La réponse de `/api/config` ne doit jamais sortir d'un cache du service worker. */
import { NetworkOnly, type RuntimeCaching } from "serwist";
import { afterEach, expect, it, vi } from "vitest";

const captured = vi.hoisted(() => ({ rules: [] as unknown[] }));

vi.mock("serwist", async (importOriginal) => ({
  ...(await importOriginal<typeof import("serwist")>()),
  Serwist: class {
    constructor(options: { runtimeCaching: unknown[] }) {
      captured.rules = options.runtimeCaching;
    }
    addEventListeners() {}
  },
}));
// En test, le vrai `defaultCache` est celui du développement : on met à sa place
// la règle de production qui attraperait la route.
vi.mock("@serwist/next/worker", () => ({
  defaultCache: [{ matcher: /\/api\/.*/, handler: "cache-des-api" }],
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

it("passe par le réseau seul, avant les règles par défaut", async () => {
  vi.stubGlobal("self", {});
  await import("@/app/sw");

  const [first] = captured.rules as RuntimeCaching[];
  const matcher = first!.matcher as (options: {
    sameOrigin: boolean;
    url: URL;
  }) => boolean;

  expect(first!.handler).toBeInstanceOf(NetworkOnly);
  expect(matcher({ sameOrigin: true, url: new URL("https://app.test/api/config") })).toBe(true);
  expect(matcher({ sameOrigin: true, url: new URL("https://app.test/api/notes") })).toBe(false);
});
