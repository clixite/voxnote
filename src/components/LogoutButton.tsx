"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export default function LogoutButton() {
  const router = useRouter();
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleClick() {
    setIsSubmitting(true);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } catch {
      // La déconnexion locale doit réussir même si l'appel réseau échoue :
      // on renvoie vers /login dans tous les cas.
    } finally {
      router.push("/login");
    }
  }

  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={isSubmitting}
      className="min-h-tap text-meta text-ink-muted hover:text-ink cursor-pointer px-2 underline underline-offset-4 disabled:cursor-not-allowed disabled:opacity-60"
    >
      Se déconnecter
    </button>
  );
}
