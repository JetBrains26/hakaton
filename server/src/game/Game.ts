import { randomBytes, randomUUID } from 'node:crypto';
import {
  GAME_RULES,
  type ErrorCode,
  type GamePhase,
  type HolderStep,
  type PublicGameState,
  type QuestionDTO,
  type Winner,
} from '../../../shared/events.js';
import { toDTO, type Question } from '../questions.js';

/**
 * Čista logika igre — ne zna ništa o socket.io.
 * Vreme i nasumičnost se ubacuju spolja (Clock / random) da bi testovi bili deterministički.
 */

export type Result<T = object> = ({ ok: true } & T) | { ok: false; error: ErrorCode };

export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const realClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
};

/** Šta transport sloj (socket.io) treba da pošalje kad se nešto desi. */
export interface GameListener {
  stateChanged(): void;
  question(playerId: string, question: QuestionDTO): void;
  exploded(playerId: string, round: number): void;
  thrown(fromId: string, toId: string): void;
  removed(playerId: string): void;
}

interface Player {
  id: string;
  /** Tajni token za povratak posle prekida veze — zna ga samo taj telefon. */
  token: string;
  name: string;
  alive: boolean;
  connected: boolean;
}

export interface GameOptions {
  questions: Question[];
  listener: GameListener;
  clock?: Clock;
  random?: () => number;
}

export class Game {
  private readonly questions: Question[];
  private readonly listener: GameListener;
  private readonly clock: Clock;
  private readonly random: () => number;

  private phase: GamePhase = 'lobby';
  private players: Player[] = [];
  private round = 0;
  private holderId: string | null = null;
  private holderStep: HolderStep | null = null;
  private previousHolderId: string | null = null;
  private roundEndsAt: number | null = null;
  private winner: Winner | null = null;

  /** Trenutno pitanje igrača koji drži krompirić (sa tačnim odgovorom). */
  private currentQuestion: Question | null = null;
  /** Id-jevi pitanja već postavljenih u ovoj partiji — ne ponavljaju se. */
  private usedQuestionIds = new Set<string>();
  private timer: unknown = null;

  constructor(opts: GameOptions) {
    this.questions = opts.questions;
    this.listener = opts.listener;
    this.clock = opts.clock ?? realClock;
    this.random = opts.random ?? Math.random;
  }

  // ───────────────────────── Lobi i konekcije ─────────────────────────

  join(rawName: string): Result<{ playerId: string; token: string }> {
    if (this.phase !== 'lobby') return { ok: false, error: 'GAME_IN_PROGRESS' };
    if (this.players.length >= GAME_RULES.MAX_PLAYERS) return { ok: false, error: 'GAME_FULL' };

    const name = typeof rawName === 'string' ? rawName.trim().replace(/\s+/g, ' ') : '';
    if (!name || name.length > GAME_RULES.MAX_NAME_LENGTH) return { ok: false, error: 'INVALID_NAME' };
    if (this.players.some((p) => p.name.toLowerCase() === name.toLowerCase())) return { ok: false, error: 'NAME_TAKEN' };

    const player: Player = { id: randomUUID(), token: randomBytes(16).toString('hex'), name, alive: true, connected: true };
    this.players.push(player);
    this.listener.stateChanged();
    return { ok: true, playerId: player.id, token: player.token };
  }

  /** Vraća id igrača za važeći token (povratak posle prekida veze), inače null. */
  playerIdForToken(token: string | undefined): string | null {
    if (!token) return null;
    return this.players.find((p) => p.token === token)?.id ?? null;
  }

  setConnected(playerId: string, connected: boolean): void {
    const p = this.findPlayer(playerId);
    if (!p || p.connected === connected) return;
    p.connected = connected;
    this.listener.stateChanged();
    // Ako se holder vratio dok odgovara, ponovo mu pošalji pitanje.
    if (connected && playerId === this.holderId && this.holderStep === 'answering' && this.currentQuestion) {
      this.listener.question(playerId, toDTO(this.currentQuestion));
    }
  }

  kick(playerId: string): Result {
    if (this.phase !== 'lobby') return { ok: false, error: 'GAME_IN_PROGRESS' };
    const idx = this.players.findIndex((p) => p.id === playerId);
    if (idx === -1) return { ok: false, error: 'INVALID_TARGET' };
    this.players.splice(idx, 1);
    this.listener.removed(playerId);
    this.listener.stateChanged();
    return { ok: true };
  }

  /** Nova partija: briše sve igrače i vraća se u lobi. */
  reset(): void {
    this.clearTimer();
    const removed = this.players.map((p) => p.id);
    this.phase = 'lobby';
    this.players = [];
    this.round = 0;
    this.holderId = null;
    this.holderStep = null;
    this.previousHolderId = null;
    this.roundEndsAt = null;
    this.winner = null;
    this.currentQuestion = null;
    this.usedQuestionIds.clear();
    removed.forEach((id) => this.listener.removed(id));
    this.listener.stateChanged();
  }

  // ───────────────────────── Tok igre ─────────────────────────

  start(): Result {
    // TODO(backend): proveri lobby + MIN_PLAYERS, pa startRound()
    throw new Error('Not implemented');
  }

  answer(playerId: string, questionId: string, choice: number): Result<{ correct: boolean }> {
    // TODO(backend): samo holder u koraku 'answering', questionId mora biti trenutno pitanje (inače STALE_QUESTION);
    // tačno → holderStep = 'throwing'; netačno → odmah novo pitanje
    throw new Error('Not implemented');
  }

  throwTo(playerId: string, targetId: string): Result {
    // TODO(backend): samo holder u koraku 'throwing'; meta mora biti živa, ne on sam,
    // i ne previousHolderId osim kad su ostala 2 igrača; emit thrown + novo pitanje meti
    throw new Error('Not implemented');
  }

  // TODO(backend): private startRound() — nasumičan živ igrač dobija krompirić, roundEndsAt = now + ROUND_MS, timer → explode()
  // TODO(backend): private explode() — holder ispada; ako je ostao 1 → finished + winner/winCode, inače posle BETWEEN_ROUNDS_MS startRound()
  // TODO(backend): private nextQuestion() — nasumično, bez ponavljanja; ako ponestane, resetuj usedQuestionIds

  // ───────────────────────── Stanje ─────────────────────────

  getPublicState(): PublicGameState {
    return {
      phase: this.phase,
      players: this.players.map(({ id, name, alive, connected }) => ({ id, name, alive, connected })),
      round: this.round,
      holderId: this.holderId,
      holderStep: this.holderStep,
      previousHolderId: this.previousHolderId,
      roundEndsAt: this.roundEndsAt,
      serverNow: this.clock.now(),
      winner: this.winner,
    };
  }

  /** Pitanje koje holder trenutno vidi (za ponovno slanje posle reconnecta). */
  getQuestionFor(playerId: string): QuestionDTO | null {
    if (playerId !== this.holderId || this.holderStep !== 'answering' || !this.currentQuestion) return null;
    return toDTO(this.currentQuestion);
  }

  dispose(): void {
    this.clearTimer();
  }

  // ───────────────────────── Pomoćne ─────────────────────────

  private findPlayer(id: string): Player | undefined {
    return this.players.find((p) => p.id === id);
  }

  private clearTimer(): void {
    if (this.timer !== null) this.clock.clearTimeout(this.timer);
    this.timer = null;
  }
}
