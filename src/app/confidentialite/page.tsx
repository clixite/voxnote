import Link from "next/link";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Confidentialité — VoxNote",
  description: "Ce que VoxNote collecte, où vont tes données et comment les supprimer.",
};

export default function ConfidentialitePage() {
  return (
    <div className="mx-auto flex min-h-full w-full max-w-2xl flex-1 flex-col gap-6 px-6 py-10">
      <header>
        <p className="text-sm">
          <Link
            href="/"
            className="underline decoration-slate-600 underline-offset-2 hover:text-slate-300"
          >
            ← Retour
          </Link>
        </p>
        <h1 className="mt-4 text-2xl font-semibold tracking-tight">
          Confidentialité
        </h1>
        <p className="mt-2 text-sm text-slate-400">
          Cette page décrit où vont tes données quand tu utilises VoxNote, et
          comment les supprimer.
        </p>
      </header>

      <section aria-labelledby="acces" className="flex flex-col gap-2">
        <h2 id="acces" className="text-lg font-medium">
          Accès à l&apos;application
        </h2>
        <p className="text-sm text-slate-300">
          VoxNote est protégée par un mot de passe unique, partagé avec un
          nombre restreint de personnes. Il n&apos;y a ni compte individuel,
          ni inscription, ni identifiant nominatif : on sait seulement
          qu&apos;une personne connaissait le mot de passe, pas laquelle.
        </p>
      </section>

      <section aria-labelledby="session" className="flex flex-col gap-2">
        <h2 id="session" className="text-lg font-medium">
          Cookie de session
        </h2>
        <p className="text-sm text-slate-300">
          Après avoir saisi le mot de passe, un cookie nommé{" "}
          <strong className="font-medium text-slate-100">vox_session</strong>{" "}
          est déposé sur ton appareil. Il ne contient aucune donnée
          personnelle : ni email, ni nom, ni identifiant. Il contient
          seulement une signature qui prouve que le mot de passe a été saisi
          correctement.
        </p>
        <p className="text-sm text-slate-300">
          Ce cookie dure{" "}
          <strong className="font-medium text-slate-100">30 jours</strong>.
          Après ce délai, tu devras ressaisir le mot de passe. Il est
          supprimé immédiatement si tu te déconnectes.
        </p>
        <p className="text-sm text-slate-300">
          Ce cookie est strictement nécessaire au fonctionnement de
          l&apos;application : sans lui, impossible de rester connecté. Il ne
          sert pas à la mesure d&apos;audience, à la publicité ou au suivi.
          Aucune bannière de consentement n&apos;est donc requise.
        </p>
      </section>

      <section aria-labelledby="donnees" className="flex flex-col gap-2">
        <h2 id="donnees" className="text-lg font-medium">
          Ce qui est enregistré
        </h2>
        <ul className="list-disc space-y-1 pl-5 text-sm text-slate-300">
          <li>
            L&apos;audio de tes mémos vocaux, dans le navigateur de
            l&apos;appareil utilisé et, le temps de la conservation décrite plus
            bas, sur le serveur.
          </li>
          <li>
            Le texte transcrit, avec tes corrections, qui reste stocké dans le
            navigateur de ce même appareil (aucune synchronisation entre
            appareils).
          </li>
        </ul>
        <p className="text-sm text-slate-300">
          Quand tu corriges un texte, une copie de secours de la saisie en cours
          est aussi placée dans un second espace du navigateur (le stockage
          local). Elle contient le texte de la note et sert à ne pas perdre tes
          dernières frappes si la page se ferme ou se recharge avant la fin de
          l&apos;enregistrement. Elle est retirée dès que le texte est bien
          enregistré, en général en moins d&apos;une seconde. Si
          l&apos;enregistrement n&apos;aboutit pas, elle reste jusqu&apos;à la
          prochaine réouverture de la note, où elle est reprise. Supprimer la
          note l&apos;efface aussi.
        </p>
      </section>

      <section aria-labelledby="destination" className="flex flex-col gap-2">
        <h2 id="destination" className="text-lg font-medium">
          Où va l&apos;audio
        </h2>
        <p className="text-sm text-slate-300">
          Chaque enregistrement est envoyé directement à un espace de
          stockage temporaire (Vercel Blob), puis transmis à un service de
          transcription externe. Par défaut, ce service est{" "}
          <strong className="font-medium text-slate-100">Groq</strong>, dont
          les serveurs de traitement sont situés aux{" "}
          <strong className="font-medium text-slate-100">
            États-Unis
          </strong>
          . L&apos;audio n&apos;est utilisé que pour produire le texte ; il
          n&apos;est ni republié, ni utilisé à d&apos;autres fins par
          VoxNote.
        </p>
      </section>

      <section aria-labelledby="conservation" className="flex flex-col gap-2">
        <h2 id="conservation" className="text-lg font-medium">
          Durée de conservation
        </h2>
        <p className="text-sm text-slate-300">
          L&apos;audio stocké côté serveur est supprimé automatiquement après{" "}
          <strong className="font-medium text-slate-100">7 jours</strong>, au
          passage suivant d&apos;une purge quotidienne. Sur ton appareil,
          l&apos;audio et le texte n&apos;ont pas de durée de conservation
          imposée : ils restent tant que tu ne supprimes pas la note.
        </p>
      </section>

      <section aria-labelledby="suppression" className="flex flex-col gap-2">
        <h2 id="suppression" className="text-lg font-medium">
          Supprimer une note
        </h2>
        <p className="text-sm text-slate-300">
          Supprimer une note efface l&apos;audio (côté serveur et dans le
          navigateur) et le texte, copie de secours comprise. Les deux côtés
          sont liés :
          si l&apos;effacement du serveur échoue, la note n&apos;est pas
          retirée de ton appareil et reste affichée en erreur, pour que tu
          puisses réessayer plutôt que de la croire supprimée à tort.
        </p>
        <p className="text-sm text-slate-300">
          L&apos;action « Supprimer cette note » se trouve sous chaque note, dans
          « Mes notes ». Si un envoi audio est en cours, VoxNote l&apos;arrête
          avant de supprimer, ce qui peut prendre quelques secondes. Cet arrêt
          ne concerne que l&apos;onglet où tu supprimes : un envoi parti d&apos;un
          autre onglet peut encore aboutir, et ce fichier est alors effacé par
          la purge automatique.
        </p>
        <p className="text-sm text-slate-300">
          Ce que tu as copié, partagé, envoyé par e-mail ou exporté sort de
          VoxNote : la suppression d&apos;une note ne l&apos;efface pas.
        </p>
        <p className="text-sm text-slate-300">
          Vider les données de site du navigateur supprime également toutes
          les notes qui y sont conservées, mais laisse alors leur audio en
          ligne jusqu&apos;à la purge automatique (voir ci-dessus) : préfère
          la suppression depuis l&apos;application quand c&apos;est possible.
        </p>
      </section>

      <section aria-labelledby="suivi" className="flex flex-col gap-2">
        <h2 id="suivi" className="text-lg font-medium">
          Aucun suivi supplémentaire
        </h2>
        <p className="text-sm text-slate-300">
          VoxNote n&apos;utilise aucun autre cookie et aucun outil de mesure
          d&apos;audience ou de suivi. Le navigateur garde aussi de petits
          repères techniques (la note en cours d&apos;enregistrement, un
          identifiant d&apos;onglet) qui restent sur ton appareil et ne
          servent qu&apos;à reprendre un enregistrement interrompu et à éviter
          les conflits entre onglets.
        </p>
      </section>

      <footer className="pt-4 text-xs text-slate-400">
        Cette page évolue avec l&apos;application.
      </footer>
    </div>
  );
}
