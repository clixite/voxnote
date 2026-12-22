import { readFile } from "node:fs/promises";

import { expect, test, type Page } from "@playwright/test";

import { login } from "./helpers/auth";
import { apiError, installBlobPipelineMocks } from "./helpers/blobMock";
import { readDbSnapshot } from "./helpers/db";
import { installFakeMicrophone } from "./helpers/fakeMic";
import { seedNotes, type SeedNote } from "./helpers/seed";

/**
 * [P4-5] Restitution : liste, lecture, édition, copie, partage, export, et
 * file d'envoi hors de l'accueil.
 *
 * Les notes sont écrites directement en IndexedDB (voir `helpers/seed.ts`),
 * puis lues par le vrai code. Seuls le jeton d'upload, Vercel Blob,
 * `/api/transcribe` et, là où c'est précisé, `DELETE /api/notes/{id}` sont
 * interceptés. Chaque test a son propre contexte navigateur, donc sa propre
 * base vide.
 *
 * Service worker bloqué : sans cela `page.route` ne voit pas de façon fiable
 * les requêtes d'une page contrôlée.
 */
test.use({ serviceWorkers: "block" });

const DAY = 86_400_000;
const BASE = Date.UTC(2026, 2, 10, 9, 0, 0);

function doneNote(id: string, texts: string[], createdAt = BASE): SeedNote {
  return {
    id,
    createdAt,
    status: "done",
    text: texts.join("\n\n"),
    segments: texts.map((text, seq) => ({ seq, status: "done", text })),
  };
}

/** `count` mots tous distincts : une troncature ou un doublon se voit. */
function words(count: number, segments: number): string[] {
  const all = Array.from({ length: count }, (_, i) => `mot${i}`);
  const size = Math.ceil(count / segments);
  return Array.from({ length: segments }, (_, s) => all.slice(s * size, (s + 1) * size).join(" "));
}

const textbox = (page: Page) => page.getByRole("textbox", { name: "Texte de la note" });
const copyButton = (page: Page) => page.getByRole("button", { name: "Copier le texte" });
const row = (page: Page, text: string) => page.getByRole("listitem").filter({ hasText: text });

/** Colle le presse-papiers RÉEL dans une zone neuve et renvoie ce qui y atterrit. */
async function readClipboardByPasting(page: Page): Promise<string> {
  await page.evaluate(() => {
    const area = document.createElement("textarea");
    area.id = "paste-probe";
    area.setAttribute("aria-label", "sonde presse-papiers");
    area.style.cssText = "position:fixed;top:0;left:0;z-index:9999;width:200px;height:100px";
    document.body.appendChild(area);
    area.focus();
  });
  const probe = page.getByRole("textbox", { name: "sonde presse-papiers" });
  await probe.press("ControlOrMeta+v");
  await expect(probe).not.toHaveValue("");
  const value = await probe.inputValue();
  await probe.evaluate((node) => node.remove());
  return value;
}

async function download(page: Page, button: string): Promise<{ name: string; content: string }> {
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: button }).click(),
  ]);
  return { name: file.suggestedFilename(), content: await readFile(await file.path(), "utf8") };
}

async function countFor(page: Page, noteId: string) {
  const db = await readDbSnapshot(page);
  return {
    notes: db.notes.filter((n) => n.id === noteId).length,
    segments: db.segments.filter((s) => s.noteId === noteId).length,
    transcripts: db.transcripts.filter((t) => t.noteId === noteId).length,
  };
}

const doneSegments = async (page: Page) =>
  (await readDbSnapshot(page)).segments.filter((s) => s.status === "done").length;

test.beforeEach(async ({ page, context, browserName }) => {
  // Le Chromium sans tête refuse le presse-papiers sans permission explicite ;
  // un vrai navigateur l'accorde sur un geste. WebKit ne connaît pas ces noms.
  if (browserName === "chromium") {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  }
  await login(page);
});

test.describe("Liste /notes", () => {
  test("1. ordre antéchronologique et titre tiré du texte", async ({ page }) => {
    await seedNotes(page, [
      doneNote("note-milieu", ["Bravo le budget du trimestre"], BASE - DAY),
      doneNote("note-recente", ["Charlie appeler le fournisseur demain"], BASE),
      doneNote("note-ancienne", ["Alpha liste des courses"], BASE - 5 * DAY),
    ]);
    await page.reload();

    const links = page.getByRole("listitem").getByRole("link");
    await expect(links).toHaveCount(3);
    await expect(links.nth(0)).toContainText("Charlie appeler le fournisseur demain");
    await expect(links.nth(1)).toContainText("Bravo le budget du trimestre");
    await expect(links.nth(2)).toContainText("Alpha liste des courses");
  });

  test("2. liste vide : état d'accueil, pas d'écran blanc", async ({ page }) => {
    await page.goto("/notes");
    await expect(page.getByRole("heading", { name: "Mes notes" })).toBeVisible();
    await expect(page.getByText(/pas encore de note|aucune note/i)).toBeVisible();
    await expect(page.getByRole("listitem")).toHaveCount(0);
    await page.getByRole("link", { name: /enregistrer une note/i }).click();
    await expect(page.getByRole("button", { name: /^enregistrer$/i })).toBeVisible();
  });

  test("3. chaque ligne ouvre réellement sa note", async ({ page }) => {
    const notes = [
      doneNote("note-a", ["Alpha premier contenu"], BASE),
      doneNote("note-b", ["Bravo deuxième contenu"], BASE - DAY),
      doneNote("note-c", ["Charlie troisième contenu"], BASE - 2 * DAY),
    ];
    await seedNotes(page, notes);
    await page.reload();

    for (const note of notes) {
      await row(page, note.text!).getByRole("link").click();
      await expect(page).toHaveURL(`/note/${note.id}`);
      await expect(textbox(page)).toHaveValue(note.text!);
      await page.getByRole("link", { name: /retour aux notes/i }).click();
      await expect(page).toHaveURL("/notes");
    }
  });

  test("4. suppression confirmée : note, segments et transcripts disparaissent d'IndexedDB (DELETE intercepté)", async ({
    page,
  }) => {
    const calls: string[] = [];
    await page.route("**/api/notes/*", async (route) => {
      calls.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
      await route.fulfill({ status: 200, json: { deletedBlobs: 2 } });
    });
    await seedNotes(page, [
      doneNote("a-supprimer", ["Alpha un", "Alpha deux"], BASE),
      doneNote("a-garder", ["Bravo un"], BASE - DAY),
    ]);
    await page.reload();

    const target = row(page, "Alpha un");
    await target.getByRole("button", { name: /supprimer/i }).click();
    // Annuler ne doit rien faire.
    await target.getByRole("button", { name: "Annuler" }).click();
    expect(calls).toEqual([]);
    expect(await countFor(page, "a-supprimer")).toEqual({ notes: 1, segments: 2, transcripts: 2 });

    await target.getByRole("button", { name: /supprimer/i }).click();
    await target.getByRole("button", { name: /confirmer/i }).click();
    await expect(page.getByRole("listitem")).toHaveCount(1);
    await expect.poll(() => countFor(page, "a-supprimer")).toEqual({ notes: 0, segments: 0, transcripts: 0 });
    expect(await countFor(page, "a-garder")).toEqual({ notes: 1, segments: 1, transcripts: 1 });
    expect(calls).toEqual(["DELETE /api/notes/a-supprimer"]);

    await page.reload();
    await expect(page.getByRole("listitem")).toHaveCount(1);
  });

  for (const refusal of ["502", "coupure", "serveur réel sans Blob"] as const) {
    test(`5. suppression refusée (${refusal}) : rien n'est supprimé en local`, async ({ page }) => {
      if (refusal !== "serveur réel sans Blob") {
        await page.route("**/api/notes/*", (route) =>
          refusal === "coupure"
            ? route.abort("internetdisconnected")
            : route.fulfill({
                status: 502,
                json: apiError("Stockage indisponible.", true, "PROVIDER_UNAVAILABLE"),
              }),
        );
      }
      await seedNotes(page, [doneNote("tenace", ["Alpha un", "Alpha deux"])]);
      await page.reload();

      const target = row(page, "Alpha un");
      await target.getByRole("button", { name: /supprimer/i }).click();
      const answered =
        refusal === "coupure"
          ? undefined
          : page.waitForResponse((r) => r.request().method() === "DELETE");
      await target.getByRole("button", { name: /confirmer/i }).click();
      if (answered) expect((await answered).ok()).toBe(false);

      await expect(target.getByRole("alert")).toBeVisible();
      expect(await countFor(page, "tenace")).toEqual({ notes: 1, segments: 2, transcripts: 2 });
      await page.reload();
      await expect(row(page, "Alpha un")).toBeVisible();
    });
  }
});

test.describe("Vue /note/{id}", () => {
  test("6. transcript assemblé dans l'ordre des seq", async ({ page }) => {
    const order = [11, 2, 0, 10, 1, 9, 3, 8, 4, 7, 5, 6];
    await seedNotes(page, [
      {
        id: "desordre",
        createdAt: BASE,
        status: "done",
        // Copie périmée : la vue doit assembler depuis les transcripts.
        text: "copie périmée",
        segments: order.map((seq) => ({ seq, status: "done", text: `passage ${seq}` })),
      },
    ]);
    await page.goto("/note/desordre");
    await expect(textbox(page)).toHaveValue(
      Array.from({ length: 12 }, (_, seq) => `passage ${seq}`).join("\n\n"),
    );
  });

  test("7+8. 10 000 mots : bouton atteignable sans scroll, presse-papiers complet", async ({ page }) => {
    const parts = words(10_000, 24);
    const expected = parts.join("\n\n");
    await seedNotes(page, [doneNote("longue", parts)]);
    await page.goto("/note/longue");
    await expect(textbox(page)).toHaveValue(expected);

    // 8. Position réelle, sans aucun défilement préalable.
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    const viewport = page.viewportSize()!;
    const box = (await copyButton(page).boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
    await expect(copyButton(page)).toBeInViewport({ ratio: 1 });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);

    // 7. Longueur et contenu de ce qui est réellement collé.
    await copyButton(page).click();
    await expect(page.getByRole("status")).toContainText(/copié/i);
    const pasted = (await readClipboardByPasting(page)).replace(/\r\n/g, "\n");
    expect(pasted.length).toBe(expected.length);
    expect(pasted.split(/\s+/)).toHaveLength(10_000);
    expect(pasted).toBe(expected);

    // Toujours atteignable après avoir défilé jusqu'en bas.
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await expect(copyButton(page)).toBeInViewport({ ratio: 1 });
  });

  test("9. édition conservée après rechargement complet", async ({ page }) => {
    await seedNotes(page, [doneNote("editable", ["Texte d'origine"])]);
    await page.goto("/note/editable");
    await textbox(page).fill("Texte corrigé à la main — été, ça, œuf");
    await expect.poll(async () => (await readDbSnapshot(page)).notes[0]?.text).toBe(
      "Texte corrigé à la main — été, ça, œuf",
    );
    await page.reload();
    await expect(textbox(page)).toHaveValue("Texte corrigé à la main — été, ça, œuf");
  });

  test("9 bis. édition puis départ immédiat (avant le debounce) par un lien", async ({ page }) => {
    await seedNotes(page, [doneNote("pressee", ["Texte d'origine"])]);
    await page.goto("/note/pressee");
    await textbox(page).fill("Saisie juste avant de partir");
    await page.getByRole("link", { name: /retour aux notes/i }).click();
    await expect(row(page, "Saisie juste avant de partir")).toBeVisible();
    await page.goto("/note/pressee");
    await expect(textbox(page)).toHaveValue("Saisie juste avant de partir");
  });

  test("9 ter. édition puis rechargement avant le debounce : la frappe survit", async ({ page }) => {
    test.fail(true, "BUG : l'écriture IndexedDB lancée au pagehide n'aboutit pas avant le déchargement.");
    await seedNotes(page, [doneNote("vite", ["Texte d'origine"])]);
    await page.goto("/note/vite");
    await expect(textbox(page)).toHaveValue("Texte d'origine");
    await textbox(page).fill("Tapé puis rechargé aussitôt");
    await page.reload();
    await expect(textbox(page)).toHaveValue("Tapé puis rechargé aussitôt", { timeout: 4000 });
  });

  test("10. partage avec navigator.share : titre et texte entiers ; annulation silencieuse", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { shared: unknown[]; abort?: boolean };
      w.shared = [];
      Object.defineProperty(navigator, "share", {
        configurable: true,
        value: async (data: unknown) => {
          w.shared.push(data);
          if (w.abort) throw new DOMException("annulé", "AbortError");
        },
      });
    });
    const parts = words(10_000, 4);
    await seedNotes(page, [doneNote("partage", parts)]);
    await page.goto("/note/partage");
    await expect(textbox(page)).toHaveValue(parts.join("\n\n"));

    const share = page.getByRole("button", { name: "Partager" });
    await share.click();
    const shared = await page.evaluate(
      () => (window as unknown as { shared: { title: string; text: string }[] }).shared,
    );
    expect(shared).toHaveLength(1);
    expect(shared[0]!.title).toBeTruthy();
    expect(shared[0]!.text).toBe(parts.join("\n\n"));

    await page.evaluate(() => ((window as unknown as { abort: boolean }).abort = true));
    await share.click();
    await expect(page.getByRole("link", { name: /e-mail/i })).toHaveCount(0);
  });

  for (const variant of ["absent", "en échec"] as const) {
    test(`10. partage, navigator.share ${variant} : repli mailto + presse-papiers`, async ({ page }) => {
      await page.addInitScript((mode) => {
        Object.defineProperty(navigator, "share", {
          configurable: true,
          value:
            mode === "absent"
              ? undefined
              : async () => {
                  throw new DOMException("refusé", "NotAllowedError");
                },
        });
      }, variant);
      await seedNotes(page, [doneNote("repli", ["Bonjour à toute l'équipe & merci"])]);
      await page.goto("/note/repli");
      await expect(textbox(page)).toHaveValue(/Bonjour/);
      await page.getByRole("button", { name: "Partager" }).click();

      const mail = page.getByRole("link", { name: /e-mail/i });
      await expect(mail).toBeVisible();
      const href = (await mail.getAttribute("href"))!;
      expect(href.startsWith("mailto:?subject=")).toBe(true);
      expect(decodeURIComponent(href.split("&body=")[1]!)).toBe("Bonjour à toute l'équipe & merci");
      expect(await readClipboardByPasting(page)).toBe("Bonjour à toute l'équipe & merci");
    });
  }

  test("11. export .txt et .md : vrais téléchargements, contenu exact", async ({ page }) => {
    const parts = words(10_000, 8);
    parts[0] = `Élève à l'été ${parts[0]}`;
    const expected = parts.join("\n\n");
    await seedNotes(page, [doneNote("export", parts)]);
    await page.goto("/note/export");
    await expect(textbox(page)).toHaveValue(expected);

    const txt = await download(page, "Exporter en .txt");
    expect(txt.name).toMatch(/^[a-z0-9-]+\.txt$/);
    expect(txt.content).toBe(expected);

    const md = await download(page, "Exporter en .md");
    expect(md.name).toMatch(/^[a-z0-9-]+\.md$/);
    expect(md.content.startsWith("# ")).toBe(true);
    expect(md.content.endsWith(`\n\n${expected}\n`)).toBe(true);
  });

  test("12. note inexistante : message clair et retour possible", async ({ page }) => {
    await page.goto("/note/nexiste-pas");
    await expect(page.getByRole("heading", { name: /introuvable/i })).toBeVisible();
    await expect(textbox(page)).toHaveCount(0);
    await page.getByRole("link", { name: /retour aux notes/i }).click();
    await expect(page).toHaveURL("/notes");
  });

  test("13. passage en erreur : avertissement à l'écran, à la copie et dans les exports", async ({
    page,
  }) => {
    await seedNotes(page, [
      {
        id: "trouee",
        createdAt: BASE,
        status: "partial",
        text: "début\n\nfin",
        segments: [
          { seq: 0, status: "done", text: "début" },
          { seq: 1, status: "error", error: "Audio illisible." },
          { seq: 2, status: "done", text: "fin" },
        ],
      },
    ]);
    // La file retente les segments en erreur à chaque chargement.
    const mock = await installBlobPipelineMocks(page);
    mock.setTranscribeHandler(() => ({ ok: false, status: 422, body: apiError("Audio illisible.", false) }));
    await page.goto("/note/trouee");

    await expect(page.getByTestId("incomplete-notice")).toBeVisible();
    await expect(page.getByTestId("incomplete-notice")).toContainText(/incomplet/i);
    await expect(textbox(page)).toHaveValue("début\n\nfin");
    await expect(textbox(page)).toHaveAttribute("readonly", "");
    await copyButton(page).click();
    await expect(page.getByRole("status")).toContainText(/partiel|incomplet/i);
    expect((await download(page, "Exporter en .txt")).content).toMatch(/incompl/i);
    expect((await download(page, "Exporter en .md")).content).toMatch(/incompl/i);
  });

  test("13 bis. transcription encore en cours : averti, puis complété sans recharger", async ({
    page,
  }) => {
    const mock = await installBlobPipelineMocks(page);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    mock.setTranscribeHandler(async (info) => {
      await gate;
      return { ok: true, text: `suite ${info.seq}` };
    });
    await seedNotes(page, [
      {
        id: "en-route",
        createdAt: BASE,
        status: "processing",
        segments: [
          { seq: 0, status: "done", text: "début" },
          { seq: 1, status: "uploaded" },
        ],
      },
    ]);
    await page.goto("/note/en-route");
    await expect(page.getByTestId("incomplete-notice")).toBeVisible();
    await expect(textbox(page)).toHaveValue("début");
    await expect(textbox(page)).toHaveAttribute("readonly", "");

    release();
    await expect(textbox(page)).toHaveValue("début\n\nsuite 1", { timeout: 15_000 });
    await expect(page.getByTestId("incomplete-notice")).toHaveCount(0);
  });

  test("note sans aucune parole : copie, partage et export désactivés", async ({ page }) => {
    await seedNotes(page, [doneNote("muette", [""])]);
    await page.goto("/note/muette");
    await expect(textbox(page)).toHaveValue("");
    for (const name of ["Copier le texte", "Partager", "Exporter en .txt", "Exporter en .md"]) {
      await expect(page.getByRole("button", { name })).toBeDisabled();
    }
  });
});

test.describe("14. La file tourne hors de l'accueil", () => {
  const backlog = (): SeedNote => ({
    id: "arriere",
    createdAt: BASE,
    status: "processing",
    // Plus que la concurrence (3) : des lots entiers restent à lancer après la navigation.
    segments: Array.from({ length: 7 }, (_, seq) => ({ seq, status: "local" as const })),
  });
  const expectedText = Array.from({ length: 7 }, (_, seq) => `Texte transcrit segment ${seq}`).join("\n\n");

  for (const destination of ["/notes", "/note/arriere"]) {
    test(`chargement direct de ${destination} : les segments avancent`, async ({ page }) => {
      const mock = await installBlobPipelineMocks(page);
      await seedNotes(page, [backlog()]);
      await page.goto(destination);
      await expect.poll(() => doneSegments(page), { timeout: 20_000 }).toBe(7);
      expect(mock.transcribeCallCount).toBe(7);
    });
  }

  test("départ de l'accueil en cours de traitement (navigation interne) : aucun arrêt, aucun doublon", async ({
    page,
  }) => {
    const mock = await installBlobPipelineMocks(page);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    mock.setTranscribeHandler(async (info) => {
      await gate;
      return { ok: true, text: `Texte transcrit segment ${info.seq}` };
    });
    await seedNotes(page, [backlog()]);
    await page.goto("/");
    await expect.poll(() => mock.transcribeCallCount).toBe(3);
    await page.evaluate(() => ((window as unknown as { sameDocument: boolean }).sameDocument = true));

    await page.getByRole("link", { name: "Mes notes" }).click();
    await expect(page).toHaveURL("/notes");
    await page.getByRole("listitem").getByRole("link").click();
    await expect(page).toHaveURL("/note/arriere");
    expect(await doneSegments(page)).toBe(0);
    release();

    await expect(textbox(page)).toHaveValue(expectedText, { timeout: 20_000 });
    expect(await doneSegments(page)).toBe(7);
    expect(mock.transcribeCallCount).toBe(7);
    expect(mock.blobPutCallCount).toBe(7);
    expect(
      await page.evaluate(() => (window as unknown as { sameDocument?: boolean }).sameDocument),
    ).toBe(true);
  });

  test("enregistrement réel puis départ vers /notes avant la fin du traitement (chromium)", async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", "MediaRecorder absent du WebKit de cet environnement.");
    const mock = await installBlobPipelineMocks(page);
    await installFakeMicrophone(page);
    mock.setTranscribeDelayMs(() => 3000);
    await page.goto("/");
    await page.getByRole("button", { name: /^enregistrer$/i }).click();
    // Enregistrement d'environ 2 secondes (durée réelle voulue, pas une attente d'état).
    await expect(page.getByRole("timer").or(page.getByText(/00:0[2-9]/)).first()).toContainText(/0[2-9]/);
    await page.getByRole("button", { name: /arrêter l'enregistrement/i }).click();
    await expect.poll(async () => (await readDbSnapshot(page)).segments.length).toBe(1);
    await page.getByRole("link", { name: "Mes notes" }).click();
    await expect(page).toHaveURL("/notes");
    await expect
      .poll(async () => (await readDbSnapshot(page)).notes[0]?.status, { timeout: 20_000 })
      .toBe("done");
  });

  test("la liste reflète la fin du traitement sans rechargement", async ({ page }) => {
    test.fail(true, "BUG : NoteList ne relit la base qu'au focus/visibilité, l'état affiché reste figé.");
    const mock = await installBlobPipelineMocks(page);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    mock.setTranscribeHandler(async () => {
      await gate;
      return { ok: true, text: "Résultat arrivé pendant la lecture" };
    });
    await seedNotes(page, [
      { id: "vivante", createdAt: BASE, status: "processing", segments: [{ seq: 0, status: "uploaded" }] },
    ]);
    await page.reload();
    await expect(page.getByRole("listitem")).toHaveCount(1);
    release();
    await expect.poll(async () => (await readDbSnapshot(page)).notes[0]?.status).toBe("done");
    await expect(row(page, "Résultat arrivé pendant la lecture")).toBeVisible({ timeout: 8_000 });
  });

  test("supprimer pendant un envoi ne laisse pas partir d'audio après le DELETE", async ({ page }) => {
    test.fail(true, "BUG RGPD : l'envoi en vol continue après la suppression serveur, audio orphelin.");
    const mock = await installBlobPipelineMocks(page);
    mock.setTokenDelayMs(() => 4000);
    let putsAtDelete = -1;
    await page.route("**/api/notes/*", async (route) => {
      putsAtDelete = mock.blobPutCallCount;
      await route.fulfill({ status: 200, json: { deletedBlobs: 0 } });
    });
    await seedNotes(page, [
      { id: "en-vol", createdAt: BASE, status: "processing", segments: [{ seq: 0, status: "local" }] },
    ]);
    await page.reload();
    await expect.poll(() => mock.tokenCallCount).toBe(1);

    const target = page.getByRole("listitem");
    await target.getByRole("button", { name: /supprimer/i }).click();
    await target.getByRole("button", { name: /confirmer/i }).click();
    await expect(page.getByRole("listitem")).toHaveCount(0);
    expect(putsAtDelete).toBe(0);

    // Laisse au jeton le temps d'arriver : aucun PUT ne devrait suivre.
    const orphan = await page
      .waitForRequest("https://vercel.com/api/blob/**", { timeout: 8_000 })
      .then(() => true, () => false);
    expect(orphan, "audio envoyé au stockage après la suppression").toBe(false);
  });
});
