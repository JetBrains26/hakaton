import { beforeEach, describe, expect, it } from 'vitest';
import { GAME_RULES, type QuestionDTO } from '../../shared/events.js';
import { Game, LOBBY_DISCONNECT_MS, type Clock, type GameListener } from '../src/game/Game.js';
import type { Question } from '../src/questions.js';

// ───────────────────────── Pomoćno ─────────────────────────

/** Lažni sat: vreme teče samo kad test pozove advance(). */
class FakeClock implements Clock {
  private t = 1_000_000;
  private timers = new Map<number, { at: number; fn: () => void }>();
  private nextId = 1;
  now = () => this.t;
  setTimeout = (fn: () => void, ms: number) => {
    const id = this.nextId++;
    this.timers.set(id, { at: this.t + ms, fn });
    return id;
  };
  clearTimeout = (h: unknown) => {
    this.timers.delete(h as number);
  };
  advance(ms: number) {
    const end = this.t + ms;
    for (;;) {
      const due = [...this.timers.entries()].filter(([, x]) => x.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      this.timers.delete(due[0]);
      this.t = due[1].at;
      due[1].fn();
    }
    this.t = end;
  }
  get pending() {
    return this.timers.size;
  }
}

function makeQuestions(n: number): Question[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `q${i}`,
    ide: 'IDEA',
    text: `Pitanje ${i}`,
    choices: ['a', 'b', 'c', 'd'],
    answer: i % 4,
    difficulty: 1 as const,
  }));
}

function setup(opts: { players?: number; questions?: number; random?: () => number } = {}) {
  const clock = new FakeClock();
  const questions = makeQuestions(opts.questions ?? 20);
  const log = {
    questions: [] as { playerId: string; q: QuestionDTO }[],
    exploded: [] as string[],
    thrown: [] as [string, string][],
    removed: [] as string[],
    stateChanges: 0,
  };
  const listener: GameListener = {
    stateChanged: () => log.stateChanges++,
    question: (playerId, q) => log.questions.push({ playerId, q }),
    exploded: (id) => log.exploded.push(id),
    thrown: (a, b) => log.thrown.push([a, b]),
    removed: (id) => log.removed.push(id),
  };
  const game = new Game({ questions, listener, clock, random: opts.random ?? (() => 0) });
  const ids: string[] = [];
  for (let i = 0; i < (opts.players ?? 0); i++) {
    const r = game.join(`Igrac${i}`);
    if (!r.ok) throw new Error(r.error);
    ids.push(r.playerId);
  }
  const answerOf = (qid: string) => questions.find((q) => q.id === qid)!.answer;
  /** Holder tačno odgovara na svoje trenutno pitanje. */
  const answerCorrectly = () => {
    const holder = game.getPublicState().holderId!;
    const q = game.getQuestionFor(holder)!;
    return game.answer(holder, q.id, answerOf(q.id));
  };
  const answerWrong = () => {
    const holder = game.getPublicState().holderId!;
    const q = game.getQuestionFor(holder)!;
    return game.answer(holder, q.id, (answerOf(q.id) + 1) % 4);
  };
  return { game, clock, log, ids, questions, answerCorrectly, answerWrong, state: () => game.getPublicState() };
}

// ───────────────────────── Lobi ─────────────────────────

describe('lobi', () => {
  it('prima do 4 igrača, peti dobija GAME_FULL', () => {
    const { game } = setup({ players: 4 });
    expect(game.join('Peti')).toEqual({ ok: false, error: 'GAME_FULL' });
  });

  it('odbija prazno, predugačko i duplo ime (bez obzira na velika slova)', () => {
    const { game } = setup();
    expect(game.join('   ').ok).toBe(false);
    expect(game.join('x'.repeat(GAME_RULES.MAX_NAME_LENGTH + 1)).ok).toBe(false);
    expect(game.join('Ana').ok).toBe(true);
    expect(game.join(' ana ')).toEqual({ ok: false, error: 'NAME_TAKEN' });
  });

  it('ne može da počne sa manje od 2 igrača', () => {
    const { game } = setup({ players: 1 });
    expect(game.start()).toEqual({ ok: false, error: 'NOT_ENOUGH_PLAYERS' });
  });

  it('ne prima nove igrače kad igra počne', () => {
    const { game } = setup({ players: 2 });
    game.start();
    expect(game.join('Kasni')).toEqual({ ok: false, error: 'GAME_IN_PROGRESS' });
  });

  it('igrač bez veze u lobiju gubi mesto posle 20 s', () => {
    const { game, clock, ids, log, state } = setup({ players: 4 });
    game.setConnected(ids[1]!, false);
    clock.advance(LOBBY_DISCONNECT_MS - 1);
    expect(state().players).toHaveLength(4);
    clock.advance(1);
    expect(state().players.map((p) => p.id)).toEqual([ids[0], ids[2], ids[3]]);
    expect(log.removed).toEqual([ids[1]]);
    expect(game.join('Novi').ok).toBe(true); // mesto je oslobođeno
  });

  it('ako se vrati na vreme, ostaje u lobiju', () => {
    const { game, clock, ids, log, state } = setup({ players: 2 });
    game.setConnected(ids[1]!, false);
    clock.advance(LOBBY_DISCONNECT_MS - 1000);
    game.setConnected(ids[1]!, true);
    clock.advance(LOBBY_DISCONNECT_MS * 2);
    expect(state().players).toHaveLength(2);
    expect(log.removed).toEqual([]);
  });

  it('start izbacuje igrače bez veze pre prve runde', () => {
    const { game, ids, log, state } = setup({ players: 3 });
    game.setConnected(ids[2]!, false);
    expect(game.start()).toEqual({ ok: true });
    expect(log.removed).toEqual([ids[2]]);
    expect(state().players.map((p) => p.id)).toEqual([ids[0], ids[1]]);
  });

  it('start ne kreće ako posle izbacivanja ostane manje od 2', () => {
    const { game, ids, state } = setup({ players: 2 });
    game.setConnected(ids[1]!, false);
    expect(game.start()).toEqual({ ok: false, error: 'NOT_ENOUGH_PLAYERS' });
    expect(state().phase).toBe('lobby');
  });

  it('posle starta prekid veze NE izbacuje igrača (fitilj odlučuje)', () => {
    const { game, clock, ids, state } = setup({ players: 3 });
    game.start();
    game.setConnected(ids[1]!, false);
    clock.advance(LOBBY_DISCONNECT_MS + 1);
    expect(state().players).toHaveLength(3);
  });

  it('tajmer iz lobija ne preživi start (igrač koji ode tik pre starta pa se vrati)', () => {
    const { game, clock, ids, log } = setup({ players: 3 });
    game.setConnected(ids[0]!, false);
    game.setConnected(ids[0]!, true);
    game.start();
    expect(clock.pending).toBe(1); // samo tajmer runde
    expect(log.removed).toEqual([]);
  });

  it('token vraća istog igrača', () => {
    const { game } = setup();
    const r = game.join('Ana');
    if (!r.ok) throw new Error();
    expect(game.playerIdForToken(r.token)).toBe(r.playerId);
    expect(game.playerIdForToken('pogresan')).toBeNull();
  });
});

// ───────────────────────── Runda ─────────────────────────

describe('runda', () => {
  it('start daje krompirić nasumičnom igraču, sa pitanjem i rokom od 30 s', () => {
    const { game, clock, log, ids, state } = setup({ players: 3, random: () => 0.99 });
    expect(game.start()).toEqual({ ok: true });
    const s = state();
    expect(s.phase).toBe('playing');
    expect(s.round).toBe(1);
    expect(s.holderId).toBe(ids[2]); // random 0.99 → poslednji
    expect(s.holderStep).toBe('answering');
    expect(s.roundEndsAt).toBe(clock.now() + GAME_RULES.ROUND_MS);
    expect(log.questions).toHaveLength(1);
    expect(log.questions[0]!.playerId).toBe(ids[2]);
  });

  it('tačan odgovor → korak bacanja', () => {
    const { game, answerCorrectly, state } = setup({ players: 2 });
    game.start();
    expect(answerCorrectly()).toEqual({ ok: true, correct: true });
    expect(state().holderStep).toBe('throwing');
  });

  it('pogrešan odgovor → odmah novo (drugo) pitanje, i dalje odgovara', () => {
    const { game, log, answerWrong, state } = setup({ players: 2 });
    game.start();
    const first = log.questions[0]!.q.id;
    expect(answerWrong()).toEqual({ ok: true, correct: false });
    expect(log.questions).toHaveLength(2);
    expect(log.questions[1]!.q.id).not.toBe(first);
    expect(state().holderStep).toBe('answering');
  });

  it('odgovor na staro pitanje (dupli klik) se ignoriše', () => {
    const { game, log, answerWrong, ids } = setup({ players: 2 });
    game.start();
    const old = log.questions[0]!.q.id;
    answerWrong();
    expect(game.answer(ids[0]!, old, 0)).toEqual({ ok: false, error: 'STALE_QUESTION' });
  });

  it('samo holder sme da odgovara i baca', () => {
    const { game, ids, log } = setup({ players: 2 }); // holder = ids[0]
    game.start();
    expect(game.answer(ids[1]!, log.questions[0]!.q.id, 0)).toEqual({ ok: false, error: 'NOT_YOUR_TURN' });
    expect(game.throwTo(ids[1]!, ids[0]!)).toEqual({ ok: false, error: 'NOT_YOUR_TURN' });
  });

  it('ne može da baci pre tačnog odgovora', () => {
    const { game, ids } = setup({ players: 2 });
    game.start();
    expect(game.throwTo(ids[0]!, ids[1]!)).toEqual({ ok: false, error: 'WRONG_STEP' });
  });

  it('bacanje predaje krompirić i novo pitanje meti', () => {
    const { game, ids, log, answerCorrectly, state } = setup({ players: 3 });
    game.start();
    answerCorrectly();
    expect(game.throwTo(ids[0]!, ids[2]!)).toEqual({ ok: true });
    expect(state()).toMatchObject({ holderId: ids[2], previousHolderId: ids[0], holderStep: 'answering' });
    expect(log.thrown).toEqual([[ids[0], ids[2]]]);
    expect(log.questions.at(-1)!.playerId).toBe(ids[2]);
  });

  it('ne sme sebi ni nepostojećem igraču', () => {
    const { game, ids, answerCorrectly } = setup({ players: 3 });
    game.start();
    answerCorrectly();
    expect(game.throwTo(ids[0]!, ids[0]!)).toEqual({ ok: false, error: 'INVALID_TARGET' });
    expect(game.throwTo(ids[0]!, 'nema')).toEqual({ ok: false, error: 'INVALID_TARGET' });
  });

  it('sme da baci bilo kome živom, uključujući i onoga od koga je dobio', () => {
    const { game, ids, answerCorrectly } = setup({ players: 4 });
    game.start();
    answerCorrectly();
    game.throwTo(ids[0]!, ids[1]!);
    answerCorrectly();
    expect(game.validTargets()).toEqual([ids[0], ids[2], ids[3]]);
    expect(game.throwTo(ids[1]!, ids[0]!)).toEqual({ ok: true });
  });

  it('ne sme igraču koji je već ispao', () => {
    const { game, clock, ids, answerCorrectly } = setup({ players: 3 });
    game.start(); // holder ids[0]
    clock.advance(GAME_RULES.ROUND_MS + GAME_RULES.BETWEEN_ROUNDS_MS); // ids[0] ispada, runda 2
    answerCorrectly();
    const holder = game.getPublicState().holderId!;
    expect(game.validTargets()).not.toContain(ids[0]);
    expect(game.throwTo(holder, ids[0]!)).toEqual({ ok: false, error: 'INVALID_TARGET' });
  });

  it('ne sme igraču koji nije povezan', () => {
    const { game, ids, answerCorrectly, state } = setup({ players: 3 });
    game.start();
    game.setConnected(ids[1]!, false);
    answerCorrectly();
    expect(state().validTargets).toEqual([ids[2]]);
    expect(game.throwTo(ids[0]!, ids[1]!)).toEqual({ ok: false, error: 'INVALID_TARGET' });
    expect(game.throwTo(ids[0]!, ids[2]!)).toEqual({ ok: true });
  });

  it('kad se igrač vrati, ponovo je validna meta', () => {
    const { game, ids, answerCorrectly, state } = setup({ players: 3 });
    game.start();
    game.setConnected(ids[1]!, false);
    answerCorrectly();
    game.setConnected(ids[1]!, true);
    expect(state().validTargets).toEqual([ids[1], ids[2]]);
  });

  it('ako niko drugi nije povezan — sme bilo kome živom (holder nikad bez mete)', () => {
    const { game, ids, answerCorrectly } = setup({ players: 3 });
    game.start();
    game.setConnected(ids[1]!, false);
    game.setConnected(ids[2]!, false);
    answerCorrectly();
    expect(game.validTargets()).toEqual([ids[1], ids[2]]);
  });

  it('validTargets je prazan dok holder odgovara', () => {
    const { game, state } = setup({ players: 3 });
    game.start();
    expect(state().validTargets).toEqual([]);
  });

  it('pitanja se ne ponavljaju u partiji dok ima novih', () => {
    const { game, log, answerWrong } = setup({ players: 2, questions: 10, random: Math.random });
    game.start();
    for (let i = 0; i < 9; i++) answerWrong();
    const ids = log.questions.map((x) => x.q.id);
    expect(new Set(ids).size).toBe(10);
    answerWrong(); // ponestalo → kreće ispočetka, ali ne isto pitanje zaredom
    expect(log.questions.at(-1)!.q.id).not.toBe(ids.at(-1));
  });

  it('telefonu se nikad ne šalje tačan odgovor', () => {
    const { game, log } = setup({ players: 2 });
    game.start();
    expect(log.questions[0]!.q).not.toHaveProperty('answer');
  });
});

// ───────────────────────── Eksplozija i kraj ─────────────────────────

describe('eksplozija i pobednik', () => {
  it('posle tačno 30 s holder ispada, a nova runda kreće posle pauze', () => {
    const { game, clock, ids, log, state } = setup({ players: 3 });
    game.start();
    clock.advance(GAME_RULES.ROUND_MS - 1);
    expect(state().phase).toBe('playing');
    clock.advance(1);
    expect(log.exploded).toEqual([ids[0]]);
    expect(state()).toMatchObject({ phase: 'exploded', holderId: null, roundEndsAt: null });
    expect(state().players.find((p) => p.id === ids[0])!.alive).toBe(false);

    clock.advance(GAME_RULES.BETWEEN_ROUNDS_MS);
    expect(state()).toMatchObject({ phase: 'playing', round: 2 });
    expect(state().holderId).not.toBe(ids[0]); // mrtvi ne dobijaju krompirić
  });

  it('eksplodira onaj ko drži krompirić u tom trenutku, ne onaj ko je počeo', () => {
    const { game, clock, ids, log, answerCorrectly } = setup({ players: 2 });
    game.start();
    answerCorrectly();
    game.throwTo(ids[0]!, ids[1]!);
    clock.advance(GAME_RULES.ROUND_MS);
    expect(log.exploded).toEqual([ids[1]]);
  });

  it('4 igrača → igra traje 3 runde (90 s + pauze) i ima pobednika sa kodom', () => {
    const { game, clock, log, state } = setup({ players: 4, random: Math.random });
    game.start();
    for (let r = 1; r <= 3; r++) {
      expect(state().round).toBe(r);
      clock.advance(GAME_RULES.ROUND_MS);
      if (r < 3) clock.advance(GAME_RULES.BETWEEN_ROUNDS_MS);
    }
    const s = state();
    expect(s.phase).toBe('finished');
    expect(log.exploded).toHaveLength(3);
    expect(s.players.filter((p) => p.alive)).toHaveLength(1);
    expect(s.winner!.playerId).toBe(s.players.find((p) => p.alive)!.id);
    expect(s.winner!.winCode).toMatch(/^[A-Z2-9]{4}$/);
    expect(s.winner!.winCode).not.toMatch(/[01OIL]/);
    expect(clock.pending).toBe(0); // nema zaostalih tajmera
  });

  it('posle kraja niko ne može da odgovara ni da baca', () => {
    const { game, clock, ids } = setup({ players: 2 });
    game.start();
    clock.advance(GAME_RULES.ROUND_MS);
    expect(game.getPublicState().phase).toBe('finished');
    expect(game.throwTo(ids[1]!, ids[0]!)).toEqual({ ok: false, error: 'NOT_YOUR_TURN' });
  });
});

// ───────────────────────── Prekid veze i reset ─────────────────────────

describe('prekid veze i reset', () => {
  let s: ReturnType<typeof setup>;
  beforeEach(() => {
    s = setup({ players: 2 });
    s.game.start();
  });

  it('fitilj gori dok je holder odsutan', () => {
    s.game.setConnected(s.ids[0]!, false);
    expect(s.state().players[0]!.connected).toBe(false);
    s.clock.advance(GAME_RULES.ROUND_MS);
    expect(s.log.exploded).toEqual([s.ids[0]]);
  });

  it('holder posle povratka ponovo dobija isto pitanje', () => {
    const q = s.log.questions[0]!.q;
    s.game.setConnected(s.ids[0]!, false);
    s.game.setConnected(s.ids[0]!, true);
    expect(s.log.questions.at(-1)!.q).toEqual(q);
    expect(s.game.getQuestionFor(s.ids[0]!)).toEqual(q);
  });

  it('reset usred runde: sve obrisano, tajmeri ugašeni, igrači obavešteni', () => {
    s.game.reset();
    expect(s.state()).toMatchObject({ phase: 'lobby', players: [], round: 0, holderId: null });
    expect(s.log.removed).toEqual(s.ids);
    expect(s.clock.pending).toBe(0);
    s.clock.advance(GAME_RULES.ROUND_MS * 2);
    expect(s.log.exploded).toEqual([]);
  });

  it('kick radi samo u lobiju', () => {
    expect(s.game.kick(s.ids[1]!)).toEqual({ ok: false, error: 'GAME_IN_PROGRESS' });
  });
});
