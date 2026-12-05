import { randomBytes, randomUUID } from 'node:crypto';
import {
  GAME_RULES,
  type EliminationReason,
  type ErrorCode,
  type GamePhase,
  type HeatLevel,
  type HolderStep,
  type PublicGameState,
  type QuestionDTO,
  type Winner,
} from '../../../shared/events.js';
import { toDTO, type Question } from '../questions.js';

/**
 * Čista logika igre — ne zna ništa o socket.io.
 * Vreme i nasumičnost se ubacuju spolja (Clock / random) da bi testovi bili deterministički.
 *
 * Pravila (vidi GAME_RULES):
 *  - skriveni fitilj FUSE_MIN_MS–FUSE_MAX_MS; klijenti vide samo heat 0–3 i cracking
 *  - holder ima ANSWER_MS za odgovor; istek = pogrešan odgovor; MAX_WRONG zaredom → ispada ('wrong')
 *  - posle tačnog odgovora ima THROW_MS da baci; istek → server baca nasumičnoj validnoj meti
 *  - kad fitilj izgori, ispada onaj ko drži krompirić ('boom')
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
  missed(playerId: string, reason: 'wrong' | 'timeout', wrongStreak: number): void;
  eliminated(playerId: string, round: number, reason: EliminationReason): void;
  thrown(fromId: string, toId: string, auto: boolean): void;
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

/** Koliko dugo igrač sme da bude bez veze u lobiju pre nego što ga server izbaci (oslobađa mesto). */
export const LOBBY_DISCONNECT_MS = 20_000;

/** Trajanja iz GAME_RULES koja testovi smeju da promene (npr. da testiraju samo fitilj, bez rokova). */
type TimingKey =
  | 'FUSE_MIN_MS'
  | 'FUSE_MAX_MS'
  | 'CRACK_MS'
  | 'ANSWER_MS'
  | 'THROW_MS'
  | 'PASS_AFTER_ELIMINATION_MS'
  | 'BETWEEN_ROUNDS_MS';
export type Timings = Record<TimingKey, number>;

export interface GameOptions {
  questions: Question[];
  listener: GameListener;
  clock?: Clock;
  random?: () => number;
  /** Za testove; podrazumevano LOBBY_DISCONNECT_MS. */
  lobbyDisconnectMs?: number;
  /** Za testove; u igri se uvek koriste vrednosti iz GAME_RULES. */
  timings?: Partial<Timings>;
}

export class Game {
  private readonly questions: Question[];
  private readonly listener: GameListener;
  private readonly clock: Clock;
  private readonly random: () => number;
  private readonly lobbyDisconnectMs: number;
  /** Trajanja (GAME_RULES, osim ako ih test ne promeni). */
  private readonly t: Timings;

  private phase: GamePhase = 'lobby';
  private players: Player[] = [];
  private round = 0;
  private holderId: string | null = null;
  private holderStep: HolderStep | null = null;
  private previousHolderId: string | null = null;
  private winner: Winner | null = null;

  private heat: HeatLevel = 0;
  private cracking = false;
  /** Rok za trenutni korak holdera (odgovor ili bacanje). */
  private stepEndsAt: number | null = null;
  private stepMs: number | null = null;
  /** Pogrešni odgovori holdera sa ovim krompirićem; resetuje se na tačan odgovor i pri svakom primanju. */
  private wrongStreak = 0;

  /** Trenutno pitanje igrača koji drži krompirić (sa tačnim odgovorom). */
  private currentQuestion: Question | null = null;
  /** Id-jevi pitanja već postavljenih u ovoj partiji — ne ponavljaju se. */
  private usedQuestionIds = new Set<string>();
  /** Poslednje postavljeno pitanje (da se ne ponovi odmah ni kad se lista isprazni). */
  private lastQuestionId: string | null = null;
  /** Tajmeri runde: fitilj, faze vrućine, pucanje, predaja posle ispadanja, pauza između rundi. */
  private roundTimers = new Set<unknown>();
  /** Tajmer roka za trenutni korak holdera. */
  private stepTimer: unknown = null;
  /** Tajmeri za izbacivanje igrača koji su u lobiju bez veze (playerId → handle). */
  private lobbyTimers = new Map<string, unknown>();

  constructor(opts: GameOptions) {
    this.questions = opts.questions;
    this.listener = opts.listener;
    this.clock = opts.clock ?? realClock;
    this.random = opts.random ?? Math.random;
    this.lobbyDisconnectMs = opts.lobbyDisconnectMs ?? LOBBY_DISCONNECT_MS;
    const { FUSE_MIN_MS, FUSE_MAX_MS, CRACK_MS, ANSWER_MS, THROW_MS, PASS_AFTER_ELIMINATION_MS, BETWEEN_ROUNDS_MS } = GAME_RULES;
    this.t = {
      FUSE_MIN_MS,
      FUSE_MAX_MS,
      CRACK_MS,
      ANSWER_MS,
      THROW_MS,
      PASS_AFTER_ELIMINATION_MS,
      BETWEEN_ROUNDS_MS,
      ...opts.timings,
    };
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

  /** Vraća true ako se stanje promenilo (tada je holderu već ponovo poslato pitanje, ako ga ima). */
  setConnected(playerId: string, connected: boolean): boolean {
    const p = this.findPlayer(playerId);
    if (!p || p.connected === connected) return false;
    p.connected = connected;

    if (this.phase === 'lobby') {
      // U lobiju: ko ode i ne vrati se za lobbyDisconnectMs, gubi mesto (ima ih samo 4).
      if (connected) this.cancelLobbyTimer(playerId);
      else this.lobbyTimers.set(playerId, this.clock.setTimeout(() => this.dropFromLobby(playerId), this.lobbyDisconnectMs));
    }

    this.listener.stateChanged();
    // Ako se holder vratio dok odgovara, ponovo mu pošalji pitanje (rok se ne produžava).
    if (connected && playerId === this.holderId && this.holderStep === 'answering' && this.currentQuestion) {
      this.listener.question(playerId, toDTO(this.currentQuestion));
    }
    return true;
  }

  kick(playerId: string): Result {
    if (this.phase !== 'lobby') return { ok: false, error: 'GAME_IN_PROGRESS' };
    if (!this.findPlayer(playerId)) return { ok: false, error: 'INVALID_TARGET' };
    this.removePlayers([playerId]);
    return { ok: true };
  }

  private dropFromLobby(playerId: string): void {
    this.lobbyTimers.delete(playerId);
    const p = this.findPlayer(playerId);
    if (this.phase === 'lobby' && p && !p.connected) this.removePlayers([playerId]);
  }

  /** Uklanja igrače iz lobija, obaveštava ih (player:removed) i šalje novo stanje. */
  private removePlayers(ids: string[]): void {
    if (ids.length === 0) return;
    ids.forEach((id) => this.cancelLobbyTimer(id));
    this.players = this.players.filter((p) => !ids.includes(p.id));
    ids.forEach((id) => this.listener.removed(id));
    this.listener.stateChanged();
  }

  private cancelLobbyTimer(playerId: string): void {
    const t = this.lobbyTimers.get(playerId);
    if (t !== undefined) this.clock.clearTimeout(t);
    this.lobbyTimers.delete(playerId);
  }

  private clearLobbyTimers(): void {
    for (const id of [...this.lobbyTimers.keys()]) this.cancelLobbyTimer(id);
  }

  /** Nova partija: briše sve igrače i vraća se u lobi. */
  reset(): void {
    this.clearRoundTimers();
    this.clearStep();
    this.clearLobbyTimers();
    const removed = this.players.map((p) => p.id);
    this.phase = 'lobby';
    this.players = [];
    this.round = 0;
    this.holderId = null;
    this.holderStep = null;
    this.previousHolderId = null;
    this.winner = null;
    this.heat = 0;
    this.cracking = false;
    this.wrongStreak = 0;
    this.currentQuestion = null;
    this.usedQuestionIds.clear();
    removed.forEach((id) => this.listener.removed(id));
    this.listener.stateChanged();
  }

  // ───────────────────────── Tok igre ─────────────────────────

  start(): Result {
    if (this.phase !== 'lobby') return { ok: false, error: 'GAME_IN_PROGRESS' };
    // Ko nije povezan u trenutku starta, ne ulazi u igru (inače bi sigurno ispao u prvoj rundi).
    this.removePlayers(this.players.filter((p) => !p.connected).map((p) => p.id));
    if (this.players.length < GAME_RULES.MIN_PLAYERS) return { ok: false, error: 'NOT_ENOUGH_PLAYERS' };
    this.clearLobbyTimers();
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
      this.wrongStreak = 0;
      this.holderStep = 'throwing';
      this.currentQuestion = null;
      this.startStep(this.t.THROW_MS, () => this.autoThrow());
      this.listener.stateChanged();
    } else {
      this.miss('wrong');
    }
    return { ok: true, correct };
  }

  throwTo(playerId: string, targetId: string): Result {
    if (this.phase !== 'playing' || playerId !== this.holderId) return { ok: false, error: 'NOT_YOUR_TURN' };
    if (this.holderStep !== 'throwing') return { ok: false, error: 'WRONG_STEP' };
    if (!this.validTargets().includes(targetId)) return { ok: false, error: 'INVALID_TARGET' };
    this.doThrow(playerId, targetId, false);
    return { ok: true };
  }

  /**
   * Kome holder sme da baci: bilo kom živom igraču osim sebe, ako je povezan (sme i nazad).
   * Holder nikad ne sme ostati bez mete (to bi bila sigurna eksplozija bez njegove krivice):
   * ako niko drugi nije povezan, sme bilo kome živom.
   */
  validTargets(): string[] {
    const others = this.alivePlayers().filter((p) => p.id !== this.holderId);
    const connected = others.filter((p) => p.connected);
    return (connected.length > 0 ? connected : others).map((p) => p.id);
  }

  private startRound(): void {
    const alive = this.alivePlayers();
    this.round += 1;
    this.phase = 'playing';
    this.heat = 0;
    this.cracking = false;
    const holder = this.pick(alive);

    // Skriveni fitilj: trajanje i pragovi vrućine su nasumični i nikad se ne šalju klijentima.
    const fuse = Math.round(this.t.FUSE_MIN_MS + this.random() * (this.t.FUSE_MAX_MS - this.t.FUSE_MIN_MS));
    GAME_RULES.HEAT_AT.forEach((share, i) => {
      const at = share + (this.random() * 2 - 1) * GAME_RULES.HEAT_JITTER;
      this.addRoundTimer(() => this.setHeat((i + 1) as HeatLevel), Math.round(fuse * at));
    });
    this.addRoundTimer(() => {
      this.cracking = true;
      this.heat = 3;
      this.listener.stateChanged();
    }, fuse - this.t.CRACK_MS);
    this.addRoundTimer(() => this.explode(), fuse);

    this.previousHolderId = null;
    this.giveTo(holder.id);
    this.listener.stateChanged();
  }

  private setHeat(level: HeatLevel): void {
    if (this.phase !== 'playing' || level <= this.heat) return;
    this.heat = level;
    this.listener.stateChanged();
  }

  /** Krompirić dobija igrač: brojač grešaka kreće od nule, dobija pitanje sa rokom. */
  private giveTo(playerId: string): void {
    this.holderId = playerId;
    this.wrongStreak = 0;
    this.giveQuestion(playerId);
  }

  /** Postavlja novo pitanje holderu (sa rokom ANSWER_MS) i šalje mu ga. */
  private giveQuestion(playerId: string): void {
    this.holderStep = 'answering';
    this.currentQuestion = this.nextQuestion();
    this.startStep(this.t.ANSWER_MS, () => this.onAnswerTimeout());
    this.listener.question(playerId, toDTO(this.currentQuestion));
  }

  private onAnswerTimeout(): void {
    if (this.phase === 'playing' && this.holderId && this.holderStep === 'answering') this.miss('timeout');
  }

  /** Pogrešan odgovor ili istekao rok: novo pitanje, ili ispadanje posle MAX_WRONG zaredom. */
  private miss(reason: 'wrong' | 'timeout'): void {
    const id = this.holderId;
    if (!id) return;
    this.wrongStreak += 1;
    this.listener.missed(id, reason, this.wrongStreak);
    if (this.wrongStreak >= GAME_RULES.MAX_WRONG) {
      this.eliminateForWrong(id);
      return;
    }
    this.giveQuestion(id);
    this.listener.stateChanged();
  }

  /** Holder nije bacio za THROW_MS: server baca nasumičnoj validnoj meti. */
  private autoThrow(): void {
    if (this.phase !== 'playing' || !this.holderId || this.holderStep !== 'throwing') return;
    const targets = this.validTargets();
    if (targets.length === 0) return;
    this.doThrow(this.holderId, this.pick(targets), true);
  }

  private doThrow(fromId: string, toId: string, auto: boolean): void {
    this.previousHolderId = fromId;
    this.listener.thrown(fromId, toId, auto);
    this.giveTo(toId);
    this.listener.stateChanged();
  }

  /** MAX_WRONG grešaka zaredom: igrač ispada, fitilj gori dalje, krompirić posle pauze ide nasumičnom živom. */
  private eliminateForWrong(playerId: string): void {
    const p = this.findPlayer(playerId);
    if (p) p.alive = false;
    this.clearStep();
    this.holderId = null;
    this.holderStep = null;
    this.previousHolderId = null;
    this.currentQuestion = null;
    this.wrongStreak = 0;
    this.listener.eliminated(playerId, this.round, 'wrong');

    if (this.alivePlayers().length <= 1) {
      this.finish();
    } else {
      this.addRoundTimer(() => this.passAfterElimination(), this.t.PASS_AFTER_ELIMINATION_MS);
    }
    this.listener.stateChanged();
  }

  private passAfterElimination(): void {
    if (this.phase !== 'playing' || this.holderId) return;
    this.previousHolderId = null;
    this.giveTo(this.pick(this.alivePlayers()).id);
    this.listener.stateChanged();
  }

  private explode(): void {
    // Retko: fitilj je izgoreo dok je krompirić "u vazduhu" posle ispadanja zbog grešaka.
    // Sledeći holder dobija bar ANSWER_MS pre eksplozije.
    if (!this.holderId) {
      this.addRoundTimer(() => this.explode(), this.t.PASS_AFTER_ELIMINATION_MS + this.t.ANSWER_MS);
      return;
    }
    const loserId = this.holderId;
    const loser = this.findPlayer(loserId);
    if (loser) loser.alive = false;

    this.clearRoundTimers();
    this.clearStep();
    this.holderId = null;
    this.holderStep = null;
    this.previousHolderId = null;
    this.currentQuestion = null;
    this.wrongStreak = 0;
    this.heat = 0;
    this.cracking = false;
    this.listener.eliminated(loserId, this.round, 'boom');

    if (this.alivePlayers().length <= 1) {
      this.finish();
    } else {
      this.phase = 'exploded';
      this.addRoundTimer(() => this.startRound(), this.t.BETWEEN_ROUNDS_MS);
    }
    this.listener.stateChanged();
  }

  private finish(): void {
    this.clearRoundTimers();
    this.clearStep();
    this.phase = 'finished';
    this.holderId = null;
    this.holderStep = null;
    this.heat = 0;
    this.cracking = false;
    const w = this.alivePlayers()[0];
    this.winner = w ? { playerId: w.id, name: w.name, winCode: this.makeWinCode() } : null;
  }

  /** Nasumično pitanje koje se još nije pojavilo u partiji; kad ponestane, kreće ispočetka. */
  private nextQuestion(): Question {
    let pool = this.questions.filter((q) => !this.usedQuestionIds.has(q.id));
    if (pool.length === 0) {
      this.usedQuestionIds.clear();
      // Ne daj isto pitanje dva puta zaredom ni posle resetovanja.
      pool = this.questions.filter((q) => q.id !== this.lastQuestionId);
      if (pool.length === 0) pool = this.questions;
    }
    const q = this.pick(pool);
    this.usedQuestionIds.add(q.id);
    this.lastQuestionId = q.id;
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
      heat: this.heat,
      cracking: this.cracking,
      stepEndsAt: this.stepEndsAt,
      stepMs: this.stepMs,
      wrongStreak: this.wrongStreak,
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
    this.clearRoundTimers();
    this.clearStep();
    this.clearLobbyTimers();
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

  private addRoundTimer(fn: () => void, ms: number): void {
    const handle: unknown = this.clock.setTimeout(() => {
      this.roundTimers.delete(handle);
      fn();
    }, ms);
    this.roundTimers.add(handle);
  }

  private clearRoundTimers(): void {
    for (const h of this.roundTimers) this.clock.clearTimeout(h);
    this.roundTimers.clear();
  }

  /** Pokreće rok za trenutni korak holdera (stari rok se poništava). */
  private startStep(ms: number, onExpire: () => void): void {
    this.clearStepTimer();
    this.stepMs = ms;
    this.stepEndsAt = this.clock.now() + ms;
    this.stepTimer = this.clock.setTimeout(() => {
      this.stepTimer = null;
      onExpire();
    }, ms);
  }

  private clearStepTimer(): void {
    if (this.stepTimer !== null) this.clock.clearTimeout(this.stepTimer);
    this.stepTimer = null;
  }

  private clearStep(): void {
    this.clearStepTimer();
    this.stepEndsAt = null;
    this.stepMs = null;
  }
}
