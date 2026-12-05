import { io, type Socket } from 'socket.io-client';
import type { Ack, ClientToServerEvents, PublicGameState, ServerToClientEvents } from '../../../shared/events.js';
import { renderHost, updateCountdown } from './render.js';
import './host.css';

type HostSocket = Socket<ServerToClientEvents, ClientToServerEvents>;
type ConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

const app = document.querySelector<HTMLDivElement>('#app');
if (!app) throw new Error('Host app element is missing');
const hostApp = app;

let socket: HostSocket | null = null;
let state: PublicGameState | null = null;
let connectionStatus: ConnectionStatus = 'disconnected';
let serverClockOffset = 0;
let notice = '';

function render(): void {
  hostApp.innerHTML = renderHost(state, connectionStatus, notice);
  updateCountdown(state, serverClockOffset);
}

function connectToHost(hostKey: string): void {
  socket?.disconnect();
  state = null;
  notice = '';
  connectionStatus = 'connecting';
  render();

  socket = io(window.location.origin, {
    auth: { role: 'host', hostKey },
  }) as HostSocket;

  socket.on('connect', () => {
    connectionStatus = 'connected';
    notice = '';
    render();
  });

  socket.on('connect_error', (error) => {
    connectionStatus = 'error';
    notice = error.message === 'UNAUTHORIZED'
      ? 'Pogrešan ključ voditelja. Proveri HOST_KEY na serveru.'
      : 'Ne mogu da se povežem sa serverom. Proveri da li server radi.';
    render();
  });

  socket.on('disconnect', () => {
    connectionStatus = 'disconnected';
    notice = 'Veza je prekinuta. Pokušavam ponovo da se povežem…';
    render();
  });

  socket.on('game:state', (nextState) => {
    state = nextState;
    serverClockOffset = Date.now() - nextState.serverNow;
    render();
  });

  socket.on('game:exploded', ({ playerId }) => {
    const player = state?.players.find(({ id }) => id === playerId);
    notice = player ? `${player.name} je ispao iz igre.` : 'Runda je završena.';
    render();
  });

  socket.on('game:thrown', ({ fromId, toId }) => {
    const from = state?.players.find(({ id }) => id === fromId);
    const to = state?.players.find(({ id }) => id === toId);
    if (from && to) notice = `${from.name} je bacio krompirić igraču ${to.name}.`;
    render();
  });
}

function showAck(result: Ack): void {
  if (result.ok) {
    notice = '';
    render();
    return;
  }

  notice = `Akcija nije uspela (${result.error}).`;
  render();
}

hostApp.addEventListener('submit', (event) => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement) || form.id !== 'connect-form') return;

  event.preventDefault();
  const keyInput = form.querySelector<HTMLInputElement>('[name="host-key"]');
  const hostKey = keyInput?.value.trim();
  if (hostKey) connectToHost(hostKey);
});

hostApp.addEventListener('click', (event) => {
  if (!(event.target instanceof Element)) return;
  const button = event.target.closest<HTMLButtonElement>('[data-action]');
  if (!button || !socket?.connected) return;

  switch (button.dataset.action) {
    case 'start':
      socket.emit('host:start', showAck);
      break;
    case 'reset':
      if (window.confirm('Pokrenuti novu partiju? Svi igrači biće vraćeni u lobi.')) {
        socket.emit('host:reset', showAck);
      }
      break;
    case 'kick': {
      const playerId = button.dataset.playerId;
      if (playerId) socket.emit('host:kick', { playerId }, showAck);
      break;
    }
  }
});

window.setInterval(() => updateCountdown(state, serverClockOffset), 200);

const query = new URLSearchParams(window.location.search);
const initialHostKey = query.get('key');
if (initialHostKey) {
  window.history.replaceState(null, '', `${window.location.pathname}${window.location.hash}`);
  connectToHost(initialHostKey);
} else {
  render();
}