# VoxNote v2 — plan de développement

Document de cadrage de l'extension demandée le 2026-12-22 : « le meilleur de
PLAUD.AI et de LEEXI.AI », produit fini, installable sur PC, Mac, iPhone et
Android.

Le cadrage v1 (`docs/PRD.md`) reste la référence pour tout ce qui n'est pas
modifié ici.

---

## Ce qui est déjà acquis, et qu'il est inutile de refaire

**L'installabilité sur les quatre plateformes est faite.** La PWA couvre
Windows, macOS, iOS et Android sans application native. Ce n'était pas le
chantier qu'on croyait : c'est la synchronisation qui manquait, pas l'install.

Phases 1, 1bis, 2 et 3 livrées et vérifiées : accès protégé, enregistrement
segmenté sans perte, pipeline de transcription complet avec reprise après
coupure réseau. 587 tests unitaires, 95 e2e sur trois navigateurs.

---

## Décisions du commanditaire

| Question | Réponse |
|---|---|
| Les notes suivent-elles l'utilisateur d'un appareil à l'autre ? | **Oui, synchronisation complète** |
| Fonctions IA prioritaires | **Résumés avec templates** et **identification des locuteurs** |
| Ordre | **Déployer d'abord, étendre ensuite** |

Non retenues pour l'instant, donc hors périmètre v2 : extraction des actions et
décisions, recherche et questions sur le corpus, traduction, mind maps,
synchronisation CRM, scoring d'appels. Ce sont des fonctions de PLAUD et Leexi
que le commanditaire n'a pas jugées prioritaires — ne pas les ajouter sans
demande explicite.

---

## La décision encore ouverte, et pourquoi elle bloque le modèle de données

L'accès est aujourd'hui un **mot de passe unique partagé**, choisi
délibérément pour éviter une base de données. La synchronisation impose cette
base de toute façon — et, surtout, elle rend le mot de passe partagé
incohérent : sans identité, **tous ceux qui connaissent le mot de passe voient
toutes les notes**.

Trois issues, à trancher avant d'écrire la moindre ligne du modèle de données :

1. **Comptes nominatifs** (email + mot de passe). L'objection d'origine tombe,
   puisque la base existe désormais. Recommandation : c'est la seule option où
   les notes d'une personne sont réellement les siennes.
2. **Clé de synchronisation par personne.** Pas de comptes ; chacun saisit une
   clé et ne voit que les notes partageant cette clé. Plus léger, mais une clé
   perdue rend les notes inaccessibles et une clé divulguée expose tout.
3. **Pot commun assumé.** Tout le monde voit tout. Tenable si le cercle est
   restreint et qu'aucune note n'est sensible.

---

## Conséquences techniques, dans l'ordre d'importance

### 1. L'identification des locuteurs force un changement de provider

`whisper-large-v3-turbo` chez Groq — notre défaut actuel — **ne sait pas
diariser**. Aucune option, aucun paramètre : le modèle ne renvoie pas de
locuteurs. Gladia le fait, et héberge dans l'Union européenne, ce qui règle au
passage le transfert vers les États-Unis assumé jusqu'ici.

Conception retenue : **le template choisi pilote le provider.** Un mémo
personnel part chez Groq — rapide et quasi gratuit. Une réunion part chez
Gladia avec diarisation. L'interface `TranscriptionProvider` écrite en Phase 3
rend cette bascule triviale : c'est précisément ce pour quoi elle existe.

Conséquence de coût à assumer : Gladia est de l'ordre de dix fois plus cher que
Groq par heure d'audio, et sensiblement plus lent. La règle ci-dessus limite ce
surcoût aux notes qui en ont réellement besoin.

### 2. Les résumés imposent un appel LLM

Nouvelle dépendance, nouvelle ligne de coût, et une question RGPD de plus : le
transcript part chez un troisième prestataire. À documenter sur la page
confidentialité au même titre que l'audio.

### 3. La synchronisation réintroduit la base qu'on avait évitée deux fois

Ce n'est pas un échec de cadrage : on l'a évitée tant que le besoin n'existait
pas, et on l'ajoute quand il apparaît. Mais il faut en mesurer le prix :
conflits d'édition entre appareils, migrations de schéma, sauvegardes, et des
transcriptions qui ne vivent plus seulement chez l'utilisateur.

Le chiffrement de bout en bout fermerait ce dernier point, au prix de
l'impossibilité de générer les résumés côté serveur. Les deux sont
incompatibles : un serveur qui ne peut pas lire le transcript ne peut pas le
résumer. À arbitrer si le sujet devient important — par défaut, pas de
chiffrement de bout en bout.

---

## Phases

Les phases 4 à 6 du backlog v1 restent valables et passent avant l'extension :
sans liste de notes ni bouton Copier, l'application n'est pas utilisable, quel
que soit le nombre de fonctions IA derrière.

### PHASE 4 — Restitution (v1, inchangée)
Liste des notes, transcript éditable, Copier, Partager, export `.txt` et `.md`.
**C'est la phase qui rend l'app utilisable.** Indépendante de toutes les
décisions ci-dessus : à faire maintenant.

### PHASE 5 — Déploiement et validation sur appareils réels
Projet Vercel, store Blob, variables d'environnement, URL de production, puis
**la checklist manuelle sur iPhone et Android**. Aucun test automatisé n'a
validé Safari : WebKit headless n'a même pas `MediaRecorder`. C'est le seul
moyen de savoir si le produit fonctionne vraiment.

Bloquée côté commanditaire : la création du projet et les variables
d'environnement ne sont pas accessibles depuis cette session.

### PHASE 6 — Comptes et synchronisation
Dépend de la décision ouverte. Base Postgres, identité, synchronisation des
notes et transcripts, résolution des conflits, migration des notes locales
existantes vers le compte.

### PHASE 7 — Résumés IA et templates
Templates par usage (réunion, entretien, idée, cours), génération du résumé,
affichage, régénération, édition manuelle du résumé.

### PHASE 8 — Identification des locuteurs
Bascule du provider selon le template, affichage du transcript par locuteur,
renommage des locuteurs par l'utilisateur.

### PHASE 9 — Durcissement et mise en production
Revue sécurité et RGPD complète du périmètre étendu, Lighthouse, page
confidentialité à jour, checklist finale.
