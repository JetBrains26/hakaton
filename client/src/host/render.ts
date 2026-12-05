import { GAME_RULES, type PublicGameState } from '../../../shared/events.js';

type ConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, (character) => {
  const entities: Record<string, string> = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  };
  return entities[character] ?? character;
});

function connectionLabel(status: ConnectionStatus): string {
  switch (status) {
    case 'connected': return 'Povezan';
    case 'connecting': return 'Povezivanje…';
    case 'error': return 'Greška veze';
    default: return 'Nije povezano';
  }
}

function phaseLabel(state: PublicGameState): string {
  switch (state.phase) {
    case 'lobby': return 'Čeka igrače';
    case 'playing': return `Runda ${state.round}`;
    case 'exploded': return 'Kraj runde';
    case 'finished': return 'Partija završena';
  }
}

function renderPlayerList(state: PublicGameState): string {
  if (!state.players.length) {
    return '<li class="empty-list">Još nema igrača. Povežite telefone na ovu sesiju.</li>';
  }

  return state.players.map((player, index) => {
    const isHolder = player.id === state.holderId;
    const isWinner = player.id === state.winner?.playerId;
    const status = !player.alive ? 'Ispao' : player.connected ? 'Povezan' : 'Van mreže';
    const statusClass = !player.alive ? 'eliminated' : player.connected ? 'online' : 'offline';
    const action = state.phase === 'lobby'
      ? `<button class="kick-button" data-action="kick" data-player-id="${escapeHtml(player.id)}" aria-label="Ukloni igrača ${escapeHtml(player.name)}">Ukloni</button>`
      : '';

    return `<li class="player-row${isHolder ? ' is-holder' : ''}${!player.alive ? ' is-eliminated' : ''}">
      <span class="player-number">${String(index + 1).padStart(2, '0')}</span>
      <span class="player-avatar" aria-hidden="true">${isWinner ? 'W' : isHolder ? 'K' : String(index + 1)}</span>
      <span class="player-details"><span class="player-name">${escapeHtml(player.name)}${isHolder ? '<span class="holder-tag">KROMPIR</span>' : ''}</span><span class="player-status ${statusClass}">${status}</span></span>
      ${action}
    </li>`;
  }).join('');
}

function renderGamePanel(state: PublicGameState): string {
  if (state.phase === 'finished' && state.winner) {
    return `<section class="game-panel finished-panel">
      <span class="eyebrow">POBEDNIK</span>
      <div class="winner-icon" aria-hidden="true">WIN</div>
      <h2>${escapeHtml(state.winner.name)}</h2>
      <p>Čestitamo — ostao si poslednji u igri.</p>
      <div class="win-code"><span>KOD ZA PROVERU</span><strong>${escapeHtml(state.winner.winCode)}</strong></div>
      <button class="button button-secondary" data-action="reset">Nova partija</button>
    </section>`;
  }

  if (state.phase === 'playing') {
    const holder = state.players.find(({ id }) => id === state.holderId);
    const holderAction = state.holderStep === 'throwing' ? 'Bira kome baca krompirić' : 'Odgovara na pitanje';
    return `<section class="game-panel playing-panel">
      <div class="round-heading"><span class="eyebrow">RUNDA ${state.round}</span><span class="live-tag"><span></span> UŽIVO</span></div>
      <div class="countdown-ring"><span id="round-countdown">00:30</span><small>PREOSTALO</small></div>
      <p class="holder-label">KROMPIRIĆ JE KOD</p>
      <h2 class="holder-name">${escapeHtml(holder?.name ?? '—')}</h2>
      <p class="holder-action">${holderAction}</p>
      <button class="button button-secondary" data-action="reset">Prekini i resetuj</button>
    </section>`;
  }

  if (state.phase === 'exploded') {
    const eliminated = state.players.find(({ id }) => id === state.holderId);
    return `<section class="game-panel exploded-panel">
      <span class="eyebrow">KRAJ RUNDE ${state.round}</span>
      <div class="winner-icon" aria-hidden="true">OUT</div>
      <h2>${eliminated ? `${escapeHtml(eliminated.name)} je ispao` : 'Runda je završena'}</h2>
      <p>Sledeća runda počinje uskoro.</p>
      <button class="button button-secondary" data-action="reset">Resetuj partiju</button>
    </section>`;
  }

  const readyPlayers = state.players.filter((player) => player.alive && player.connected).length;
  const canStart = readyPlayers >= GAME_RULES.MIN_PLAYERS;
  return `<section class="game-panel lobby-panel">
    <span class="eyebrow">SESIJA JE SPREMNA</span>
    <div class="potato-icon" aria-hidden="true">POTATO</div>
    <h2>Ko će zadržati krompir?</h2>
    <p>Potrebna su najmanje ${GAME_RULES.MIN_PLAYERS} povezana igrača. Pokreni partiju kada su svi spremni.</p>
    <div class="lobby-facts"><span>Trajanje runde</span><strong>30 sekundi</strong></div>
    <button class="button button-primary" data-action="start" ${canStart ? '' : 'disabled'}>Pokreni partiju <span aria-hidden="true">→</span></button>
    ${!canStart ? '<small class="button-hint">Čeka se još igrača</small>' : ''}
  </section>`;
}

export function renderHost(
  state: PublicGameState | null,
  connection: ConnectionStatus,
  notice: string,
): string {
  const header = `<header class="topbar">
    <a class="brand" href="/host" aria-label="Vrući krompir — početak"><span class="brand-mark">K</span><span>VRUĆI <strong>KROMPIR</strong></span></a>
    <div class="connection-pill ${connection}"><span class="connection-dot"></span>${connectionLabel(connection)}</div>
  </header>`;

  if (!state) {
    return `<div class="app-shell">${header}
      <main class="connect-layout">
        <section class="connect-card">
          <span class="eyebrow">EKRAN VODITELJA</span>
          <h1>${connection === 'connecting' ? 'Povezivanje sa serverom…' : 'Poveži ekran sa serverom'}</h1>
          <p>Unesi host ključ sa laptopa na kome je pokrenut server. Ključ se koristi samo za ovu vezu.</p>
          <form id="connect-form" class="connect-form">
            <label for="host-key">Host ključ</label>
            <input id="host-key" name="host-key" type="password" autocomplete="current-password" required placeholder="Unesi HOST_KEY" />
            <button class="button button-primary" type="submit" ${connection === 'connecting' ? 'disabled' : ''}>Poveži se</button>
          </form>
          ${notice ? `<p class="notice error-notice" role="alert">${escapeHtml(notice)}</p>` : ''}
          <p class="connect-help">Za lokalni demo prvo pokreni server, pa otvori ovu stranicu u pregledaču laptopa.</p>
        </section>
      </main>
    </div>`;
  }

  const noticeMarkup = notice
    ? `<div class="notice" role="status">${escapeHtml(notice)}</div>`
    : '';
  const aliveCount = state.players.filter(({ alive }) => alive).length;

  return `<div class="app-shell">
    ${header}
    <main class="dashboard">
      <div class="page-heading">
        <div><span class="eyebrow">KONTROLNA TABLA</span><h1>${phaseLabel(state)}</h1></div>
        <div class="player-count"><strong>${aliveCount}<span>/${GAME_RULES.MAX_PLAYERS}</span></strong><small>IGRAČA U IGRI</small></div>
      </div>
      ${noticeMarkup}
      <div class="dashboard-grid">
        ${renderGamePanel(state)}
        <section class="players-panel">
          <div class="panel-heading"><div><span class="eyebrow">SESIJA</span><h2>Igrači</h2></div><span class="player-total">${state.players.length} prijavljenih</span></div>
          <ul class="player-list">${renderPlayerList(state)}</ul>
          <p class="players-footnote">Ugašen telefon se može vratiti u igru ponovnim povezivanjem.</p>
        </section>
      </div>
      <footer class="page-footer"><span>JetBrains IDE kviz</span><span>${phaseLabel(state)}</span></footer>
    </main>
  </div>`;
}

export function updateCountdown(state: PublicGameState | null, serverClockOffset: number): void {
  const countdown = document.querySelector<HTMLElement>('#round-countdown');
  if (!countdown || !state || state.phase !== 'playing' || state.roundEndsAt === null) return;

  const remainingMs = Math.max(0, state.roundEndsAt - (Date.now() - serverClockOffset));
  const remainingSeconds = Math.ceil(remainingMs / 1000);
  const minutes = Math.floor(remainingSeconds / 60).toString().padStart(2, '0');
  const seconds = (remainingSeconds % 60).toString().padStart(2, '0');

  countdown.textContent = `${minutes}:${seconds}`;
  countdown.parentElement?.classList.toggle('urgent', remainingMs <= 10_000);
  const progress = Math.min(1, remainingMs / GAME_RULES.ROUND_MS);
  countdown.parentElement?.style.setProperty('--round-progress', `${progress * 360}deg`);
}