import { beforeEach, describe, expect, it } from 'vitest';
import { GAME_RULES, type QuestionDTO } from '../../shared/events.js';
import { Game, LOBBY_DISCONNECT_MS, type Clock, type GameListener, type Timings } from '../src/game/Game.js';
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

/** Bez rokova za odgovor i bacanje — za testove koji proveravaju samo fitilj. */
const NO_LIMITS: Partial<Timings> = { ANSWER_MS: 1e9, THROW_MS: 1e9 };
/** Sa random = 0 fitilj traje tačno FUSE_MIN_MS. */
const FUSE = GAME_RULES.FUSE_MIN_MS;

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

function setup(opts: { players?: number; questions?: number; random?: () => number; timings?: Partial<Timings> } = {}) {
  const clock = new FakeClock();
  const questions = makeQuestions(opts.questions ?? 20);
  const log = {
    questions: [] as { playerId: string; q: QuestionDTO }[],
    missed: [] as { playerId: string; reason: 'wrong' | 'timeout'; wrongStreak: number }[],
    /** Ispali zbog eksplozije. */
    exploded: [] as string[],
    /** Ispali zbog MAX_WRONG grešaka. */
    wrongOut: [] as string[],
    thrown: [] as [string, string][],
    autoThrown: [] as [string, string][],
    removed: [] as string[],
    stateChanges: 0,
  };
  const listener: GameListener = {
    stateChanged: () => log.stateChanges++,
    question: (playerId, q) => log.questions.push({ playerId, q }),
    missed: (playerId, reason, wrongStreak) => log.missed.push({ playerId, reason, wrongStreak }),
    eliminated: (id, _round, reason) => (reason === 'boom' ? log.exploded : log.wrongOut).push(id),
    thrown: (a, b, auto) => (auto ? log.autoThrown : log.thrown).push([a, b]),
    removed: (id) => log.removed.push(id),
  };
  const game = new Game({ questions, listener, clock, random: opts.random ?? (() => 0), timings: opts.timings });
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
    const { game, clock, ids, state } = setup({ players: 3, timings: NO_LIMITS });
    game.start();
    game.setConnected(ids[1]!, false);
    clock.advance(LOBBY_DISCONNECT_MS + 1);
    expect(state().players).toHaveLength(3);
    expect(state().players.every((p) => p.alive)).toBe(true);
  });

  it('tajmer iz lobija ne preživi start (igrač koji ode tik pre starta pa se vrati)', () => {
    const { game, clock, ids, log } = setup({ players: 3 });
    game.setConnected(ids[0]!, false);
    game.setConnected(ids[0]!, true);
    game.start();
    // samo tajmeri runde: 3 faze vrućine + pucanje + fitilj, i rok za odgovor
    expect(clock.pending).toBe(GAME_RULES.HEAT_AT.length + 2 + 1);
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
  it('start daje krompirić nasumičnom igraču, sa pitanjem i rokom od 5 s — bez vremena fitilja', () => {
    const { game, clock, log, ids, state } = setup({ players: 3, random: () => 0.99 });
    expect(game.start()).toEqual({ ok: true });
    const s = state();
    expect(s.phase).toBe('playing');
    expect(s.round).toBe(1);
    expect(s.holderId).toBe(ids[2]); // random 0.99 → poslednji
    expect(s.holderStep).toBe('answering');
    expect(s.stepEndsAt).toBe(clock.now() + GAME_RULES.ANSWER_MS);
    expect(s.stepMs).toBe(GAME_RULES.ANSWER_MS);
    expect(s).toMatchObject({ heat: 0, cracking: false, wrongStreak: 0 });
    expect(s).not.toHaveProperty('roundEndsAt'); // trajanje fitilja se nikad ne šalje
    expect(log.questions).toHaveLength(1);
    expect(log.questions[0]!.playerId).toBe(ids[2]);
  });

  it('tačan odgovor → korak bacanja sa rokom od 3 s', () => {
    const { game, clock, answerCorrectly, state } = setup({ players: 2 });
    game.start();
    expect(answerCorrectly()).toEqual({ ok: true, correct: true });
    expect(state()).toMatchObject({ holderStep: 'throwing', stepMs: GAME_RULES.THROW_MS, stepEndsAt: clock.now() + GAME_RULES.THROW_MS });
  });

  it('pogrešan odgovor → odmah novo (drugo) pitanje, i dalje odgovara', () => {
    const { game, log, answerWrong, state } = setup({ players: 2 });
    game.start();
    const first = log.questions[0]!.q.id;
    expect(answerWrong()).toEqual({ ok: true, correct: false });
    expect(log.questions).toHaveLength(2);
    expect(log.questions[1]!.q.id).not.toBe(first);
    expect(state()).toMatchObject({ holderStep: 'answering', wrongStreak: 1 });
    expect(log.missed).toEqual([{ playerId: log.questions[0]!.playerId, reason: 'wrong', wrongStreak: 1 }]);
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
    const { game, clock, ids, answerCorrectly } = setup({ players: 3, timings: NO_LIMITS });
    game.start(); // holder ids[0]
    clock.advance(FUSE + GAME_RULES.BETWEEN_ROUNDS_MS); // ids[0] ispada, runda 2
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

  it('pitanja se ne ponavljaju u partiji dok ima novih, ni isto zaredom posle toga', () => {
    const { game, log, ids, answerWrong, answerCorrectly, state } = setup({ players: 2, questions: 10, random: Math.random });
    game.start();
    // jedna greška, pa tačno i bacanje drugom (dve greške zaredom bi izbacile igrača)
    const throwOn = () => {
      answerCorrectly();
      const h = state().holderId!;
      game.throwTo(h, ids.find((x) => x !== h)!);
    };
    for (let i = 0; i < 4; i++) {
      answerWrong();
      throwOn();
    }
    answerWrong();
    const qids = log.questions.map((x) => x.q.id);
    expect(qids).toHaveLength(10);
    expect(new Set(qids).size).toBe(10);
    throwOn(); // ponestalo → kreće ispočetka, ali ne isto pitanje zaredom
    expect(log.questions.at(-1)!.q.id).not.toBe(qids.at(-1));
  });

  it('telefonu se nikad ne šalje tačan odgovor', () => {
    const { game, log } = setup({ players: 2 });
    game.start();
    expect(log.questions[0]!.q).not.toHaveProperty('answer');
  });
});

// ───────────────────────── Rokovi i greške ─────────────────────────

describe('rokovi i greške', () => {
  it('istek roka za odgovor (ANSWER_MS) računa se kao greška → novo pitanje sa novim rokom', () => {
    const { game, clock, log, ids, state } = setup({ players: 2 });
    game.start();
    clock.advance(GAME_RULES.ANSWER_MS - 1);
    expect(log.missed).toEqual([]);
    clock.advance(1);
    expect(log.missed).toEqual([{ playerId: ids[0], reason: 'timeout', wrongStreak: 1 }]);
    expect(log.questions).toHaveLength(2);
    expect(state()).toMatchObject({ holderId: ids[0], holderStep: 'answering', wrongStreak: 1, stepEndsAt: clock.now() + GAME_RULES.ANSWER_MS });
  });

  it('MAX_WRONG grešaka zaredom → igrač ispada, fitilj gori dalje, krompirić posle pauze ide nasumičnom živom', () => {
    const { game, clock, log, ids, answerWrong, state } = setup({ players: 3 });
    game.start();
    for (let i = 1; i < GAME_RULES.MAX_WRONG; i++) answerWrong();
    expect(log.wrongOut).toEqual([]); // jedna greška manje — još je u igri
    expect(state().wrongStreak).toBe(GAME_RULES.MAX_WRONG - 1);
    expect(answerWrong()).toEqual({ ok: true, correct: false });
    expect(log.wrongOut).toEqual([ids[0]]);
    expect(state()).toMatchObject({ phase: 'playing', holderId: null, holderStep: null, stepEndsAt: null });
    expect(state().players.find((p) => p.id === ids[0])!.alive).toBe(false);

    clock.advance(GAME_RULES.PASS_AFTER_ELIMINATION_MS - 1);
    expect(state().holderId).toBeNull();
    clock.advance(1);
    const s = state();
    expect([ids[1], ids[2]]).toContain(s.holderId);
    expect(s).toMatchObject({ holderStep: 'answering', wrongStreak: 0, round: 1 });
  });

  it('greške pa istek roka takođe izbacuju (istek se broji kao greška)', () => {
    const { game, clock, log, ids, answerWrong } = setup({ players: 3 });
    game.start();
    for (let i = 1; i < GAME_RULES.MAX_WRONG; i++) answerWrong();
    clock.advance(GAME_RULES.ANSWER_MS);
    expect(log.missed.map((m) => m.reason)).toEqual([...Array(GAME_RULES.MAX_WRONG - 1).fill('wrong'), 'timeout']);
    expect(log.wrongOut).toEqual([ids[0]]);
  });

  it('samo istekli rokovi (igrač ne odgovara) izbacuju posle MAX_WRONG × ANSWER_MS', () => {
    const { game, clock, log, ids } = setup({ players: 3, timings: { FUSE_MIN_MS: 1e9, FUSE_MAX_MS: 1e9 } });
    game.start();
    clock.advance(GAME_RULES.MAX_WRONG * GAME_RULES.ANSWER_MS - 1);
    expect(log.wrongOut).toEqual([]);
    clock.advance(1);
    expect(log.wrongOut).toEqual([ids[0]]);
  });

  it('tačan odgovor resetuje brojač grešaka, a svaki novi krompirić daje pun broj pokušaja', () => {
    const { game, log, ids, answerWrong, answerCorrectly, state } = setup({ players: 2 });
    game.start();
    answerWrong();
    answerCorrectly();
    expect(state().wrongStreak).toBe(0);
    game.throwTo(ids[0]!, ids[1]!);
    answerWrong(); // ids[1]: 1 greška
    answerCorrectly();
    game.throwTo(ids[1]!, ids[0]!);
    answerWrong(); // ids[0] ponovo ima pun broj pokušaja
    expect(log.wrongOut).toEqual([]);
    expect(state()).toMatchObject({ holderId: ids[0], wrongStreak: 1 });
  });

  it('rok za bacanje (3 s): ako holder ne baci, server baca nasumičnoj validnoj meti', () => {
    const { game, clock, log, ids, answerCorrectly, state } = setup({ players: 3 });
    game.start();
    answerCorrectly();
    clock.advance(GAME_RULES.THROW_MS - 1);
    expect(log.autoThrown).toEqual([]);
    clock.advance(1);
    expect(log.autoThrown).toHaveLength(1);
    expect(log.autoThrown[0]![0]).toBe(ids[0]);
    expect([ids[1], ids[2]]).toContain(state().holderId);
    expect(state()).toMatchObject({ previousHolderId: ids[0], holderStep: 'answering' });
  });

  it('bacanje na vreme poništava automatsko bacanje', () => {
    const { game, clock, log, ids, answerCorrectly } = setup({ players: 3 });
    game.start();
    answerCorrectly();
    game.throwTo(ids[0]!, ids[1]!);
    clock.advance(GAME_RULES.THROW_MS);
    expect(log.autoThrown).toEqual([]);
  });

  it('ako posle ispadanja zbog grešaka ostane jedan igrač — kraj igre, bez zaostalih tajmera', () => {
    const { game, clock, ids, answerWrong, state } = setup({ players: 2 });
    game.start();
    for (let i = 0; i < GAME_RULES.MAX_WRONG; i++) answerWrong();
    const s = state();
    expect(s.phase).toBe('finished');
    expect(s.winner!.playerId).toBe(ids[1]);
    expect(clock.pending).toBe(0);
  });
});

// ───────────────────────── Fitilj i vrućina ─────────────────────────

describe('fitilj i vrućina', () => {
  it('fitilj traje nasumično između FUSE_MIN_MS i FUSE_MAX_MS', () => {
    const { game, clock, log, state } = setup({ players: 2, random: () => 0.99, timings: NO_LIMITS });
    game.start();
    const fuse = Math.round(GAME_RULES.FUSE_MIN_MS + 0.99 * (GAME_RULES.FUSE_MAX_MS - GAME_RULES.FUSE_MIN_MS));
    clock.advance(fuse - 1);
    expect(state().phase).toBe('playing');
    clock.advance(1);
    expect(log.exploded).toHaveLength(1);
  });

  it('vrućina raste kroz faze, a krompirić puca tik pred eksploziju', () => {
    // random 0.5 → fitilj tačno na sredini, pragovi bez pomaka
    const { game, clock, state } = setup({ players: 3, random: () => 0.5, timings: NO_LIMITS });
    game.start();
    const fuse = (GAME_RULES.FUSE_MIN_MS + GAME_RULES.FUSE_MAX_MS) / 2;
    const [h1, h2, h3] = GAME_RULES.HEAT_AT.map((x) => Math.round(fuse * x));
    expect(state().heat).toBe(0);
    clock.advance(h1! - 1);
    expect(state().heat).toBe(0);
    clock.advance(1);
    expect(state().heat).toBe(1);
    clock.advance(h2! - h1!);
    expect(state().heat).toBe(2);
    clock.advance(h3! - h2!);
    expect(state()).toMatchObject({ heat: 3, cracking: false });
    clock.advance(fuse - GAME_RULES.CRACK_MS - h3!);
    expect(state().cracking).toBe(true);
    clock.advance(GAME_RULES.CRACK_MS);
    expect(state()).toMatchObject({ phase: 'exploded', heat: 0, cracking: false });
  });

  it('pragovi vrućine imaju nasumičan pomak (±HEAT_JITTER)', () => {
    const { game, clock, state } = setup({ players: 2, random: () => 0, timings: NO_LIMITS });
    game.start();
    // random 0 → prag je ranije: (0.4 - 0.06) * FUSE
    clock.advance(Math.round(FUSE * (GAME_RULES.HEAT_AT[0] - GAME_RULES.HEAT_JITTER)));
    expect(state().heat).toBe(1);
  });

  it('ako fitilj izgori dok je krompirić "u vazduhu", sledeći holder dobija bar ANSWER_MS', () => {
    // Fitilj izgori 1 s posle ispadanja — dok krompirić još "leti" (PASS_AFTER_ELIMINATION_MS > 1 s).
    const fuse = GAME_RULES.ANSWER_MS + 1_000;
    const { game, clock, log, ids, answerWrong, state } = setup({
      players: 3,
      timings: { FUSE_MIN_MS: fuse, FUSE_MAX_MS: fuse, THROW_MS: 1e9 },
    });
    game.start();
    for (let i = 1; i < GAME_RULES.MAX_WRONG; i++) answerWrong();
    clock.advance(GAME_RULES.ANSWER_MS); // poslednja greška (istek) → ids[0] ispada u t=ANSWER_MS
    expect(log.wrongOut).toEqual([ids[0]]);
    clock.advance(fuse - GAME_RULES.ANSWER_MS); // fitilj izgoreo, niko ne drži
    expect(log.exploded).toEqual([]);
    clock.advance(GAME_RULES.PASS_AFTER_ELIMINATION_MS); // krompirić dobija neko
    const holder = state().holderId!;
    expect(holder).not.toBeNull();
    clock.advance(GAME_RULES.ANSWER_MS - 1); // eksplozija je odložena za PASS_AFTER_ELIMINATION_MS + ANSWER_MS
    expect(log.exploded).toEqual([]);
    clock.advance(1);
    expect(log.exploded).toEqual([holder]);
  });
});

// ───────────────────────── Eksplozija i kraj ─────────────────────────

describe('eksplozija i pobednik', () => {
  it('kad fitilj izgori holder ispada, a nova runda kreće posle pauze', () => {
    const { game, clock, ids, log, state } = setup({ players: 3, timings: NO_LIMITS });
    game.start();
    clock.advance(FUSE - 1);
    expect(state().phase).toBe('playing');
    clock.advance(1);
    expect(log.exploded).toEqual([ids[0]]);
    expect(state()).toMatchObject({ phase: 'exploded', holderId: null, heat: 0 });
    expect(state().players.find((p) => p.id === ids[0])!.alive).toBe(false);

    clock.advance(GAME_RULES.BETWEEN_ROUNDS_MS);
    expect(state()).toMatchObject({ phase: 'playing', round: 2, heat: 0 });
    expect(state().holderId).not.toBe(ids[0]); // mrtvi ne dobijaju krompirić
  });

  it('eksplodira onaj ko drži krompirić u tom trenutku, ne onaj ko je počeo', () => {
    const { game, clock, ids, log, answerCorrectly } = setup({ players: 2, timings: NO_LIMITS });
    game.start();
    answerCorrectly();
    game.throwTo(ids[0]!, ids[1]!);
    clock.advance(FUSE);
    expect(log.exploded).toEqual([ids[1]]);
  });

  it('4 igrača → igra traje 3 runde i ima pobednika sa kodom', () => {
    const { game, clock, log, state } = setup({ players: 4, timings: NO_LIMITS });
    game.start();
    for (let r = 1; r <= 3; r++) {
      expect(state().round).toBe(r);
      clock.advance(FUSE);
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
    const { game, clock, ids } = setup({ players: 2, timings: NO_LIMITS });
    game.start();
    clock.advance(FUSE);
    expect(game.getPublicState().phase).toBe('finished');
    expect(game.throwTo(ids[1]!, ids[0]!)).toEqual({ ok: false, error: 'NOT_YOUR_TURN' });
  });
});

// ───────────────────────── Prekid veze i reset ─────────────────────────

describe('prekid veze i reset', () => {
  let s: ReturnType<typeof setup>;
  beforeEach(() => {
    s = setup({ players: 2, timings: NO_LIMITS });
    s.game.start();
  });

  it('fitilj gori dok je holder odsutan', () => {
    s.game.setConnected(s.ids[0]!, false);
    expect(s.state().players[0]!.connected).toBe(false);
    s.clock.advance(FUSE);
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
    expect(s.state()).toMatchObject({ phase: 'lobby', players: [], round: 0, holderId: null, heat: 0, stepEndsAt: null });
    expect(s.log.removed).toEqual(s.ids);
    expect(s.clock.pending).toBe(0);
    s.clock.advance(GAME_RULES.FUSE_MAX_MS * 2);
    expect(s.log.exploded).toEqual([]);
  });

  it('kick radi samo u lobiju', () => {
    expect(s.game.kick(s.ids[1]!)).toEqual({ ok: false, error: 'GAME_IN_PROGRESS' });
  });
});
