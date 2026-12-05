/**
 * UGOVOR između servera i klijenata (laptop + telefon).
 *
 * Ovaj fajl je jedini izvor istine za socket događaje i tipove.
 * Menja se SAMO uz dogovor sva tri člana tima — vidi CLAUDE.md.
 * Frontend ga importuje direktno: import type { ... } from '../shared/events'
 */

// ───────────────────────── Pravila igre ─────────────────────────

export const GAME_RULES = {
  MIN_PLAYERS: 2,
  MAX_PLAYERS: 4,
  /**
   * Skriveni fitilj: svaka runda traje nasumično između MIN i MAX.
   * Trajanje se NIKAD ne šalje klijentima — telefoni vide samo `heat` (koliko je krompirić vruć).
   */
  FUSE_MIN_MS: 25_000,
  FUSE_MAX_MS: 35_000,
  /** Približni udeli fitilja kad krompirić prelazi u heat 1, 2, 3 (svaki ± HEAT_JITTER, da faze ne otkriju vreme). */
  HEAT_AT: [0.4, 0.7, 0.88],
  HEAT_JITTER: 0.06,
  /** Koliko pre eksplozije krompirić počinje da puca (`cracking`). */
  CRACK_MS: 1_000,
  /** Rok za odgovor na pitanje; istek se računa kao pogrešan odgovor. */
  ANSWER_MS: 9_000,
  /** Pogrešnih odgovora zaredom (po krompiriću) posle kojih igrač ispada. */
  MAX_WRONG: 3,
  /** Rok za bacanje posle tačnog odgovora; istek → server baca nasumičnoj validnoj meti. */
  THROW_MS: 3_000,
  /** Posle ispadanja zbog grešaka fitilj gori dalje, a krompirić posle ove pauze dobija nasumičan živ igrač. */
  PASS_AFTER_ELIMINATION_MS: 1_200,
  /** Pauza između runde (animacija eksplozije) i sledeće runde. */
  BETWEEN_ROUNDS_MS: 3_000,
  MAX_NAME_LENGTH: 16,
} as const;

// ───────────────────────── Modeli ─────────────────────────

export type GamePhase =
  | 'lobby' //      čeka se da se igrači prijave i host pokrene igru
  | 'playing' //    runda traje, fitilj gori
  | 'exploded' //   krompirić eksplodirao, kratka pauza pre sledeće runde
  | 'finished'; //  ostao je jedan igrač — pobednik

/** Šta igrač koji drži krompirić trenutno radi. */
export type HolderStep =
  | 'answering' // mora tačno da odgovori na pitanje (rok ANSWER_MS)
  | 'throwing'; //  odgovorio je tačno, bira kome baca (rok THROW_MS)

/** Koliko je krompirić vruć: 0 miran · 1 zagreva se · 2 vruć · 3 kritičan. */
export type HeatLevel = 0 | 1 | 2 | 3;

/** Zašto je igrač ispao. */
export type EliminationReason =
  | 'boom' //  krompirić eksplodirao dok ga je držao
  | 'wrong'; // MAX_WRONG pogrešnih odgovora (ili isteklih rokova) zaredom

export interface PublicPlayer {
  id: string;
  name: string;
  /** false = eksplodirao/ispao */
  alive: boolean;
  /** false = telefon trenutno nije povezan (može da se vrati) */
  connected: boolean;
}

/** Stanje koje svi vide (laptop i svi telefoni). Šalje se posle svake promene. */
export interface PublicGameState {
  phase: GamePhase;
  players: PublicPlayer[];
  /** Redni broj runde, počinje od 1 (0 u lobiju). */
  round: number;
  /** Ko drži krompirić (null van runde i kratko posle ispadanja zbog grešaka). */
  holderId: string | null;
  holderStep: HolderStep | null;
  /** Od koga je holder dobio krompirić (null na početku runde) — samo informativno, npr. za animaciju. */
  previousHolderId: string | null;
  /**
   * Kome holder SME da baci (računa server — frontend samo prikazuje, ostale posivi).
   * Prazno van koraka 'throwing'. Pravila: živ, nije holder, povezan (sme i nazad onome od koga je dobio).
   */
  validTargets: string[];
  /** Koliko je krompirić vruć (0 van runde). Umesto tajmera — vreme do eksplozije se ne šalje. */
  heat: HeatLevel;
  /** true poslednjih CRACK_MS pre eksplozije: krompirić puca. */
  cracking: boolean;
  /** Kraj roka za trenutni korak holdera (odgovor ili bacanje) kao epoch ms (server vreme); null ako nema roka. */
  stepEndsAt: number | null;
  /** Ukupno trajanje tog roka (ANSWER_MS ili THROW_MS) — za tanku traku na telefonu. */
  stepMs: number | null;
  /** Koliko je pogrešnih odgovora holder napravio sa ovim krompirićem (0 … MAX_WRONG-1). */
  wrongStreak: number;
  /** Server vreme u trenutku slanja — klijent koristi za korekciju sata (za stepEndsAt). */
  serverNow: number;
  /** Popunjeno samo u fazi 'finished'. */
  winner: Winner | null;
}

export interface Winner {
  playerId: string;
  name: string;
  /** Kratak kod (npr. "K7Q2") koji se prikazuje i na telefonu i na laptopu — za proveru na štandu. */
  winCode: string;
}

/** Pitanje kako ga vidi telefon — BEZ tačnog odgovora. */
export interface QuestionDTO {
  id: string;
  ide: string;
  text: string;
  choices: string[];
}

// ───────────────────────── Konekcija ─────────────────────────

/**
 * Šalje se u socket.io handshake-u:
 *   io(url, { auth: { role: 'host', hostKey } })
 *   io(url, { auth: { role: 'player', token } })   // token iz localStorage, ako postoji
 */
export type HandshakeAuth =
  | { role: 'host'; hostKey: string }
  | { role: 'player'; token?: string };

export type ErrorCode =
  | 'GAME_FULL'
  | 'GAME_IN_PROGRESS'
  | 'INVALID_NAME'
  | 'NAME_TAKEN'
  | 'NOT_ENOUGH_PLAYERS'
  | 'NOT_YOUR_TURN'
  | 'WRONG_STEP'
  | 'INVALID_TARGET'
  | 'STALE_QUESTION'
  | 'UNAUTHORIZED'
  | 'SERVER_ERROR';

export type Ack<T = object> =
  | ({ ok: true } & T)
  | { ok: false; error: ErrorCode };

// ───────────────────────── Događaji ─────────────────────────

export interface ClientToServerEvents {
  // ── telefon ──
  /** Prijava u lobi. Ako je token iz handshake-a važeći, igrač se vraća u igru i ovo nije potrebno. */
  'player:join': (
    payload: { name: string },
    ack: (res: Ack<{ playerId: string; token: string }>) => void,
  ) => void;
  /** Odgovor na trenutno pitanje (choice = indeks u choices). */
  'player:answer': (
    payload: { questionId: string; choice: number },
    ack: (res: Ack<{ correct: boolean }>) => void,
  ) => void;
  /** Bacanje krompirića posle tačnog odgovora. */
  'player:throw': (payload: { targetId: string }, ack: (res: Ack) => void) => void;

  // ── laptop (samo role: 'host') ──
  'host:start': (ack: (res: Ack) => void) => void;
  /** Vraća sve u prazan lobi (nova partija). */
  'host:reset': (ack: (res: Ack) => void) => void;
  /** Izbacuje igrača iz lobija (npr. neprimereno ime). */
  'host:kick': (payload: { playerId: string }, ack: (res: Ack) => void) => void;
}

export interface ServerToClientEvents {
  /** Svima, posle svake promene stanja. */
  'game:state': (state: PublicGameState) => void;
  /** Samo igraču koji drži krompirić: novo pitanje (na početku držanja, posle pogrešnog odgovora i posle isteka roka). */
  'player:question': (question: QuestionDTO) => void;
  /** Samo holderu: promašio je (pogrešan odgovor ili istekao rok od ANSWER_MS). */
  'player:missed': (payload: { reason: 'wrong' | 'timeout'; wrongStreak: number }) => void;
  /** Svima: igrač je ispao — krompirić eksplodirao kod njega ('boom') ili je pogrešio MAX_WRONG puta ('wrong'). */
  'game:eliminated': (payload: { playerId: string; round: number; reason: EliminationReason }) => void;
  /** Svima: krompirić bačen (za animaciju). auto = holder nije bacio za THROW_MS pa je server bacio nasumično. */
  'game:thrown': (payload: { fromId: string; toId: string; auto: boolean }) => void;
  /** Samo izbačenom igraču (host:kick ili reset) — telefon briše token i vraća se na prijavu. */
  'player:removed': () => void;
}
