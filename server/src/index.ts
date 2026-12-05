import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import express from 'express';
import { Server, type Socket } from 'socket.io';
import type { ClientToServerEvents, HandshakeAuth, ServerToClientEvents } from '../../shared/events.js';
import { Game } from './game/Game.js';
import { loadQuestions } from './questions.js';

// Lokalno čita .env (na Render-u se promenljive postavljaju u dashboard-u).
if (existsSync('.env')) process.loadEnvFile('.env');

const PORT = Number(process.env.PORT ?? 3000);
const HOST_KEY = process.env.HOST_KEY ?? '';
const ROOT = process.cwd();
const CLIENT_DIST = resolve(ROOT, 'client/dist');

if (!HOST_KEY) console.warn('⚠️  HOST_KEY nije postavljen — host stranica neće moći da se poveže. Vidi .env.example');

interface SocketData {
  role: 'host' | 'player';
  playerId: string | null;
}
type GameSocket = Socket<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>;

// ───────────────────────── HTTP ─────────────────────────

const app = express();
app.get('/health', (_req, res) => {
  res.json({ ok: true });
});

if (existsSync(CLIENT_DIST)) {
  app.use(express.static(CLIENT_DIST));
  app.get('/host', (_req, res) => res.sendFile(resolve(CLIENT_DIST, 'host.html')));
} else {
  app.get('/', (_req, res) => {
    res.type('text').send('Server radi. Frontend još nije buildovan (client/dist ne postoji).');
  });
}

const httpServer = createServer(app);
const io = new Server<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>(httpServer, {
  // Telefoni često kratko gube vezu (zaključan ekran, prelazak Wi-Fi ↔ 4G).
  pingInterval: 5_000,
  pingTimeout: 5_000,
});

// ───────────────────────── Igra ─────────────────────────

/** Socket sobe: 'host' = laptop(ovi), 'player:<id>' = telefon konkretnog igrača. */
const playerRoom = (id: string) => `player:${id}`;

const game = new Game({
  questions: loadQuestions(resolve(ROOT, 'content/questions.json')),
  listener: {
    stateChanged: () => io.emit('game:state', game.getPublicState()),
    question: (playerId, q) => io.to(playerRoom(playerId)).emit('player:question', q),
    exploded: (playerId, round) => io.emit('game:exploded', { playerId, round }),
    thrown: (fromId, toId) => io.emit('game:thrown', { fromId, toId }),
    removed: (playerId) => {
      io.to(playerRoom(playerId)).emit('player:removed');
      io.in(playerRoom(playerId)).socketsLeave(playerRoom(playerId));
      for (const s of io.sockets.sockets.values()) if (s.data.playerId === playerId) s.data.playerId = null;
    },
  },
});

// ───────────────────────── Autentikacija ─────────────────────────

io.use((socket, next) => {
  const auth = socket.handshake.auth as Partial<HandshakeAuth>;
  if (auth.role === 'host') {
    if (!HOST_KEY || auth.hostKey !== HOST_KEY) return next(new Error('UNAUTHORIZED'));
    socket.data = { role: 'host', playerId: null };
    return next();
  }
  socket.data = {
    role: 'player',
    playerId: game.playerIdForToken(auth.role === 'player' ? auth.token : undefined),
  };
  next();
});

// ───────────────────────── Događaji ─────────────────────────

/**
 * Omotač za handlere: loš payload sa klijenta ili bug u logici ne sme da obori server usred partije.
 * Ako klijent nije poslao ack funkciju, odgovor se tiho preskače.
 */
function safe<A extends unknown[]>(name: string, fn: (...args: A) => void) {
  return (...args: A) => {
    try {
      fn(...args);
    } catch (err) {
      console.error(`Greška u handleru '${name}':`, err);
      const ack = args.at(-1);
      if (typeof ack === 'function') ack({ ok: false, error: 'SERVER_ERROR' });
    }
  };
}

io.on('connection', (socket: GameSocket) => {
  const { role } = socket.data;

  if (role === 'host') {
    socket.join('host');
    socket.on('host:start', safe('host:start', (ack) => ack(game.start())));
    socket.on(
      'host:reset',
      safe('host:reset', (ack) => {
        game.reset();
        ack({ ok: true });
      }),
    );
    socket.on('host:kick', safe('host:kick', ({ playerId }, ack) => ack(game.kick(playerId))));
  } else {
    // Povratak posle prekida veze (važeći token iz handshake-a).
    const returning = socket.data.playerId;
    if (returning) {
      socket.join(playerRoom(returning));
      game.setConnected(returning, true);
      const q = game.getQuestionFor(returning);
      if (q) socket.emit('player:question', q);
    }

    socket.on(
      'player:join',
      safe('player:join', ({ name }, ack) => {
        if (socket.data.playerId) return ack({ ok: false, error: 'GAME_IN_PROGRESS' });
        const res = game.join(name);
        if (res.ok) {
          socket.data.playerId = res.playerId;
          socket.join(playerRoom(res.playerId));
        }
        ack(res);
      }),
    );

    socket.on(
      'player:answer',
      safe('player:answer', ({ questionId, choice }, ack) => {
        const id = socket.data.playerId;
        ack(id ? game.answer(id, questionId, choice) : { ok: false, error: 'UNAUTHORIZED' });
      }),
    );

    socket.on(
      'player:throw',
      safe('player:throw', ({ targetId }, ack) => {
        const id = socket.data.playerId;
        ack(id ? game.throwTo(id, targetId) : { ok: false, error: 'UNAUTHORIZED' });
      }),
    );

    socket.on('disconnect', () => {
      const id = socket.data.playerId;
      // Isti igrač može imati više tabova — označi ga kao odsutnog tek kad nema nijedan socket.
      if (!id) return;
      const stillConnected = (io.sockets.adapter.rooms.get(playerRoom(id))?.size ?? 0) > 0;
      if (!stillConnected) game.setConnected(id, false);
    });
  }

  socket.emit('game:state', game.getPublicState());
});

httpServer.listen(PORT, () => {
  console.log(`🥔 Vrući krompirić server na http://localhost:${PORT}`);
});
