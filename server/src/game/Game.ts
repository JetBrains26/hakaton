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
    if (this.phase !== 'lobby') return { ok: false, error: 'GAME_IN_PROGRESS' };
    if (this.players.length < GAME_RULES.MIN_PLAYERS) return { ok: false, error: 'NOT_ENOUGH_PLAYERS' };
    this.round = 0;
    this.usedQuestionIds.clear();
    this.startRound();
    return { ok: true };
  }

  answer(playerId: string, questionId: string, choice: number): Result<{ correct: boolean }> {
    if (this.phase !== 'playing' || playerId !== this.holderId) return { ok: false, error: 'NOT_YOUR_TURN' };
    if (this.holderStep !== 'answering' || !this.currentQuestion) return { ok: false, error: 'WRONG_STEP' };
    // Dupli klik ili zakasneo odgovor na prethodno pitanje — ignoriši, ne kažnjavaj.
    if (questionId !== this.currentQuestion.id) return { ok: false, error: 'STALE_QUESTION' };

    const correct = choice === this.currentQuestion.answer;
    if (correct) {
      this.holderStep = 'throwing';
      this.currentQuestion = null;
      this.listener.stateChanged();
    } else {
      // Pogrešno → odmah novo pitanje, fitilj gori dalje.
      this.giveQuestion(playerId);
    }
    return { ok: true, correct };
  }

  throwTo(playerId: string, targetId: string): Result {
    if (this.phase !== 'playing' || playerId !== this.holderId) return { ok: false, error: 'NOT_YOUR_TURN' };
    if (this.holderStep !== 'throwing') return { ok: false, error: 'WRONG_STEP' };
    if (!this.validTargets().includes(targetId)) return { ok: false, error: 'INVALID_TARGET' };

    this.previousHolderId = playerId;
    this.holderId = targetId;
    this.listener.thrown(playerId, targetId);
    this.giveQuestion(targetId);
    this.listener.stateChanged();
    return { ok: true };
  }

  /**
   * Kome holder sme da baci: živ, ne on sam, povezan, i ne onaj od koga je dobio (osim kad su ostala 2).
   * Holder nikad ne sme ostati bez mete (to bi bila sigurna eksplozija bez njegove krivice), pa redom popuštamo:
   *   1. povezani, bez vraćanja
   *   2. povezani, sa vraćanjem   (npr. 3 živa, a treći je bez veze)
   *   3. svi živi                 (niko drugi nije povezan)
   */
  validTargets(): string[] {
    const others = this.alivePlayers().filter((p) => p.id !== this.holderId);
    const connected = others.filter((p) => p.connected);
    const noBack = connected.filter((p) => p.id !== this.previousHolderId);
    const allowed = noBack.length > 0 ? noBack : connected.length > 0 ? connected : others;
    return allowed.map((p) => p.id);
  }

  private startRound(): void {
    const alive = this.alivePlayers();
    this.round += 1;
    this.phase = 'playing';
    this.holderId = this.pick(alive).id;
    this.previousHolderId = null;
    this.roundEndsAt = this.clock.now() + GAME_RULES.ROUND_MS;
    this.setTimer(() => this.explode(), GAME_RULES.ROUND_MS);
    this.giveQuestion(this.holderId);
    this.listener.stateChanged();
  }

  private explode(): void {
    this.timer = null;
    const loserId = this.holderId;
    const loser = loserId ? this.findPlayer(loserId) : undefined;
    if (loser) loser.alive = false;

    this.holderId = null;
    this.holderStep = null;
    this.previousHolderId = null;
    this.roundEndsAt = null;
    this.currentQuestion = null;
    if (loserId) this.listener.exploded(loserId, this.round);

    const alive = this.alivePlayers();
    if (alive.length <= 1) {
      this.phase = 'finished';
      const w = alive[0];
      this.winner = w ? { playerId: w.id, name: w.name, winCode: this.makeWinCode() } : null;
    } else {
      this.phase = 'exploded';
      this.setTimer(() => this.startRound(), GAME_RULES.BETWEEN_ROUNDS_MS);
    }
    this.listener.stateChanged();
  }

  /** Postavlja novo pitanje holderu i šalje mu ga. */
  private giveQuestion(playerId: string): void {
    this.holderStep = 'answering';
    this.currentQuestion = this.nextQuestion();
    this.listener.question(playerId, toDTO(this.currentQuestion));
  }

  /** Nasumično pitanje koje se još nije pojavilo u partiji; kad ponestane, kreće ispočetka. */
  private nextQuestion(): Question {
    let pool = this.questions.filter((q) => !this.usedQuestionIds.has(q.id));
    if (pool.length === 0) {
      this.usedQuestionIds.clear();
      // Ne daj isto pitanje dva puta zaredom ni posle resetovanja.
      pool = this.questions.filter((q) => q.id !== this.currentQuestion?.id);
      if (pool.length === 0) pool = this.questions;
    }
    const q = this.pick(pool);
    this.usedQuestionIds.add(q.id);
    return q;
  }

  // ───────────────────────── Stanje ─────────────────────────

  getPublicState(): PublicGameState {
    return {
      phase: this.phase,
      players: this.players.map(({ id, name, alive, connected }) => ({ id, name, alive, connected })),
      round: this.round,
      holderId: this.holderId,
      holderStep: this.holderStep,
      previousHolderId: this.previousHolderId,
      validTargets: this.phase === 'playing' && this.holderStep === 'throwing' ? this.validTargets() : [],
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

  private alivePlayers(): Player[] {
    return this.players.filter((p) => p.alive);
  }

  private pick<T>(items: readonly T[]): T {
    const item = items[Math.floor(this.random() * items.length)];
    if (item === undefined) throw new Error('pick() iz praznog niza');
    return item;
  }

  /** 4 znaka bez onih koji se lako pomešaju (0/O, 1/I/L). */
  private makeWinCode(): string {
    const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    return Array.from({ length: 4 }, () => this.pick([...alphabet])).join('');
  }

  private setTimer(fn: () => void, ms: number): void {
    this.clearTimer();
    this.timer = this.clock.setTimeout(fn, ms);
  }

  private clearTimer(): void {
    if (this.timer !== null) this.clock.clearTimeout(this.timer);
    this.timer = null;
  }
}
