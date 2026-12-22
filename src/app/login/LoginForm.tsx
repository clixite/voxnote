"use client";

import { useState, type FormEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";

import { sanitizeRedirectPath } from "@/lib/auth/redirect";

const NETWORK_ERROR_MESSAGE =
  "Connexion impossible. Vérifie ta connexion internet.";
const GENERIC_ERROR_MESSAGE =
  "Une erreur est survenue. Réessaie dans quelques instants.";

export default function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setIsSubmitting(true);

    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });

      if (response.status === 204) {
        const destination = sanitizeRedirectPath(searchParams.get("from"));
        router.push(destination);
        // Le cookie de session vient d'être posé par le serveur : sans ce
        // refresh, une destination déjà présente dans le Router Cache
        // client (ex. prefetch d'un lien visité pendant que la session
        // était absente) pourrait être resservie telle quelle. On force
        // l'invalidation pour que les Server Components de la destination
        // se re-rendent avec la session désormais active.
        router.refresh();
        return;
      }

      let message = GENERIC_ERROR_MESSAGE;
      try {
        const data = (await response.json()) as { message?: string };
        if (data.message) {
          message = data.message;
        }
      } catch {
        // Réponse sans corps JSON exploitable : on garde le message générique.
      }
      setError(message);
      setIsSubmitting(false);
    } catch {
      setError(NETWORK_ERROR_MESSAGE);
      setIsSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <label htmlFor="password" className="text-meta font-semibold">
          Mot de passe
        </label>
        <input
          id="password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          aria-invalid={error ? "true" : "false"}
          aria-describedby={error ? "password-erreur" : undefined}
          disabled={isSubmitting}
          className="field min-h-tap-lg aria-[invalid=true]:border-danger"
        />
      </div>

      {error && (
        <p id="password-erreur" role="alert" className="notice tone-danger">
          {error}
        </p>
      )}

      <button type="submit" disabled={isSubmitting} className="btn btn-primary w-full">
        {isSubmitting ? "Connexion…" : "Se connecter"}
      </button>
    </form>
  );
}
