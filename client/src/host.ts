// Flaming Potato: ekran laptopa na štandu (/host?key=...). Pokreće i resetuje partiju i prikazuje tok igre.
import './styles/base.css';
import './styles/host.css';
import QRCode from 'qrcode';
import { GAME_RULES, type PublicGameState } from '../../shared/events';
import { connect, ServerClock } from './net';
import { $, avatar, mountOverlays, mountPotatoes, runBar, setHeat, showBoom, toast, WRONG_ANSWERS_TEXT } from './ui';

mountPotatoes();
mountOverlays();

const hostKey = new URLSearchParams(location.search).get('key') ?? '';
const clock = new ServerClock();
let S: PublicGameState | null = null;
let stepKey = '';
let qrUrl = '';

function renderJoinQr(): void {
  const joinUrl = new URL('/', location.origin).href;
  if (joinUrl === qrUrl) return;
  qrUrl = joinUrl;

  void QRCode.toCanvas($<HTMLCanvasElement>('join-qr'), joinUrl, {
    width: 184,
    margin: 1,
    color: { dark: '#19191C', light: '#FFFFFF' },
  }).catch(() => {
    $('qr-error').textContent = 'Could not create the QR code. Open the address above on your phone.';
  });
}

function show(view: 'key' | 'lobby' | 'game' | 'over'): void {
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${view}`));
}

const nameOf = (id: string | null) => S?.players.find((p) => p.id === id)?.name ?? '?';

function playerRow(p: PublicGameState['players'][number], withKick: boolean): HTMLLIElement {
  const li = document.createElement('li');
  li.append(avatar(p.name), Object.assign(document.createElement('span'), { className: 'name', textContent: p.name }));
  if (!p.connected) li.classList.add('away');
  if (!p.alive) li.classList.add('out');
  if (p.id === S?.holderId) {
    li.classList.add('holder-row');
    li.append(Object.assign(document.createElement('span'), { className: 'tag', textContent: '🔥 has it' }));
  } else if (!p.alive) {
    li.append(Object.assign(document.createElement('span'), { className: 'tag', textContent: 'burned' }));
  }
  if (withKick) {
    const b = Object.assign(document.createElement('button'), { className: 'kick', type: 'button', textContent: 'Remove' });
    b.onclick = async () => {
      const res = await socket.emitWithAck('host:kick', { playerId: p.id });
      if (!res.ok) toast(`Could not remove: ${res.error}`);
    };
    li.append(b);
  }
  return li;
}

function render(): void {
  if (!S) return;
  setHeat(S.heat, S.cracking);
  $('round').textContent = S.round > 0 ? `ROUND ${S.round}` : '';

  if (S.phase === 'lobby') {
    $('join-url').textContent = location.host;
    renderJoinQr();
    $('lobby-count').textContent = `${S.players.length}/${GAME_RULES.MAX_PLAYERS}`;
    const list = $('lobby-list');
    list.innerHTML = '';
    S.players.forEach((p) => list.append(playerRow(p, true)));
    if (S.players.length === 0) {
      list.innerHTML = '<li class="away"><span class="name" style="color:var(--dim)">Waiting for players…</span></li>';
    }
    $<HTMLButtonElement>('btn-start').disabled = S.players.length < GAME_RULES.MIN_PLAYERS;
    return show('lobby');
  }

  if (S.phase === 'finished' && S.winner) {
    $('winner-name').textContent = S.winner.name;
    $('winner-code').textContent = S.winner.winCode;
    // pusti da se eksplozija odigra
    setTimeout(() => S?.phase === 'finished' && show('over'), 1600);
    return;
  }

  // Igra u toku (playing / exploded)
  const holder = S.players.find((p) => p.id === S?.holderId);
  $('holder-label').textContent = holder ? 'The flame is with' : S.phase === 'exploded' ? 'Next round in a moment' : 'The potato is flying…';
  $('holder-name').textContent = holder?.name ?? '';
  $('holder-step').textContent = !holder
    ? ''
    : S.holderStep === 'answering'
      ? S.wrongStreak >= GAME_RULES.MAX_WRONG - 1
        ? 'answering… last chance!'
        : S.wrongStreak > 0
          ? `answering… ${GAME_RULES.MAX_WRONG - S.wrongStreak} tries left`
          : 'answering…'
      : 'aiming a throw…';
  const key = `${S.stepEndsAt ?? ''}`;
  if (key !== stepKey) {
    stepKey = key;
    const bar = $('step-bar');
    bar.style.visibility = S.stepEndsAt ? 'visible' : 'hidden';
    if (S.stepEndsAt && S.stepMs) runBar(bar, S.stepMs, clock.toLocal(S.stepEndsAt));
  }
  const list = $('game-list');
  list.innerHTML = '';
  S.players.forEach((p) => list.append(playerRow(p, false)));
  show('game');
}

// ───────────────────────── Konekcija ─────────────────────────

if (!hostKey) show('key');
const socket = connect({ role: 'host', hostKey });

socket.on('connect', () => {
  $('conn').textContent = 'live';
  $('conn').classList.add('on');
});
socket.on('disconnect', () => {
  $('conn').textContent = 'reconnecting…';
  $('conn').classList.remove('on');
});
socket.on('connect_error', (e) => {
  $('conn').classList.remove('on');
  if (e.message === 'UNAUTHORIZED') {
    $('key-msg').textContent = hostKey ? 'Wrong host key.' : 'The host key is missing.';
    socket.disconnect();
    show('key');
  } else {
    $('conn').textContent = 'no connection';
  }
});

socket.on('game:state', (state) => {
  S = state;
  clock.sync(state.serverNow);
  render();
});

socket.on('game:eliminated', ({ playerId, reason }) => {
  showBoom(reason === 'boom' ? `BOOM! ${nameOf(playerId)} is out!` : `${nameOf(playerId)} is out (${WRONG_ANSWERS_TEXT})`, reason);
});

socket.on('game:thrown', ({ fromId, toId, auto }) => {
  if (auto) toast(`${nameOf(fromId)} was too slow → ${nameOf(toId)}`);
});

$('btn-start').addEventListener('click', async () => {
  $('start-error').textContent = '';
  const res = await socket.emitWithAck('host:start');
  if (!res.ok) {
    $('start-error').textContent =
      res.error === 'NOT_ENOUGH_PLAYERS' ? `Need at least ${GAME_RULES.MIN_PLAYERS} connected players.` : `Could not start: ${res.error}`;
  }
});

$('btn-reset').addEventListener('click', async () => {
  if (S && S.phase !== 'lobby' && S.phase !== 'finished' && !confirm('Stop this game and start a new one?')) return;
  if (S?.phase === 'lobby' && S.players.length > 0 && !confirm('Remove all players from the lobby?')) return;
  const res = await socket.emitWithAck('host:reset');
  if (!res.ok) toast(`Could not reset: ${res.error}`);
});
