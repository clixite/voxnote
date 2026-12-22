import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import SilenceAlert from "./SilenceAlert";

describe("SilenceAlert", () => {
  it("n'affiche rien quand le son arrive", () => {
    render(<SilenceAlert silentInputs={[]} mixed />);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("micro seul : dit quoi vérifier", () => {
    render(<SilenceAlert silentInputs={["mic"]} mixed={false} />);
    expect(screen.getByRole("alert")).toHaveTextContent(/ton micro.*pas coupé.*bon micro/i);
  });

  it("ordinateur seul : parle de la case à cocher", () => {
    render(<SilenceAlert silentInputs={["system"]} mixed={false} />);
    expect(screen.getByRole("alert")).toHaveTextContent(/Partager aussi l'audio/);
  });

  it("mélange : désigne l'entrée muette", () => {
    const { rerender } = render(<SilenceAlert silentInputs={["mic"]} mixed />);
    expect(screen.getByRole("alert")).toHaveTextContent(/^Ton micro est muet/);
    rerender(<SilenceAlert silentInputs={["system"]} mixed />);
    expect(screen.getByRole("alert")).toHaveTextContent(/^Le son de l'ordinateur n'arrive pas/);
    rerender(<SilenceAlert silentInputs={["mic", "system"]} mixed />);
    expect(screen.getByRole("alert")).toHaveTextContent(/ni de ton micro ni de l'ordinateur/);
  });
});
