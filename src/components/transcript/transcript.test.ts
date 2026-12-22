import { describe, expect, it } from "vitest";

import type { Note, Transcript } from "@/types/notes";

import {
  buildMailto,
  buildMarkdown,
  buildTxt,
  displayTitle,
  exportFileName,
  resolveNoteText,
} from "./transcript";

const note: Note = {
  id: "n",
  createdAt: Date.UTC(2026, 11, 22, 12, 0),
  updatedAt: 0,
  title: "Réunion d'équipe",
  lang: "fr",
  durationMs: 65_000,
  status: "done",
};

const transcript = (seq: number, text: string): Transcript => ({
  noteId: "n",
  seq,
  text,
  provider: "groq",
  createdAt: 0,
});

describe("resolveNoteText", () => {
  const parts = [transcript(1, "deux"), transcript(0, "un")];

  it("assemble par seq", () => {
    expect(resolveNoteText(note, parts)).toBe("un\n\ndeux");
  });

  it("respecte une édition, même vide", () => {
    expect(resolveNoteText({ ...note, text: "", textEdited: true }, parts)).toBe("");
  });

  it("ignore une copie non éditée en retard sur les transcripts", () => {
    expect(resolveNoteText({ ...note, text: "un" }, parts)).toBe("un\n\ndeux");
  });

  it("utilise Note.text sans transcript", () => {
    expect(resolveNoteText({ ...note, text: "seul" }, [])).toBe("seul");
  });
});

describe("exports", () => {
  it("le .md porte titre, date et durée", () => {
    const md = buildMarkdown(note, "Bonjour", true);
    expect(md).toContain("# Réunion d'équipe\n");
    expect(md).toContain("22 décembre 2026");
    expect(md).toContain("- Durée : 01:05");
    expect(md).toContain("Bonjour");
    expect(md).not.toContain("incomplète");
  });

  it("signale une transcription incomplète dans les fichiers", () => {
    expect(buildTxt("x", true)).toBe("x");
    expect(buildTxt("x", false)).toContain("incomplète");
    expect(buildMarkdown(note, "x", false)).toContain("incomplète");
  });

  it("produit un nom de fichier sûr et un titre lisible", () => {
    expect(exportFileName(note, "md")).toBe("reunion-d-equipe.md");
    expect(displayTitle({ ...note, title: new Date(note.createdAt).toISOString() })).toMatch(
      /^Note du 22 décembre 2026/,
    );
  });

  it("ne tronque jamais un long texte dans le mailto", () => {
    expect(buildMailto("s", "court").bodyIncluded).toBe(true);
    const long = buildMailto("s", "mot ".repeat(10_000));
    expect(long.bodyIncluded).toBe(false);
    expect(long.href.length).toBeLessThan(1800);
  });
});
