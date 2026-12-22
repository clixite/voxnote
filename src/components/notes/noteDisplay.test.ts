import { describe, expect, it } from "vitest";

import type { Note } from "@/types/notes";

import { formatNoteDate, getNoteStateDisplay, getNoteTitle } from "./noteDisplay";

const createdAt = new Date(2026, 2, 5, 14, 30).getTime();

function note(patch: Partial<Note> = {}): Note {
  return {
    id: "n1",
    createdAt,
    updatedAt: createdAt,
    title: new Date(createdAt).toISOString(),
    lang: "auto",
    durationMs: 0,
    status: "done",
    ...patch,
  };
}

const title = (n: Note) => getNoteTitle(n, getNoteStateDisplay(n, false));

describe("getNoteTitle", () => {
  it("compose la date en français et les premiers mots du texte", () => {
    const result = title(note({ text: "Penser à rappeler le plombier demain matin avant neuf heures" }));
    expect(result).toContain("5 mars");
    expect(result).toMatch(/— Penser à rappeler le plombier demain…$/);
  });

  it("garde un titre saisi par l'utilisateur", () => {
    expect(title(note({ title: "Courses", text: "du pain" }))).toBe("Courses");
  });

  it.each([
    ["processing", "Texte pas encore prêt"],
    ["error", "Transcription impossible"],
    ["done", "Aucune parole détectée"],
    ["partial", "Texte incomplet"],
    ["recording", "Enregistrement non terminé"],
  ] as const)("sans texte, dit où en est la note (%s)", (status, fallback) => {
    expect(title(note({ status }))).toContain(`— ${fallback}`);
  });

  it("ajoute l'année pour une note d'une autre année", () => {
    expect(formatNoteDate(createdAt, new Date(2027, 0, 1).getTime())).toContain("2026");
  });
});

describe("getNoteStateDisplay", () => {
  it("donne un libellé et une icône différents à chaque état", () => {
    const states = (["processing", "done", "partial", "error", "recording"] as const).map(
      (status) => getNoteStateDisplay(note({ status }), false),
    );
    states.push(getNoteStateDisplay(note({ status: "recording" }), true));
    expect(new Set(states.map((s) => s.label)).size).toBe(6);
    expect(new Set(states.map((s) => s.icon)).size).toBe(6);
  });
});
