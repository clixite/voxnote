# Déploiement sur le VPS Infomaniak

Cible : `voxnote.clixite.cloud` sur le VPS Ubuntu non managé `83.228.219.33`
(ClixiteCloud, Infomaniak, Suisse).

Ce document remplace la Phase 5 du plan v2, qui visait Vercel.

---

## Pourquoi ce changement simplifie l'architecture, au lieu de la compliquer

Une partie de ce qu'on a construit n'existe **que** pour contourner des limites
de Vercel. Sur un serveur qu'on maîtrise, ces contraintes disparaissent.

| Contrainte Vercel | Ce qu'elle nous a imposé | Sur le VPS |
|---|---|---|
| Limite de ~4,5 Mo sur le corps d'une fonction | Upload client **direct** vers Vercel Blob, avec jeton signé, validation du chemin, garde anti-SSRF sur `blobUrl` | **Disparaît.** Le client peut envoyer le segment à notre propre route. |
| Stockage externe (Blob) | Purge par préfixe, blobs orphelins après suppression, dépendance à un service tiers | **Disparaît.** Les fichiers sont sur notre disque, supprimés avec la note. |
| Fonctions sans état | Pas de base, donc transcription synchrone et file côté client | La file côté client **reste** (c'est elle qui garantit zéro perte hors ligne), mais la base devient possible pour la synchro. |
| Cron Vercel | Route HTTP protégée par `CRON_SECRET` | Timer systemd, pas de route exposée du tout. |

Conséquence RGPD : l'application, la base et l'audio vivent en Suisse. Il ne
reste qu'un transfert vers les États-Unis, celui de la transcription chez Groq —
et Gladia, hébergé dans l'UE, le supprimera quand on ajoutera les locuteurs.

**Ce n'est pas du travail jeté.** L'interface `TranscriptionProvider` et le
module `src/lib/blob/store.ts`, seule porte d'entrée vers le stockage, ont été
écrits précisément pour que ce genre de bascule tienne en une implémentation de
plus.

---

## Ce qui tourne sur le serveur

```
                    Internet (HTTPS)
                          │
                   voxnote.clixite.cloud
                          │
                    ┌─────▼─────┐
                    │   Caddy   │  certificat Let's Encrypt automatique
                    │  :80 :443 │  (HTTPS obligatoire : sans lui, pas de micro)
                    └─────┬─────┘
                          │ reverse proxy
                    ┌─────▼─────┐
                    │  Next.js  │  systemd, port 3000, utilisateur dédié
                    │  (node)   │
                    └──┬─────┬──┘
                       │     │
            ┌──────────▼─┐ ┌─▼──────────────┐
            │ PostgreSQL │ │ /var/lib/      │
            │  (comptes, │ │   voxnote/     │
            │   synchro) │ │   audio/       │
            └────────────┘ └────────────────┘
                                  │
                           timer systemd quotidien
                           purge des audios > 7 jours
```

---

## Prérequis à vérifier avant d'installer

1. **DNS** : un enregistrement `A` pour `voxnote.clixite.cloud` vers
   `83.228.219.33`. Le VPS a `*.clixite.cloud` en domaine lié, donc un
   enregistrement générique peut déjà exister — à vérifier dans le manager
   Infomaniak. Sans DNS résolu, Caddy ne peut pas obtenir de certificat.
2. **Ports 80 et 443 ouverts** dans le firewall Infomaniak. Le port 80 est
   nécessaire au renouvellement du certificat, pas seulement à l'installation.
3. **Accès au dépôt** : `clixite/voxnote` est privé. Le serveur doit pouvoir le
   cloner — par une clé de déploiement GitHub en lecture seule, générée sur le
   VPS et ajoutée dans les réglages du dépôt.

---

## Étapes d'installation

Le script `scripts/vps-install.sh` fait les étapes 1 à 6. Il est **idempotent** :
le relancer ne casse rien.

1. Paquets système, Node 22, pnpm via corepack, Caddy, PostgreSQL.
2. Utilisateur système `voxnote` sans shell de connexion, et arborescence
   `/opt/voxnote` (code) + `/var/lib/voxnote/audio` (fichiers).
3. Base `voxnote` et rôle dédié, accessibles uniquement en local.
4. Fichier d'environnement `/etc/voxnote/voxnote.env`, lisible par le seul
   utilisateur `voxnote` (mode 600). **Aucun secret dans le dépôt.**
5. Service systemd `voxnote.service` + timer `voxnote-purge.timer`.
6. `Caddyfile` pour `voxnote.clixite.cloud`, HTTPS automatique.

Mise à jour ensuite : `scripts/vps-deploy.sh` — `git pull`, `pnpm install`,
`pnpm build`, redémarrage du service. Quelques secondes d'indisponibilité, ce
qui est acceptable ici.

---

## Ce qu'il reste à écrire côté application

Ces trois points ne sont pas de l'installation, ce sont des tickets de
développement, à traiter avant que le déploiement serve à quelque chose :

- **Stockage local au lieu de Vercel Blob.** Nouvelle implémentation derrière
  `src/lib/blob/store.ts`, choisie par variable d'environnement. L'upload client
  direct peut alors viser notre propre route — plus de jeton, plus de garde
  anti-SSRF sur une URL externe.
- **Purge par timer** au lieu de la route cron. La route peut disparaître.
- **Comptes et synchronisation** (Phase 6), qui utiliseront cette base Postgres.

Tant qu'ils ne sont pas faits, le déploiement reste possible en gardant Vercel
Blob — mais ça n'aurait d'intérêt que pour tester vite, puisque l'audio
repartirait alors hors de Suisse.
