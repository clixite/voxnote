import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { LocalCleanupError, UnconfirmedDeletionError } from "./deleteNote";
import DeleteNoteAction from "./DeleteNoteAction";

describe("DeleteNoteAction", () => {
  it("exige une confirmation explicite avant de supprimer quoi que ce soit", () => {
    const onDelete = vi.fn();
    render(<DeleteNoteAction noteId="note-1" onDelete={onDelete} onDeleted={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: /supprimer cette note/i }));

    expect(screen.getByText(/irréversible/i)).toBeInTheDocument();
    expect(onDelete).not.toHaveBeenCalled();
  });

  it("annuler revient à l'état initial sans rien supprimer", () => {
    const onDelete = vi.fn();
    render(<DeleteNoteAction noteId="note-1" onDelete={onDelete} onDeleted={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: /supprimer cette note/i }));
    fireEvent.click(screen.getByRole("button", { name: /annuler/i }));

    expect(screen.getByRole("button", { name: /supprimer cette note/i })).toBeInTheDocument();
    expect(onDelete).not.toHaveBeenCalled();
  });

  it("confirmer appelle onDelete puis onDeleted en cas de succès", async () => {
    const onDelete = vi.fn(async () => {});
    const onDeleted = vi.fn();
    render(<DeleteNoteAction noteId="note-1" onDelete={onDelete} onDeleted={onDeleted} />);

    fireEvent.click(screen.getByRole("button", { name: /supprimer cette note/i }));
    fireEvent.click(screen.getByRole("button", { name: /confirmer la suppression/i }));

    await waitFor(() => expect(onDeleted).toHaveBeenCalledWith("note-1"));
    expect(onDelete).toHaveBeenCalledWith("note-1");
  });

  it("affiche l'échec en role alert et n'appelle jamais onDeleted", async () => {
    const onDelete = vi.fn(async () => {
      throw new Error("Le serveur a refusé la suppression.");
    });
    const onDeleted = vi.fn();
    render(<DeleteNoteAction noteId="note-1" onDelete={onDelete} onDeleted={onDeleted} />);

    fireEvent.click(screen.getByRole("button", { name: /supprimer cette note/i }));
    fireEvent.click(screen.getByRole("button", { name: /confirmer la suppression/i }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Le serveur a refusé la suppression.");
    expect(alert).toHaveTextContent(/restent intacts/i);
    expect(onDeleted).not.toHaveBeenCalled();
  });

  it("ne prétend pas que tout est intact quand le serveur a déjà supprimé l'audio", async () => {
    const onDelete = vi.fn(async () => {
      throw new LocalCleanupError();
    });
    render(<DeleteNoteAction noteId="note-1" onDelete={onDelete} onDeleted={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: /supprimer cette note/i }));
    fireEvent.click(screen.getByRole("button", { name: /confirmer la suppression/i }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/bien été supprimé du serveur/i);
    expect(alert).not.toHaveTextContent(/restent intacts/i);
    expect(screen.getByRole("button", { name: /réessayer/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /fermer/i })).toBeInTheDocument();
  });

  it("ne prétend pas que tout est intact quand le serveur n'a pas répondu", async () => {
    const onDelete = vi.fn(async () => {
      throw new UnconfirmedDeletionError();
    });
    render(<DeleteNoteAction noteId="note-1" onDelete={onDelete} onDeleted={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: /supprimer cette note/i }));
    fireEvent.click(screen.getByRole("button", { name: /confirmer la suppression/i }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/pas pu être confirmée/i);
    expect(alert).not.toHaveTextContent(/restent intacts/i);
  });

  it("permet de réessayer après un échec", async () => {
    const onDelete = vi.fn().mockRejectedValueOnce(new Error("Panne réseau.")).mockResolvedValueOnce(undefined);
    const onDeleted = vi.fn();
    render(<DeleteNoteAction noteId="note-1" onDelete={onDelete} onDeleted={onDeleted} />);

    fireEvent.click(screen.getByRole("button", { name: /supprimer cette note/i }));
    fireEvent.click(screen.getByRole("button", { name: /confirmer la suppression/i }));
    await screen.findByRole("alert");

    fireEvent.click(screen.getByRole("button", { name: /réessayer/i }));

    await waitFor(() => expect(onDeleted).toHaveBeenCalledWith("note-1"));
    expect(onDelete).toHaveBeenCalledTimes(2);
  });

  it("montre que la suppression est en cours et ignore un second clic", () => {
    const onDelete = vi.fn(() => new Promise<void>(() => {}));
    render(<DeleteNoteAction noteId="note-1" onDelete={onDelete} onDeleted={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: /supprimer cette note/i }));
    fireEvent.click(screen.getByRole("button", { name: /confirmer la suppression/i }));

    expect(screen.getByRole("status")).toHaveTextContent(/suppression en cours/i);
    const confirm = screen.getByRole("button", { name: /suppression…/i });
    expect(confirm).toBeDisabled();
    expect(screen.getByRole("button", { name: /annuler/i })).toBeDisabled();
    fireEvent.click(confirm);
    expect(onDelete).toHaveBeenCalledTimes(1);
  });
});
