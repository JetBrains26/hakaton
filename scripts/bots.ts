/**
 * Botovi — lažni telefoni SAMO ZA TESTIRANJE. Nisu deo servera ni igre.
 * Povezuju se kao pravi igrači, odgovaraju (ponekad pogrešno) i bacaju krompirić.
 *
 *   npm run bots                                   # 3 bota na http://localhost:3000
 *   npm run bots -- --count 2                      # 2 bota (ti si treći sa telefona)
 *   npm run bots -- --url https://vruci-krompiric.onrender.com
 *   npm run bots -- --start --key <HOST_KEY>       # botovi sami pokreću partiju
 *   npm run bots -- --start --loop --key <HOST_KEY> # partija za partijom, bez kraja
 *
 * Opcije:
 *   --url <adresa>       server (podrazumevano http://localhost:3000)
 *   --count <n>          broj botova, 1–4 (podrazumevano 3)
 *   --accuracy <0–1>     koliko često odgovaraju tačno (podrazumevano 0.7)
 *   --speed <x>          množilac brzine; 2 = duplo brže razmišljaju (podrazumevano 1)
 *   --start              kad su svi botovi u lobiju, pokreni partiju (traži --key ili HOST_KEY)
 *   --loop               posle kraja partije sačekaj 8 s, resetuj i kreni ponovo (uz --start)
 *   --key <HOST_KEY>     ključ hosta (ili env HOST_KEY / .env)
 *
 * Zaustavljanje: Ctrl+C.
 */
import { existsSync, readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { io, type Socket } from 'socket.io-client';
import { GAME_RULES, type ClientToServerEvents, type PublicGameState, type QuestionDTO, type ServerToClientEvents } from '../shared/events.js';

type ClientSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

if (existsSync('.env')) process.loadEnvFile('.env');

const { values: opt } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://localhost:3000' },
    count: { type: 'string', default: '3' },
    accuracy: { type: 'string', default: '0.7' },
    speed: { type: 'string', default: '1' },
    start: { type: 'boolean', default: false },
    loop: { type: 'boolean', default: false },
    key: { type: 'string', default: process.env.HOST_KEY ?? '' },
  },
});

const COUNT = Math.min(4, Math.max(1, Number(opt.count)));
const ACCURACY = Math.min(1, Math.max(0, Number(opt.accuracy)));
const SPEED = Math.max(0.1, Number(opt.speed));
if (opt.start && !opt.key) {
  console.error('--start traži ključ hosta: --key <HOST_KEY> ili HOST_KEY u .env');
  process.exit(1);
}

// Botovi znaju tačne odgovore iz lokalnog questions.json (server ih nikad ne šalje telefonu).
const answers = new Map<string, number>(
  (JSON.parse(readFileSync('content/questions.json', 'utf8')) as { id: string; answer: number }[]).map((q) => [q.id, q.answer]),
);

const rand = (min: number, max: number) => (min + Math.random() * (max - min)) / SPEED;
const pick = <T>(xs: T[]) => xs[Math.floor(Math.random() * xs.length)]!;
const log = (who: string, msg: string) => console.log(`${new Date().toLocaleTimeString()}  ${who.padEnd(8)} ${msg}`);

// ───────────────────────── Bot ─────────────────────────

class Bot {
  private socket: ClientSocket;
  private id: string | null = null;
  private token: string | undefined;
  private name: string;
  private timer: NodeJS.Timeout | null = null;
  /** Da ne zakaže bacanje dvaput za isto stanje. */
  private throwScheduled = false;
  private names: Map<string, string> = new Map();

  constructor(private readonly baseName: string) {
    this.name = baseName;
    this.socket = this.connect();
  }

  private connect(): ClientSocket {
    // Token u auth-u se čita pri svakom (ponovnom) povezivanju — kao localStorage na telefonu.
    const s: ClientSocket = io(opt.url!, { auth: (cb) => cb({ role: 'player', token: this.token }) });

    s.on('connect', () => {
      if (!this.id) void this.join();
    });
    s.on('connect_error', (e) => log(this.name, `❌ ne mogu da se povežem: ${e.message}`));
    s.on('player:question', (q) => this.onQuestion(q));
    s.on('player:missed', ({ reason }) => {
      if (reason === 'timeout') log(this.name, '⏱ istekao rok za odgovor');
    });
    s.on('game:state', (st) => this.onState(st));
    s.on('player:removed', () => {
      log(this.name, '👋 izbačen (reset) — vraćam se u lobi');
      this.id = null;
      this.token = undefined;
      this.cancel();
      setTimeout(() => void this.join(), 1000 + Math.random() * 1000);
    });
    return s;
  }

  private async join(attempt = 0): Promise<void> {
    const res = await this.socket.emitWithAck('player:join', { name: this.name });
    if (res.ok) {
      this.id = res.playerId;
      this.token = res.token;
      log(this.name, '✅ u lobiju');
    } else if (res.error === 'NAME_TAKEN' && attempt < 5) {
      this.name = `${this.baseName}-${Math.floor(Math.random() * 100)}`;
      return this.join(attempt + 1);
    } else if (res.error === 'GAME_IN_PROGRESS') {
      log(this.name, '⏳ partija u toku — probam ponovo za 5 s');
      setTimeout(() => void this.join(attempt), 5000);
    } else {
      log(this.name, `❌ prijava odbijena: ${res.error}`);
    }
  }

  private onQuestion(q: QuestionDTO): void {
    this.cancel();
    const correctIdx = answers.get(q.id);
    const knows = correctIdx !== undefined && Math.random() < ACCURACY;
    const choice = knows ? correctIdx : pick([0, 1, 2, 3].filter((i) => i !== correctIdx));
    this.timer = setTimeout(async () => {
      const res = await this.socket.emitWithAck('player:answer', { questionId: q.id, choice });
      if (res.ok) log(this.name, res.correct ? `✔ tačno: ${q.text}` : `✘ pogrešno: ${q.text}`);
    }, rand(1200, 4600)); // rok je GAME_RULES.ANSWER_MS (9 s); spori botovi (--speed < 1) ponekad zakasne
  }

  private onState(st: PublicGameState): void {
    for (const p of st.players) this.names.set(p.id, p.name);
    const myTurnToThrow = st.phase === 'playing' && st.holderId === this.id && st.holderStep === 'throwing';

    if (!myTurnToThrow) {
      this.throwScheduled = false;
      // Više ne drži krompirić (eksplozija, kraj) — otkaži zakazani odgovor.
      if (st.holderId !== this.id) this.cancel();
      if (st.phase === 'finished' && st.winner?.playerId === this.id) log(this.name, `🏆 POBEDA! kod: ${st.winner.winCode}`);
      return;
    }
    if (this.throwScheduled || st.validTargets.length === 0) return;
    this.throwScheduled = true;
    this.timer = setTimeout(async () => {
      const target = pick(st.validTargets);
      const res = await this.socket.emitWithAck('player:throw', { targetId: target });
      if (res.ok) log(this.name, `🥔 → ${this.names.get(target) ?? target}`);
      else this.throwScheduled = false;
    }, rand(500, 1800)); // rok za bacanje je 3 s (GAME_RULES.THROW_MS)
  }

  private cancel(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  close(): void {
    this.cancel();
    this.socket.close();
  }
}

// ───────────────────────── Host (opciono) ─────────────────────────

function runHost(): ClientSocket {
  const host: ClientSocket = io(opt.url!, { auth: { role: 'host', hostKey: opt.key! } });
  let starting = false;
  let resetting = false;
  const names = new Map<string, string>();

  host.on('connect_error', (e) => log('HOST', `❌ ${e.message === 'UNAUTHORIZED' ? 'pogrešan HOST_KEY' : e.message}`));
  host.on('game:eliminated', ({ playerId, round, reason }) =>
    log('HOST', `${reason === 'boom' ? '💥' : '✘'.repeat(GAME_RULES.MAX_WRONG)} runda ${round}: ispao ${names.get(playerId) ?? playerId} (${reason === 'boom' ? 'eksplozija' : `${GAME_RULES.MAX_WRONG} greške`})`),
  );
  host.on('game:thrown', ({ fromId, toId, auto }) => {
    if (auto) log('HOST', `⏱ ${names.get(fromId) ?? fromId} nije bacio na vreme → ${names.get(toId) ?? toId}`);
  });
  host.on('game:state', async (st) => {
    for (const p of st.players) names.set(p.id, p.name);
    if (st.phase === 'lobby' && !starting && st.players.length >= COUNT) {
      starting = true;
      log('HOST', `▶ start (${st.players.map((p) => p.name).join(', ')})`);
      const res = await host.emitWithAck('host:start');
      if (!res.ok) log('HOST', `start odbijen: ${res.error}`);
      starting = false;
    }
    if (st.phase === 'finished' && st.winner) {
      log('HOST', `🏁 pobednik: ${st.winner.name} (${st.winner.winCode})`);
      if (opt.loop && !resetting) {
        resetting = true;
        setTimeout(async () => {
          await host.emitWithAck('host:reset');
          resetting = false;
        }, 8000);
      }
    }
  });
  return host;
}

// ───────────────────────── Main ─────────────────────────

log('BOTS', `${COUNT} bota → ${opt.url}  (tačnost ${ACCURACY * 100}%, brzina ×${SPEED})`);
const bots = Array.from({ length: COUNT }, (_, i) => new Bot(`Bot ${i + 1}`));
const host = opt.start ? runHost() : null;

process.on('SIGINT', () => {
  log('BOTS', 'gasim botove');
  bots.forEach((b) => b.close());
  host?.close();
  process.exit(0);
});
