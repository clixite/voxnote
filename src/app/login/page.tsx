import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { themedViewport } from "../themedViewport";
import LoginForm from "./LoginForm";

export const metadata: Metadata = {
  title: "Connexion — VoxNote",
  description: "Accès protégé par mot de passe partagé.",
};

export const viewport = themedViewport;

export default function LoginPage() {
  return (
    <main data-themed className="screen max-w-sm min-h-dvh justify-center gap-8 py-8">
      <header className="flex flex-col items-center gap-2 text-center">
        <span className="bg-accent text-on-accent flex size-16 items-center justify-center rounded-full">
          <svg aria-hidden="true" viewBox="0 0 24 24" className="size-8" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect x="9" y="3" width="6" height="11" rx="3" />
            <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
          </svg>
        </span>
        <h1 className="text-display mt-2 font-bold">VoxNote</h1>
        <p className="text-meta text-ink-muted">
          Accès partagé à l&apos;application : entre le mot de passe commun
          pour continuer. Ce n&apos;est pas un compte personnel.
        </p>
      </header>

      <Suspense fallback={null}>
        <LoginForm />
      </Suspense>

      <p className="text-meta text-center">
        <Link href="/confidentialite" className="link min-h-tap inline-flex items-center px-2">
          En savoir plus sur la confidentialité
        </Link>
      </p>
    </main>
  );
}
