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
  /** Trajanje jedne runde; kad istekne, igrač koji drži krompirić ispada. */
  ROUND_MS: 30_000,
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
  | 'answering' // mora tačno da odgovori na pitanje
  | 'throwing'; //  odgovorio je tačno, bira kome baca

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
  /** Ko drži krompirić (null van runde). */
  holderId: string | null;
  holderStep: HolderStep | null;
  /** Od koga je holder dobio krompirić (null na početku runde) — samo informativno, npr. za animaciju. */
  previousHolderId: string | null;
  /**
   * Kome holder SME da baci (računa server — frontend samo prikazuje, ostale posivi).
   * Prazno van koraka 'throwing'. Pravila: živ, nije holder, povezan (sme i nazad onome od koga je dobio).
   */
  validTargets: string[];
  /** Kraj runde kao epoch ms (server vreme). Klijent računa odbrojavanje. */
  roundEndsAt: number | null;
  /** Server vreme u trenutku slanja — klijent koristi za korekciju sata. */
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
  /** Samo igraču koji drži krompirić: novo pitanje (na početku držanja i posle pogrešnog odgovora). */
  'player:question': (question: QuestionDTO) => void;
  /** Svima: krompirić eksplodirao kod ovog igrača. */
  'game:exploded': (payload: { playerId: string; round: number }) => void;
  /** Svima: krompirić bačen (za animaciju na laptopu). */
  'game:thrown': (payload: { fromId: string; toId: string }) => void;
  /** Samo izbačenom igraču (host:kick ili reset) — telefon briše token i vraća se na prijavu. */
  'player:removed': () => void;
}
