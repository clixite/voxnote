import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { writeActiveRecordingMarker } from "@/components/activeRecordingMarker";

import NotesLink from "./NotesLink";

type NavigateHandler = (event: { preventDefault: () => void }) => void;

// `onNavigate` n'est appelé que par le routeur réel : on le capture.
const captured: { onNavigate?: NavigateHandler } = {};
vi.mock("next/link", () => ({
  default: ({
    onNavigate,
    href,
    children,
  }: {
    onNavigate: NavigateHandler;
    href: string;
    children: ReactNode;
  }) => {
    captured.onNavigate = onNavigate;
    return <a href={href}>{children}</a>;
  },
}));

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

function navigate() {
  render(<NotesLink />);
  const preventDefault = vi.fn();
  captured.onNavigate?.({ preventDefault });
  return preventDefault;
}

describe("NotesLink", () => {
  it("mène à /notes", () => {
    render(<NotesLink />);
    expect(screen.getByRole("link", { name: "Mes notes" })).toHaveAttribute("href", "/notes");
  });

  it("navigue sans rien demander hors enregistrement", () => {
    const confirm = vi.spyOn(window, "confirm");
    expect(navigate()).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("retient la navigation pendant un enregistrement si on refuse", () => {
    writeActiveRecordingMarker("n1");
    vi.spyOn(window, "confirm").mockReturnValue(false);
    expect(navigate()).toHaveBeenCalled();
  });

  it("laisse partir si on confirme", () => {
    writeActiveRecordingMarker("n1");
    vi.spyOn(window, "confirm").mockReturnValue(true);
    expect(navigate()).not.toHaveBeenCalled();
  });
});
