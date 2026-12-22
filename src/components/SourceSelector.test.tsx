import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import SourceSelector from "./SourceSelector";

const ALL = ["mic", "system", "both"] as const;

describe("SourceSelector", () => {
  it("propose les sources reçues et signale le choix", () => {
    const onChange = vi.fn();
    render(<SourceSelector sources={ALL} value="mic" onChange={onChange} />);
    expect(screen.getAllByRole("radio")).toHaveLength(3);
    expect(screen.getByRole("radio", { name: "Micro seul" })).toBeChecked();
    fireEvent.click(screen.getByRole("radio", { name: "Micro + ordinateur" }));
    expect(onChange).toHaveBeenCalledWith("both");
  });

  it("rappelle de cocher le partage audio seulement pour le son de l'ordinateur", () => {
    const { rerender } = render(<SourceSelector sources={ALL} value="mic" onChange={() => {}} />);
    expect(screen.queryByText(/coche/i)).not.toBeInTheDocument();
    rerender(<SourceSelector sources={ALL} value="system" onChange={() => {}} />);
    expect(screen.getByText(/coche « Partager aussi l'audio »/i)).toBeInTheDocument();
  });

  it("n'affiche que la description du choix courant, sans la retirer aux autres", () => {
    render(<SourceSelector sources={ALL} value="both" onChange={() => {}} />);
    expect(screen.getByText("Une réunion où tu parles aussi.")).not.toHaveClass("sr-only");
    expect(screen.getByText("Ta voix et ce qui t'entoure.")).toHaveClass("sr-only");
    expect(screen.getByRole("radio", { name: "Micro seul" })).toHaveAccessibleDescription(
      "Ta voix et ce qui t'entoure.",
    );
  });

  it("est inactif pendant l'ouverture du partage", () => {
    render(<SourceSelector sources={ALL} value="mic" disabled onChange={() => {}} />);
    screen.getAllByRole("radio").forEach((radio) => expect(radio).toBeDisabled());
  });
});
