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

## Attention : le VPS n'est pas vierge

Le pare-feu montre que le serveur héberge déjà **Nginx Proxy Manager** (port 81
pour son interface) et **Portainer / Cockpit** (9000, 9090, 9443). Nginx Proxy
Manager occupe donc les ports 80 et 443.

**Installer Caddy casserait les sites existants** : les deux veulent les mêmes
ports, et le second à démarrer échouerait. VoxNote s'insère donc dans
l'existant au lieu de le remplacer :

- VoxNote écoute en local sur `127.0.0.1:3000`, sans rien exposer ;
- Nginx Proxy Manager reçoit `voxnote.clixite.cloud` et le renvoie vers ce port ;
- le certificat Let's Encrypt est demandé par Nginx Proxy Manager, comme pour
  les autres domaines du serveur.

Dans Nginx Proxy Manager : Proxy Hosts → Add Proxy Host → domaine
`voxnote.clixite.cloud`, Forward Hostname `127.0.0.1`, Forward Port `3000`,
puis onglet SSL → Request a new SSL Certificate avec Force SSL. **Le HTTPS n'est
pas optionnel** : sans lui le navigateur refuse l'accès au micro.

**Et allonger le délai d'attente du proxy.** Un résumé de réunion longue peut
prendre plusieurs minutes ; Nginx coupe par défaut à 60 secondes et l'utilisateur
verrait une erreur alors que le serveur travaille encore. Dans Advanced :

```
client_max_body_size 26m;
proxy_read_timeout 300s;
proxy_send_timeout 300s;
```

Activer aussi **Websockets Support** : Next.js s'en sert en développement, et
certaines fonctionnalités futures en dépendront.

## Ce qui tourne sur le serveur

```
                    Internet (HTTPS)
                          │
                   voxnote.clixite.cloud
                          │
                    ┌───────────────────┐
                    │ Nginx Proxy Manager│  déjà en place sur ce serveur
                    │      :80 :443      │  (HTTPS obligatoire : sans lui,
                    └─────┬──────────────┘   pas d'accès au micro)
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
3. **Accès au dépôt** : `clixite/voxnote` est privé, et le script d'installation
   vit dedans — œuf et poule. La sortie est le transfert d'agent SSH, qui laisse
   GitHub voir la clé du poste local depuis le serveur **sans la copier dessus** :

   ```bash
   ssh -A -i <clé-locale> ubuntu@83.228.219.33
   git clone git@github.com:clixite/voxnote.git /tmp/voxnote
   sudo bash /tmp/voxnote/scripts/vps-install.sh
   ```

   La clé de déploiement que le script génère ne sert donc qu'aux **mises à jour
   suivantes**, quand personne n'est connecté. Elle s'ajoute dans GitHub →
   dépôt → Settings → Deploy keys, **sans** cocher « Allow write access » : le
   serveur n'a besoin que de lire.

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
