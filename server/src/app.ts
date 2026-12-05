import { createServer, type Server as HttpServer } from 'node:http';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import express from 'express';
import { Server, type Socket } from 'socket.io';
import type { ClientToServerEvents, HandshakeAuth, ServerToClientEvents } from '../../shared/events.js';
import { Game, type GameOptions } from './game/Game.js';
import type { Question } from './questions.js';

/**
 * Sklapa ceo server (HTTP + Socket.IO + igra), ali ga NE pokreće — to radi index.ts.
 * Odvojeno da bi testovi mogli da podignu pravi server na nasumičnom portu.
 */

interface SocketData {
  role: 'host' | 'player';
  playerId: string | null;
}
type GameSocket = Socket<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>;
export type GameIO = Server<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>;

export interface AppOptions {
  hostKey: string;
  questions: Question[];
  /** Folder sa buildovanim frontendom; ako ne postoji, '/' vraća poruku da frontend nije buildovan. */
  clientDist?: string;
  /** Prosleđuje se igri (npr. kraći lobi tajmer u testovima). */
  gameOptions?: Pick<GameOptions, 'clock' | 'random' | 'lobbyDisconnectMs' | 'timings'>;
}

export interface GameServer {
  httpServer: HttpServer;
  io: GameIO;
  game: Game;
}

/** Adrese sa kojih frontend u razvoju sme da se poveže: localhost i lokalna mreža (bilo koji port). */
export const DEV_ORIGINS = [
  /^http:\/\/localhost(:\d+)?$/,
  /^http:\/\/127\.0\.0\.1(:\d+)?$/,
  /^http:\/\/192\.168\.\d{1,3}\.\d{1,3}(:\d+)?$/,
  /^http:\/\/10\.\d{1,3}\.\d{1,3}\.\d{1,3}(:\d+)?$/,
];

/** Socket sobe: 'host' = laptop(ovi), 'player:<id>' = telefon(i) konkretnog igrača. */
const playerRoom = (id: string) => `player:${id}`;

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

export function createGameServer(opts: AppOptions): GameServer {
  // ───────────────────────── HTTP ─────────────────────────

  const app = express();
  app.get('/health', (_req, res) => {
    res.json({ ok: true });
  });

  const dist = opts.clientDist;
  if (dist && existsSync(dist)) {
    app.use(express.static(dist));
    app.get('/host', (_req, res) => res.sendFile(resolve(dist, 'host.html')));
  } else {
    app.get('/', (_req, res) => {
      res.type('text').send('Server radi. Frontend još nije buildovan (client/dist ne postoji).');
    });
  }

  const httpServer = createServer(app);
  const io: GameIO = new Server(httpServer, {
    // Telefoni često kratko gube vezu (zaključan ekran, prelazak između Wi-Fi i 4G).
    pingInterval: 5_000,
    pingTimeout: 5_000,
    // Frontend u razvoju (npr. Vite na localhost:5173 ili telefon na istoj Wi-Fi mreži)
    // sme da se poveže direktno na ovaj server. U produkciji je frontend na istoj adresi pa CORS nije potreban.
    cors: { origin: DEV_ORIGINS },
  });

  // ───────────────────────── Igra ─────────────────────────

  const game: Game = new Game({
    ...opts.gameOptions,
    questions: opts.questions,
    listener: {
      stateChanged: () => io.emit('game:state', game.getPublicState()),
      question: (playerId, q) => io.to(playerRoom(playerId)).emit('player:question', q),
      missed: (playerId, reason, wrongStreak) => io.to(playerRoom(playerId)).emit('player:missed', { reason, wrongStreak }),
      eliminated: (playerId, round, reason) => io.emit('game:eliminated', { playerId, round, reason }),
      thrown: (fromId, toId, auto) => io.emit('game:thrown', { fromId, toId, auto }),
      removed: (playerId) => {
        io.to(playerRoom(playerId)).emit('player:removed');
        io.in(playerRoom(playerId)).socketsLeave(playerRoom(playerId));
        for (const s of io.sockets.sockets.values()) if (s.data.playerId === playerId) s.data.playerId = null;
      },
    },
  });

  // ───────────────────────── Autentikacija ─────────────────────────

  io.use((socket, next) => {
    const auth = (socket.handshake.auth ?? {}) as Partial<HandshakeAuth>;
    if (auth.role === 'host') {
      if (!opts.hostKey || auth.hostKey !== opts.hostKey) return next(new Error('UNAUTHORIZED'));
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

  io.on('connection', (socket: GameSocket) => {
    if (socket.data.role === 'host') {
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
        // Ako je igrač bio odsutan, setConnected sam ponovo šalje pitanje (celoj sobi igrača).
        // Ako je već bio povezan (drugi tab), pošalji pitanje samo ovom socketu.
        if (!game.setConnected(returning, true)) {
          const q = game.getQuestionFor(returning);
          if (q) socket.emit('player:question', q);
        }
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

  return { httpServer, io, game };
}
