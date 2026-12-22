import Link from "next/link";
import type { Metadata } from "next";

import { themedViewport } from "../themedViewport";

export const metadata: Metadata = {
  title: "Confidentialité — VoxNote",
  description: "Ce que VoxNote collecte, où vont tes données et comment les supprimer.",
};

export const viewport = themedViewport;

export default function ConfidentialitePage() {
  return (
    <main data-themed className="screen min-h-dvh gap-8 pb-8">
      <header className="flex flex-col gap-2">
        <Link href="/" className="btn btn-quiet -ml-4 self-start">
          <span aria-hidden="true">←</span> Retour
        </Link>
        <h1 className="text-display font-bold">
          Confidentialité
        </h1>
        <p className="text-body text-ink-muted">
          Cette page décrit où vont tes données quand tu utilises VoxNote, et
          comment les supprimer.
        </p>
      </header>

      <section aria-labelledby="acces" className="flex flex-col gap-2">
        <h2 id="acces" className="text-title font-semibold">
          Accès à l&apos;application
        </h2>
        <p className="text-body text-ink-muted">
          VoxNote est protégée par un mot de passe unique, partagé avec un
          nombre restreint de personnes. Il n&apos;y a ni compte individuel,
          ni inscription, ni identifiant nominatif : VoxNote ne sait pas qui
          a saisi le mot de passe.
        </p>
        <p className="text-body text-ink-muted">
          Tes notes sont conservées dans le navigateur, sans chiffrement
          propre à VoxNote, et la déconnexion ne les efface pas. Sur un
          appareil partagé, toute personne qui utilise le même navigateur et
          connaît le mot de passe peut les lire.
        </p>
      </section>

      <section aria-labelledby="session" className="flex flex-col gap-2">
        <h2 id="session" className="text-title font-semibold">
          Cookie de session
        </h2>
        <p className="text-body text-ink-muted">
          Après avoir saisi le mot de passe, un cookie nommé{" "}
          <strong className="text-ink font-semibold">vox_session</strong>{" "}
          est déposé sur ton appareil. Il ne contient ni e-mail, ni nom, ni
          identifiant : seulement ses dates de création et d&apos;expiration,
          une empreinte liée à la version du mot de passe et une signature qui
          prouve que le mot de passe a été saisi correctement.
        </p>
        <p className="text-body text-ink-muted">
          Ce cookie dure{" "}
          <strong className="text-ink font-semibold">30 jours</strong>.
          Après ce délai, ou si le mot de passe change, tu devras le
          ressaisir. Il est supprimé immédiatement si tu te déconnectes.
        </p>
        <p className="text-body text-ink-muted">
          Ce cookie est strictement nécessaire au fonctionnement de
          l&apos;application : sans lui, impossible de rester connecté. Il ne
          sert pas à la mesure d&apos;audience, à la publicité ou au suivi.
          Aucune bannière de consentement n&apos;est donc requise.
        </p>
      </section>

      <section aria-labelledby="autres" className="flex flex-col gap-2">
        <h2 id="autres" className="text-title font-semibold">
          Enregistrer d&apos;autres personnes
        </h2>
        <p className="notice tone-warn block">
          <strong>
            Préviens les personnes avant de les enregistrer, et demande leur
            accord quand c&apos;est nécessaire.
          </strong>{" "}
          VoxNote ne les avertit pas à ta place.
        </p>
        <p className="text-body text-ink-muted">
          Le micro capte les voix autour de toi. Sur un ordinateur, avec un
          navigateur compatible comme Chrome ou Edge, VoxNote peut aussi
          enregistrer le son de l&apos;ordinateur, seul ou avec le micro : les
          participants d&apos;une réunion en ligne, une vidéo, mais aussi les
          autres sons joués pendant le partage. L&apos;image de l&apos;écran
          n&apos;est ni enregistrée ni envoyée.
        </p>
        <p className="text-body text-ink-muted">
          Enregistrer quelqu&apos;un sans l&apos;en informer n&apos;est pas
          anodin, en particulier au travail : la loi ou les règles de ton
          organisation peuvent l&apos;interdire. Leurs paroles suivent ensuite
          le même chemin que les tiennes, décrit ci-dessous.
        </p>
      </section>

      <section aria-labelledby="donnees" className="flex flex-col gap-2">
        <h2 id="donnees" className="text-title font-semibold">
          Ce qui reste sur ton appareil
        </h2>
        <ul className="text-body text-ink-muted list-disc space-y-2 pl-5">
          <li>
            L&apos;audio de tes enregistrements, y compris après la
            transcription.
          </li>
          <li>Le texte transcrit, avec tes corrections.</li>
          <li>
            Les résumés que tu as demandés, avec tes retouches.
          </li>
        </ul>
        <p className="text-body text-ink-muted">
          Tout cela est conservé dans le navigateur que tu utilises. Il n&apos;y
          a aucune synchronisation entre appareils.
        </p>
        <p className="text-body text-ink-muted">
          Quand tu corriges un texte ou retouches un résumé, une copie de
          secours de la saisie en cours est aussi placée dans un second espace
          du navigateur (le stockage local), pour ne pas perdre tes dernières
          frappes si la page se ferme ou se recharge. Elle est retirée dès que
          la saisie est bien enregistrée, en général en moins d&apos;une
          seconde. Sinon, elle reste jusqu&apos;à la prochaine ouverture de la
          note, où elle est reprise.
        </p>
      </section>

      <section aria-labelledby="destination" className="flex flex-col gap-2">
        <h2 id="destination" className="text-title font-semibold">
          Où va l&apos;audio
        </h2>
        <p className="text-body text-ink-muted">
          L&apos;envoi et la transcription sont automatiques, dès que le réseau
          est disponible. L&apos;audio est d&apos;abord déposé dans un stockage
          temporaire et privé : sur le serveur de VoxNote ou chez Vercel
          (service Vercel Blob), selon l&apos;installation. Il est ensuite
          transmis à un service de transcription externe.
        </p>
        <p className="text-body text-ink-muted">
          Par défaut, ce service est{" "}
          <strong className="text-ink font-semibold">Groq</strong>, dont les
          serveurs de traitement sont situés aux{" "}
          <strong className="text-ink font-semibold">États-Unis</strong>. La
          personne qui administre VoxNote peut choisir à la place OpenAI
          (États-Unis) ou Gladia (Union européenne).
        </p>
        <p className="text-body text-ink-muted">
          Un passage où aucun son n&apos;est détecté n&apos;est ni envoyé ni
          transcrit, sauf si tu choisis « Transcrire quand même ».
        </p>
      </section>

      <section aria-labelledby="resume" className="flex flex-col gap-2">
        <h2 id="resume" className="text-title font-semibold">
          Où va le texte quand tu demandes un résumé
        </h2>
        <p className="text-body text-ink-muted">
          <strong className="text-ink font-semibold">
            Le texte de la note, avec tes corrections, est envoyé à Groq, aux
            États-Unis
          </strong>
          , en passant par le serveur de VoxNote. C&apos;est le cas même si la
          transcription est confiée à un autre service. Pour une réunion, il
          s&apos;agit du contenu des échanges, en clair : noms, chiffres,
          décisions, tout ce qui a été dit.
        </p>
        <p className="text-body text-ink-muted">
          Cet envoi n&apos;a lieu que si tu demandes un résumé, et il a lieu à
          nouveau à chaque nouvelle demande. VoxNote ne conserve sur son
          serveur ni le texte envoyé ni le résumé. Si tu ne veux pas que ce
          contenu sorte, ne demande pas de résumé.
        </p>
      </section>

      <section aria-labelledby="conservation" className="flex flex-col gap-2">
        <h2 id="conservation" className="text-title font-semibold">
          Durée de conservation
        </h2>
        <p className="text-body text-ink-muted">
          L&apos;audio stocké côté serveur est supprimé automatiquement après{" "}
          <strong className="text-ink font-semibold">7 jours</strong>, au
          passage suivant d&apos;une purge quotidienne. Sur ton appareil,
          l&apos;audio, le texte et les résumés restent tant que tu ne
          supprimes pas la note.
        </p>
        <p className="text-body text-ink-muted">
          Ce n&apos;est pas une sauvegarde garantie : le navigateur peut effacer
          ces données, par exemple en navigation privée, quand la place manque,
          ou sur iPhone après une période sans utilisation. Exporte ce qui
          compte.
        </p>
        <p className="text-body text-ink-muted">
          Les services externes (Groq, OpenAI, Gladia) appliquent leurs propres
          règles de conservation à ce qu&apos;ils reçoivent. VoxNote ne les
          maîtrise pas.
        </p>
      </section>

      <section aria-labelledby="suppression" className="flex flex-col gap-2">
        <h2 id="suppression" className="text-title font-semibold">
          Supprimer une note
        </h2>
        <p className="text-body text-ink-muted">
          Supprimer une note efface l&apos;audio (côté serveur et dans le
          navigateur), le texte et le résumé, copies de secours comprises. Les
          deux côtés sont liés :
          si l&apos;effacement du serveur échoue, la note n&apos;est pas
          retirée de ton appareil et reste affichée en erreur, pour que tu
          puisses réessayer plutôt que de la croire supprimée à tort.
        </p>
        <p className="text-body text-ink-muted">
          L&apos;action « Supprimer cette note » se trouve sous chaque note, dans
          « Mes notes ». Si un envoi audio est en cours, VoxNote l&apos;arrête
          avant de supprimer, ce qui peut prendre quelques secondes. Cet arrêt
          ne concerne que l&apos;onglet où tu supprimes : un envoi parti d&apos;un
          autre onglet peut encore aboutir, et ce fichier est alors effacé par
          la purge automatique.
        </p>
        <p className="text-body text-ink-muted">
          Ce que tu as copié, partagé, envoyé par e-mail ou exporté sort de
          VoxNote : la suppression d&apos;une note ne l&apos;efface pas. Elle
          n&apos;efface pas non plus ce qu&apos;un service externe a déjà
          reçu.
        </p>
        <p className="text-body text-ink-muted">
          Vider les données de site du navigateur supprime également toutes
          les notes qui y sont conservées, mais laisse alors leur audio en
          ligne jusqu&apos;à la purge automatique (voir ci-dessus) : préfère
          la suppression depuis l&apos;application quand c&apos;est possible.
        </p>
      </section>

      <section aria-labelledby="technique" className="flex flex-col gap-2">
        <h2 id="technique" className="text-title font-semibold">
          Données techniques
        </h2>
        <p className="text-body text-ink-muted">
          Pour limiter les abus (essais de mot de passe, envois, transcriptions
          et résumés en rafale), le serveur retient temporairement en mémoire
          l&apos;adresse IP d&apos;où viennent les demandes. L&apos;hébergement
          peut aussi tenir des journaux techniques (adresse IP, heure, page
          demandée). En cas d&apos;erreur, le serveur note un message technique,
          avec selon le cas l&apos;identifiant de la note concernée.
        </p>
        <p className="text-body text-ink-muted">
          Le navigateur garde aussi de petits repères sur ton appareil : la note
          en cours d&apos;enregistrement, un identifiant d&apos;onglet, les
          passages sans son que tu as demandé à transcrire et les suppressions
          à terminer. Ils ne contiennent ni audio ni texte.
        </p>
      </section>

      <section aria-labelledby="suivi" className="flex flex-col gap-2">
        <h2 id="suivi" className="text-title font-semibold">
          Aucun suivi
        </h2>
        <p className="text-body text-ink-muted">
          VoxNote n&apos;utilise aucun autre cookie, ni aucun outil de mesure
          d&apos;audience, de publicité ou de suivi.
        </p>
      </section>

      <footer className="border-line text-meta text-ink-muted border-t pt-4">
        Cette page évolue avec l&apos;application.
      </footer>
    </main>
  );
}
