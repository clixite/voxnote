/**
 * Contrat de données partagé entre la capture audio, la persistance locale et
 * le pipeline de transcription. Figé par l'orchestrateur avant implémentation :
 * plusieurs agents codent contre ces types en parallèle.
 *
 * Voir docs/ARCHITECTURE.md pour le flux complet.
 */

/** Langue de transcription. `auto` = détection par le provider. */
export type Lang = "fr" | "nl" | "en";
export type LangSetting = Lang | "auto";

/**
 * Cycle de vie d'un segment. Un segment ne recule jamais, sauf retour de
 * `error` vers l'état précédent lors d'un réessai.
 *
 *   local → uploading → uploaded → transcribing → done
 *                  ↘ error ↙
 */
export type SegmentStatus =
  | "local"
  | "uploading"
  | "uploaded"
  | "transcribing"
  | "done"
  | "error";

/** État global d'une note, dérivé de l'état de ses segments. */
export type NoteStatus =
  | "recording"
  | "processing"
  | "done"
  | "partial"
  | "error";

export interface Note {
  id: string;
  createdAt: number;
  updatedAt: number;
  /** Titre auto (date + premiers mots) ou saisi par l'utilisateur. */
  title: string;
  lang: LangSetting;
  /** Durée cumulée des segments fermés, en millisecondes. */
  durationMs: number;
  status: NoteStatus;
  /** Transcript assemblé et éventuellement édité par l'utilisateur. */
  text?: string;
  /** Vrai dès que l'utilisateur a modifié le texte à la main. */
  textEdited?: boolean;
  /** Résumé généré, absent tant qu'aucun n'a été demandé. */
  summary?: NoteSummary;
}

export interface Segment {
  id: string;
  noteId: string;
  /** Ordre dans la note, à partir de 0. L'assemblage suit `seq`, jamais l'ordre d'arrivée. */
  seq: number;
  /**
   * Le fichier audio du segment, complet et décodable seul.
   * Voir `RECORDER_SEGMENT_MS` pour la raison du découpage.
   */
  blob: Blob;
  /** Détecté à l'exécution via MediaRecorder.isTypeSupported, jamais supposé. */
  mimeType: string;
  durationMs: number;
  status: SegmentStatus;
  /** URL du blob Vercel une fois l'upload terminé. */
  blobUrl?: string;
  /** Message d'erreur en français, affichable tel quel à l'utilisateur. */
  error?: string;
  /**
   * Nombre de tentatives d'upload déjà effectuées.
   *
   * La valeur **-1** (`ABANDONED_ATTEMPTS` dans `src/lib/upload/`) signifie
   * « on a renoncé » : erreur non réessayable, ou plafond de tentatives
   * atteint. Elle est persistée précisément pour que ce renoncement survive à
   * un rechargement — sans quoi un segment qui ne réussira jamais est retenté
   * à chaque ouverture de l'app, et facturé à chaque fois.
   *
   * Renoncer n'empêche pas une reprise **explicite** par l'utilisateur via
   * « Réessayer » : on ne réessaie plus tout seul, on réessaie encore sur
   * demande.
   */
  attempts: number;
  /**
   * Vrai si le niveau sonore n'a jamais dépassé le seuil de silence pendant
   * l'enregistrement de ce segment.
   *
   * Vient d'un échec réel : un enregistrement sans son capté a été envoyé à la
   * transcription, et Whisper a répondu « Thank you » — son hallucination
   * caractéristique face à une piste muette. L'application a donc payé l'appel
   * et affiché ce texte comme s'il venait de l'utilisateur.
   *
   * Un segment marqué ainsi n'est pas transcrit : on affiche qu'aucun son n'a
   * été détecté, ce qui est vrai, plutôt qu'une phrase inventée. L'audio est
   * conservé — la détection peut se tromper, et c'est réversible.
   */
  silent?: boolean;
  /**
   * Onglet qui a réservé ce segment pour l'uploader ou le transcrire, et
   * quand. Sans cette réservation, deux onglets ouverts sur la même note
   * traitent le même segment en parallèle : l'audio est uploadé deux fois et
   * la transcription est facturée deux fois. L'ensemble des segments « en
   * vol » ne peut pas vivre en mémoire, il est par onglet par construction —
   * la réservation doit donc être persistée.
   *
   * Une réservation périmée (même seuil que le marqueur d'enregistrement) est
   * reprenable : c'est le cas de l'onglet mort, qui ne doit jamais bloquer
   * définitivement un segment.
   */
  claimedBy?: string;
  claimedAt?: number;
}

/** Les quatre seuls templates de résumé. Quatre utiles valent mieux que douze approximatifs. */
export type SummaryTemplateId = "reunion" | "entretien" | "idees" | "cours";

/**
 * Résumé généré pour une note. Vit dans la note, donc disparaît avec elle :
 * rien de plus à purger côté serveur.
 */
export interface NoteSummary {
  template: SummaryTemplateId;
  /** Markdown. */
  text: string;
  lang: LangSetting;
  /** Modèle réellement utilisé, pour savoir d'où vient un résumé décevant. */
  model: string;
  createdAt: number;
  /**
   * Vrai si l'utilisateur l'a retouché. Une régénération ne doit alors jamais
   * l'écraser sans confirmation — même règle que `textEdited` sur le transcript.
   */
  edited?: boolean;
}

export interface Transcript {
  noteId: string;
  seq: number;
  text: string;
  provider: string;
  createdAt: number;
}

/**
 * Durée visée d'un segment. Borne la perte en cas de crash et reste très en
 * dessous de la limite de taille par fichier des API de transcription.
 */
export const RECORDER_SEGMENT_MS = 5 * 60 * 1000;

/** Plafond de durée par note (garde-fou coût, cf. docs/RISQUES.md). */
export const NOTE_MAX_DURATION_MS = 2 * 60 * 60 * 1000;

export interface CreateNoteInput {
  lang: LangSetting;
  title?: string;
}

export interface AppendSegmentInput {
  noteId: string;
  seq: number;
  blob: Blob;
  mimeType: string;
  durationMs: number;
  /**
   * Posé **dès la création**, jamais par une écriture ultérieure : entre un
   * `appendSegment` et un `updateSegment({ silent })`, une passe de la file
   * peut lire le segment et l'envoyer quand même — voire écraser le champ.
   * Le marquage doit donc arriver avec le segment, pas après lui.
   */
  silent?: boolean;
}

/**
 * Accès à la persistance locale. Implémentation IndexedDB en production, double
 * en mémoire dans les tests : aucun consommateur ne dépend directement d'`idb`.
 */
export interface NoteStore {
  createNote(input: CreateNoteInput): Promise<Note>;
  getNote(id: string): Promise<Note | undefined>;
  /** Antéchronologique : la plus récente d'abord. */
  listNotes(): Promise<Note[]>;
  /**
   * Fusionne un patch et **met `updatedAt` à l'heure courante**, sauf si le
   * patch le fixe explicitement. C'est le store qui en est responsable : le
   * laisser à l'appelant garantit qu'un appelant l'oubliera, et la liste de
   * notes de la Phase 4 trierait alors sur une date figée à la création.
   */
  updateNote(id: string, patch: Partial<Omit<Note, "id">>): Promise<Note>;

  /**
   * Lit la note, laisse `decide` choisir le patch **à l'intérieur de la
   * transaction**, puis écrit. `decide` renvoie `null` pour renoncer.
   *
   * `updateNote` est atomique, mais ça ne suffit pas quand la décision dépend
   * de l'état lu : la file lit `textEdited`, puis les segments, puis écrit
   * `text`. Une correction faite par l'utilisateur entre la lecture et
   * l'écriture est écrasée par le texte machine — on perd du travail humain au
   * profit d'un texte qu'il venait justement de corriger.
   *
   * Tout appelant qui décide d'écrire **en fonction de ce qu'il a lu** doit
   * passer par ici : la file, la finalisation de note, et la génération de
   * résumé.
   */
  updateNoteWith(
    id: string,
    decide: (current: Note) => Partial<Omit<Note, "id">> | null,
  ): Promise<Note | undefined>;
  /** Supprime la note ET ses segments ET ses transcripts, atomiquement. */
  deleteNote(id: string): Promise<void>;

  /**
   * Écrit un segment. Ne touche NI `Note.durationMs` NI `Note.status` : le
   * stockage ne dérive rien. C'est l'appelant (le hook d'enregistrement, puis
   * la queue d'upload) qui met la note à jour explicitement via `updateNote`.
   * Une couche de persistance qui calcule des états métier devient impossible
   * à raisonner dès qu'un second écrivain apparaît.
   */
  appendSegment(input: AppendSegmentInput): Promise<Segment>;
  /** Triés par `seq` croissant. **Charge les blobs audio** : ne l'utilise pas
   * pour un simple décompte, vois `countSegments`. */
  listSegments(noteId: string): Promise<Segment[]>;

  /**
   * Nombre de segments d'une note, **sans charger leurs blobs**.
   *
   * La liste de notes affiche ce nombre par ligne. Le dériver de
   * `listSegments` lirait plusieurs mégaoctets d'audio par note pour afficher
   * un chiffre — sur 30 lignes et un téléphone, c'est inacceptable. IndexedDB
   * sait compter sur un index sans matérialiser les enregistrements.
   */
  countSegments(noteId: string): Promise<number>;
  updateSegment(
    id: string,
    patch: Partial<Omit<Segment, "id" | "noteId" | "seq">>,
  ): Promise<Segment>;
  /**
   * Tous les segments encore à uploader, toutes notes confondues, par ancienneté.
   *
   * « En attente » couvre `local`, `uploading` ET `error`. Inclure `uploading`
   * est délibéré : un segment laissé dans cet état est un upload interrompu par
   * un refresh ou un crash, donc précisément ce que la queue doit reprendre.
   * L'exclure créerait un trou permanent dans la note — l'inverse exact du
   * critère « zéro perte » de la Phase 2.
   */
  listPendingSegments(): Promise<Segment[]>;

  /**
   * Réserve un segment pour cet onglet, **atomiquement**, et dit si la
   * réservation a été obtenue.
   *
   * Lire puis écrire en deux temps ne suffit pas : l'événement `online` est
   * délivré simultanément à tous les onglets, qui lisent donc tous « libre »
   * avant qu'aucun n'ait écrit, et réservent tous. Démontré en revue : six
   * transcriptions facturées pour trois segments, de façon déterministe, sur
   * le scénario même que la Phase 3 met en avant — la reprise après coupure
   * réseau, quand le backlog est le plus gros.
   *
   * L'implémentation doit donc tenir dans **une seule transaction en écriture**
   * (lecture, test, écriture), ce qu'IndexedDB sérialise par construction sur
   * un même object store. C'est la primitive d'exclusion mutuelle qui manquait.
   *
   * **Précondition : `staleBefore` doit être passé** (typiquement
   * `Date.now() - STALE_THRESHOLD_MS`). Avec une valeur dans le futur, toute
   * réservation paraît périmée et l'exclusion mutuelle disparaît : plusieurs
   * appelants obtiennent `true` sur le même segment. Vérifié en revue.
   *
   * Renvoie `false` si le segment est déjà réservé par un autre onglet et que
   * cette réservation n'est pas périmée. Une réservation antérieure à
   * `staleBefore` est reprenable : un onglet mort ne doit jamais bloquer un
   * segment définitivement.
   */
  claimSegment(
    segmentId: string,
    tabId: string,
    staleBefore: number,
  ): Promise<boolean>;

  /** Libère la réservation si elle appartient à cet onglet. Sinon ne fait rien. */
  releaseSegment(segmentId: string, tabId: string): Promise<void>;

  putTranscript(transcript: Transcript): Promise<void>;
  listTranscripts(noteId: string): Promise<Transcript[]>;
}
