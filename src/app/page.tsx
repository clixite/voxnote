import Link from "next/link";
import LogoutButton from "@/components/LogoutButton";
import NotesLink from "@/components/notes/NotesLink";
import RecorderScreen from "@/components/RecorderScreen";

import { themedViewport } from "./themedViewport";

export const viewport = themedViewport;

export default function HomePage() {
  return (
    <main data-themed className="screen min-h-dvh">
      <header className="flex items-center justify-between gap-4">
        <h1 className="text-title font-semibold tracking-tight">VoxNote</h1>
        <NotesLink />
      </header>

      <RecorderScreen
        intro={
          <p className="text-meta text-ink-muted">
            Enregistre une note vocale, obtiens le texte, copie-le ou partage-le.
          </p>
        }
        footer={
          <footer className="text-meta text-ink-muted flex items-center justify-center gap-2">
            <Link href="/confidentialite" className="min-h-tap link inline-flex items-center px-2">
              Confidentialité
            </Link>
            <span aria-hidden="true">·</span>
            <LogoutButton />
          </footer>
        }
      />
    </main>
  );
}
