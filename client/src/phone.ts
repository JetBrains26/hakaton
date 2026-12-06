// Flaming Potato: telefon. Izgled prati Figma ekrane (landscape 844×390, JetBrains tema).
// Sva logika je na serveru: telefon prikazuje game:state i šalje odgovor/bacanje.
import './styles/base.css';
import './styles/phone.css';
import { GAME_RULES, type Ack, type ErrorCode, type PublicGameState, type PublicPlayer, type QuestionDTO } from '../../shared/events';
import { connect, ServerClock, store } from './net';
import { $, avatar, freezeBar, mountOverlays, mountPotatoes, runBar, setHeat, showBoom, toast, vibrate, WRONG_ANSWERS_TEXT, WRONG_ANSWERS_TITLE } from './ui';

const W = 844;
const H = 390;
const K_TOKEN = 'vk.token';
const K_ID = 'vk.playerId';
const K_NAME = 'vk.name';

mountPotatoes();
mountOverlays();

// ───────────────────────── Stanje telefona ─────────────────────────

let S: PublicGameState | null = null;
let myId: string | null = store.get(K_ID);
const clock = new ServerClock();

const WATCH_FACTS = [
  'Kotlin su osmislili u JetBrainsu, a ime je dobio po ostrvu Kotlin kod Sankt Peterburga.',
  'PyCharm je JetBrains IDE napravljen posebno za razvoj u Pythonu.',
  'IntelliJ IDEA može da preimenuje simbol kroz ceo projekat, uz ažuriranje svih referenci.',
  'WebStorm je JetBrains IDE za JavaScript i TypeScript razvoj.',
  'Rider koristi ReSharper tehnologiju za pametnu analizu i refaktorisanje .NET koda.',
  'DataGrip podržava više baza podataka iz jednog IDE-a, uključujući PostgreSQL i MySQL.',
  'PhpStorm je JetBrains IDE posvećen PHP-u i njegovom ekosistemu.',
  'RubyMine je JetBrains IDE za Ruby i Ruby on Rails.',
];

function watchTurnSeed(round: number, holderId: string, previousHolderId: string | null): number {
  const key = `${round}:${holderId}:${previousHolderId ?? ''}`;
  let hash = 0;
  for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  return hash % WATCH_FACTS.length;
}

/** Trenutno pitanje (stiže samo holderu). */
let question: QuestionDTO | null = null;
/** Odgovor je poslat — dugmad su zaključana dok ne stigne rezultat ili novo pitanje. */
let answering = false;
/** Poruka ispod pitanja posle greške ili isteka roka. */
let feedback = '';
let outReason: 'boom' | 'wrong' = 'boom';
/** U ovom koraku bacanja je već bačeno (čeka se server). */
let thrown = false;
/** Ekran ostaje još malo (zelen odgovor, let krompira) pre nego što pređe na sledeći. */
let hold: { screen: string; until: number } | null = null;
/** Ekran pobednika se prikazuje tek kad se eksplozija odigra. */
let overReady = false;
let overTimer: ReturnType<typeof setTimeout> | undefined;
let lastHeat = 0;
/** Ključevi već iscrtanih ekrana, da novo stanje (npr. promena vrućine) ne resetuje pitanje ili bacanje. */
let questionKey = '';
let throwKey = '';

const nameOf = (id: string | null) => S?.players.find((p) => p.id === id)?.name ?? 'someone';
const me = (): PublicPlayer | undefined => S?.players.find((p) => p.id === myId);

// ───────────────────────── Skaliranje: 844×390 stane na bilo koji ekran ─────────────────────────

let scale = 1;
function fit(): void {
  scale = Math.min(innerWidth / W, innerHeight / H);
  const transform = `translate(-50%, -50%) scale(${scale})`;
  $('stage').style.transform = transform;
  $('mascot-overlay').style.transform = transform;
}
addEventListener('resize', fit);
addEventListener('orientationchange', () => setTimeout(fit, 200));
fit();
$('rotate').addEventListener('click', () => $('rotate').classList.add('dismissed'));

function show(name: string): void {
  document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === `screen-${name}`));
  $('stage').dataset.screen = name;
  document.body.dataset.screen = name;
}

// ───────────────────────── Iscrtavanje ─────────────────────────

let holdTimer: ReturnType<typeof setTimeout> | undefined;

function render(): void {
  const p = me();
  const holding = !!S && S.phase === 'playing' && S.holderId === myId;
  document.body.classList.toggle('holding', holding);

  if (!S || !p) return renderJoin();

  // Zadrži trenutni ekran kratko (animacija), pa iscrtaj ponovo.
  if (hold && Date.now() < hold.until) {
    clearTimeout(holdTimer);
    holdTimer = setTimeout(render, hold.until - Date.now() + 10);
    return;
  }
  hold = null;

  if (S.phase === 'lobby') return renderLobby();
  if (S.phase === 'finished') {
    if (!overReady) {
      overTimer ??= setTimeout(() => {
        overReady = true;
        render();
      }, 1600); // pusti da se eksplozija odigra
    } else return renderOver();
  } else {
    overReady = false;
    clearTimeout(overTimer);
    overTimer = undefined;
  }
  if (!p.alive) return renderOut();
  if (holding && S.holderStep === 'answering') return renderQuestion();
  if (holding && S.holderStep === 'throwing') return renderThrow();
  renderWatch();
}

function renderJoin(): void {
  const inProgress = !!S && S.phase !== 'lobby';
  const full = !!S && S.phase === 'lobby' && S.players.length >= GAME_RULES.MAX_PLAYERS;
  $('join-note').textContent = inProgress
    ? 'A game is in progress. You can join the next one!'
    : full
      ? 'The game is full (4 players). Wait for the next one!'
      : '';
  show('join');
}

function renderPlayerList(el: HTMLElement): void {
  el.innerHTML = '';
  for (const p of S?.players ?? []) {
    const li = document.createElement('li');
    const name = Object.assign(document.createElement('span'), { className: 'name', textContent: p.name });
    const tag = Object.assign(document.createElement('span'), { className: 'tag' });
    li.append(avatar(p.name), name, tag);
    if (p.id === myId) {
      li.classList.add('me');
      tag.textContent = 'you';
    }
    if (!p.connected) li.classList.add('away');
    if (!p.alive) {
      li.classList.add('out');
      tag.textContent = 'burned';
    }
    if (p.id === S?.holderId) {
      li.classList.add('holder-row');
      tag.textContent = 'has it';
    }
    el.append(li);
  }
}

function renderLobby(): void {
  $('lobby-count').textContent = `PLAYERS ${S?.players.length ?? 0}/${GAME_RULES.MAX_PLAYERS}`;
  renderPlayerList($('lobby-list'));
  show('lobby');
}

function renderWatch(): void {
  const holder = S?.players.find((p) => p.id === S?.holderId);
  $('holder-name').textContent = holder ? holder.name : S?.phase === 'exploded' ? 'Next round…' : 'Flying…';
  const activeTurn = S?.phase === 'playing' && !!S.holderId && S.holderId !== myId;
  const factBox = $('watch-fact');
  const mascots = $('watch-mascots');
  factBox.hidden = !activeTurn;
  mascots.dataset.character = '';
  if (activeTurn && S) {
    const observers = S.players.filter((player) => player.alive && player.id !== S?.holderId).sort((a, b) => a.id.localeCompare(b.id));
    const observerIndex = observers.findIndex((player) => player.id === myId);
    if (observerIndex >= 0) {
      const factIndex = (watchTurnSeed(S.round, S.holderId ?? '', S.previousHolderId) + observerIndex) % WATCH_FACTS.length;
      const character = factIndex % 2 === 0 ? 'junie' : 'kodee';
      $('watch-fact-name').textContent = character === 'junie' ? 'JUNIE SAYS' : 'KODEE SAYS';
      $('watch-fact-text').textContent = WATCH_FACTS[factIndex]!;
      mascots.dataset.character = character;
    } else {
      factBox.hidden = true;
    }
  }
  renderPlayerList($('alive-list'));
  show('watch');
}

// ───────────────────────── 3. Pitanje ─────────────────────────

function renderStrikes(): void {
  const el = $('strikes');
  el.innerHTML = 'TRIES';
  for (let i = 0; i < GAME_RULES.MAX_WRONG; i++) {
    const b = document.createElement('b');
    if (i < (S?.wrongStreak ?? 0)) b.className = 'used';
    el.append(b);
  }
}

/**
 * Tekst pitanja: delovi između `backtickova` se prikazuju kao kod (monospace).
 * Gradi se preko čvorova (bez innerHTML), a sve je u jednom <span> jer je .question flex kontejner.
 */
function setQuestionText(el: HTMLElement, text: string): void {
  const span = document.createElement('span');
  text.split('`').forEach((part, i) => {
    if (!part) return;
    if (i % 2 === 1) {
      const code = document.createElement('code');
      code.textContent = part;
      span.append(code);
    } else {
      span.append(part);
    }
  });
  el.replaceChildren(span);
}

function setHint(): void {
  const h = $('q-hint');
  h.textContent = feedback || `Answer before the bar runs out  ·  ${GAME_RULES.MAX_WRONG} tries per potato`;
  h.classList.toggle('bad', !!feedback);
}

function renderQuestion(): void {
  const q = question;
  const key = `${q?.id ?? '-'}|${S?.stepEndsAt ?? ''}`;
  renderStrikes();
  setHint();
  show('question');
  if (key === questionKey) return; // isto pitanje: ne diraj dugmad ni traku
  questionKey = key;

  const qt = $('q-text');
  setQuestionText(qt, q ? q.text : 'Loading question…');
  qt.classList.toggle('long', !!q && q.text.length > 60);
  $('q-tab').textContent = q ? `IDE: ${q.ide}` : 'IDE';
  const box = $('q-options');
  box.innerHTML = '';
  (q?.choices ?? []).slice(0, 4).forEach((opt, i) => {
    const b = document.createElement('button');
    b.className = 'opt';
    const k = Object.assign(document.createElement('span'), { className: 'key grad-text', textContent: 'ABCD'[i] ?? '' });
    const txt = Object.assign(document.createElement('span'), { className: 'txt', textContent: opt });
    b.append(k, txt);
    b.disabled = answering;
    b.onclick = () => void answer(i, b);
    box.append(b);
  });
  if (S?.stepEndsAt && S.stepMs) runBar($('q-bar'), S.stepMs, clock.toLocal(S.stepEndsAt));
}

async function answer(choice: number, btn: HTMLButtonElement): Promise<void> {
  const q = question;
  if (answering || !q) return;
  answering = true;
  $('q-options').querySelectorAll('button').forEach((x) => (x.disabled = true));
  btn.dataset.picked = '1';
  freezeBar($('q-bar'));
  const res = await socket.emitWithAck('player:answer', { questionId: q.id, choice });
  if (question?.id !== q.id) return; // već je stiglo novo pitanje (posle greške)
  if (!res.ok) {
    answering = false; // npr. STALE_QUESTION: samo otključaj
    $('q-options').querySelectorAll('button').forEach((x) => (x.disabled = false));
    delete btn.dataset.picked;
    return;
  }
  if (res.correct) {
    btn.classList.add('correct');
    feedback = '';
    vibrate(40);
    hold = { screen: 'question', until: Date.now() + 300 }; // kratko pokaži zeleno
    render();
  }
}

// ───────────────────────── 4. Bacanje: zamah prstom (swipe/fling) ka igraču ─────────────────────────
// Klik na igrača ne radi ništa. Igrač vuče krompir, a kad pusti, krompir leti
// u smeru poslednjeg dela pokreta (zamah) ka igraču čiji je ugao najbliži.

interface Sample {
  x: number;
  y: number;
  t: number;
}
interface Target {
  id: string;
  x: number;
  y: number;
  angle: number;
  el: HTMLElement;
  valid: boolean;
}

const START = { x: 422, y: 253 }; // centar krompira u ruci
const POT = { w: 50, h: 62.5 };
const FLICK_WINDOW_MS = 100; // smer = pokret u poslednjih ~100 ms
const MIN_FLICK = 18; // najmanji zamah (px na ekranu 844×390)
const MIN_DRAG = 40; // najmanje pomeranje od početka
const TRAIL_MS = 320; // koliko dugo trag ostaje iza krompira
let targets: Target[] = [];
let drag: { samples: Sample[] } | null = null;
let trailRaf = 0;
const pot = $('throw-potato');

function placePotato(x: number, y: number): void {
  pot.style.left = `${x - POT.w / 2}px`;
  pot.style.top = `${y - POT.h / 2}px`;
}

function renderThrow(): void {
  const key = `${S?.stepEndsAt ?? ''}|${S?.validTargets.join(',')}`;
  show('throw');
  if (key === throwKey) return;
  const sameStep = throwKey.split('|')[0] === String(S?.stepEndsAt ?? '');
  throwKey = key;

  // Polukrug iznad igrača: od 160° (levo) do 20° (desno); posivljeni = nisu validna meta.
  const box = $('throw-list');
  box.innerHTML = '';
  const valid = new Set(S?.validTargets ?? []);
  const others = (S?.players ?? []).filter((p) => p.id !== myId && p.alive);
  const n = others.length;
  targets = others.map((p, i) => {
    const deg = n === 1 ? 90 : 160 - i * (140 / (n - 1));
    const a = (deg * Math.PI) / 180;
    const x = 422 + 300 * Math.cos(a);
    const y = 340 - 250 * Math.sin(a);
    const el = document.createElement('div'); // nije dugme: klik na igrača ne radi ništa
    el.className = 'target';
    el.classList.toggle('blocked', !valid.has(p.id));
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
    el.append(avatar(p.name), Object.assign(document.createElement('span'), { className: 'tname', textContent: p.name }));
    box.append(el);
    return { id: p.id, x, y, angle: Math.atan2(START.y - y, x - START.x), el, valid: valid.has(p.id) };
  });
  if (sameStep) return; // samo su se mete promenile (neko izgubio vezu) — ne prekidaj zamah

  $('me-avatar').innerHTML = '';
  $('me-avatar').append(avatar(me()?.name ?? 'You', 60));
  pot.className = 'potato';
  pot.style.transform = '';
  placePotato(START.x, START.y);
  clearTrail();
  drag = null;
  thrown = false;
  if (S?.stepEndsAt && S.stepMs) runBar($('t-bar'), S.stepMs, clock.toLocal(S.stepEndsAt));
}

function canThrow(): boolean {
  return !!S && S.phase === 'playing' && S.holderId === myId && S.holderStep === 'throwing' && !thrown;
}

function stagePoint(e: PointerEvent): { x: number; y: number } {
  const r = $('stage').getBoundingClientRect();
  return { x: (e.clientX - r.left) / scale, y: (e.clientY - r.top) / scale };
}

/** Smer zamaha: vektor iz poslednjeg dela pokreta (ne od početne do krajnje tačke). */
function flickVector(samples: Sample[]): { dx: number; dy: number } {
  const last = samples.at(-1);
  let first = samples.at(-2);
  if (!last || !first) return { dx: 0, dy: 0 };
  for (let i = samples.length - 2; i >= 0; i--) {
    const s = samples[i]!;
    if (last.t - s.t > FLICK_WINDOW_MS) break;
    first = s;
  }
  return { dx: last.x - first.x, dy: last.y - first.y };
}

/** Validan igrač čiji je ugao najbliži smeru; null ako smer ide nadole (unazad). */
function targetForDirection(dx: number, dy: number): Target | null {
  const ang = Math.atan2(-dy, dx); // gore = pozitivno
  if (ang < -0.15 || ang > Math.PI + 0.15) return null;
  let best: Target | null = null;
  let bd = Infinity;
  for (const t of targets) {
    if (!t.valid) continue;
    let d = Math.abs(t.angle - ang);
    if (d > Math.PI) d = 2 * Math.PI - d;
    if (d < bd) {
      bd = d;
      best = t;
    }
  }
  return best;
}

/** Na koga se nišani dok se vuče: smer trenutnog pokreta, ili od početka do prsta. */
function aimTarget(samples: Sample[]): Target | null {
  const v = flickVector(samples);
  if (Math.hypot(v.dx, v.dy) >= 6) return targetForDirection(v.dx, v.dy);
  const p = samples.at(-1)!;
  const dx = p.x - START.x;
  const dy = p.y - START.y;
  return Math.hypot(dx, dy) >= 25 ? targetForDirection(dx, dy) : null;
}

function highlight(t: Target | null): void {
  targets.forEach((x) => x.el.classList.toggle('hot', x === t));
}

// Trag iza krompira u JetBrains gradijentu: rep ljubičast, pa roze, glava narandžasta.
const TRAIL_STOPS: [number, number[]][] = [
  [0, [107, 87, 255]],
  [0.5, [255, 49, 140]],
  [1, [252, 128, 29]],
];
function trailColor(f: number): string {
  const i = f < 0.5 ? 0 : 1;
  const [p0, c0] = TRAIL_STOPS[i]!;
  const [p1, c1] = TRAIL_STOPS[i + 1]!;
  const k = (f - p0) / (p1 - p0);
  return `rgb(${c0.map((c, j) => Math.round(c + (c1[j]! - c) * k)).join(',')})`;
}
function drawTrail(): void {
  if (!drag) return;
  const now = performance.now();
  const pts = drag.samples.filter((s) => now - s.t <= TRAIL_MS);
  let html = '';
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const f = i / (pts.length - 1 || 1);
    html += `<line x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}" stroke="${trailColor(f)}" stroke-width="${(2 + f * 8).toFixed(1)}" stroke-opacity="${(0.25 + f * 0.75).toFixed(2)}" stroke-linecap="round"/>`;
  }
  $('trail').innerHTML = html;
  trailRaf = requestAnimationFrame(drawTrail);
}
function clearTrail(): void {
  cancelAnimationFrame(trailRaf);
  const g = $('trail');
  g.classList.remove('fade');
  g.innerHTML = '';
}
function fadeTrail(): void {
  cancelAnimationFrame(trailRaf);
  $('trail').classList.add('fade');
}

pot.addEventListener('pointerdown', (e) => {
  if (!canThrow()) return;
  e.preventDefault();
  try {
    pot.setPointerCapture(e.pointerId);
  } catch {
    /* nije podržano */
  }
  clearTrail();
  const p = stagePoint(e);
  drag = { samples: [{ ...p, t: performance.now() }] };
  pot.classList.remove('snap', 'flying');
  pot.classList.add('dragging');
  placePotato(p.x, p.y);
  trailRaf = requestAnimationFrame(drawTrail);
  vibrate(15);
});
pot.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const p = stagePoint(e);
  drag.samples.push({ ...p, t: performance.now() });
  if (drag.samples.length > 60) drag.samples.shift();
  placePotato(p.x, p.y);
  highlight(aimTarget(drag.samples));
});
function endDrag(e: PointerEvent): void {
  if (!drag) return;
  const samples = drag.samples;
  drag = null;
  fadeTrail();
  pot.classList.remove('dragging');
  if (e.type === 'pointerup' && canThrow()) {
    const p = stagePoint(e);
    samples.push({ ...p, t: performance.now() });
    const v = flickVector(samples);
    const speed = Math.hypot(v.dx, v.dy);
    const moved = Math.hypot(p.x - START.x, p.y - START.y);
    const t = speed >= MIN_FLICK && moved >= MIN_DRAG ? targetForDirection(v.dx, v.dy) : null;
    if (t) return void throwTo(t);
    toast(speed < MIN_FLICK ? 'Too gentle! Swipe faster toward a player' : 'Wrong way! Swipe up toward a player');
  }
  // prekratak pokret ili unazad: krompir se vraća u ruku
  highlight(null);
  pot.classList.add('snap');
  placePotato(START.x, START.y);
}
pot.addEventListener('pointerup', endDrag);
pot.addEventListener('pointercancel', endDrag);

async function throwTo(t: Target): Promise<void> {
  if (!canThrow()) return;
  thrown = true;
  freezeBar($('t-bar'));
  highlight(t);
  pot.classList.remove('snap', 'dragging');
  void pot.offsetWidth;
  pot.classList.add('flying'); // CSS animira let do igrača
  placePotato(t.x, t.y);
  vibrate(40);
  hold = { screen: 'throw', until: Date.now() + 420 };
  const res = await socket.emitWithAck('player:throw', { targetId: t.id });
  if (!res.ok && res.error === 'INVALID_TARGET' && canThrowAfterFail()) {
    toast('That player is not available, throw again!');
    thrown = false;
    hold = null;
    throwKey = '';
    render();
  }
}
/** Posle odbijenog bacanja: da li je i dalje moj korak bacanja (server možda već bacio sam). */
function canThrowAfterFail(): boolean {
  return !!S && S.holderId === myId && S.holderStep === 'throwing';
}

// ───────────────────────── 6. Ispao si ─────────────────────────

function renderOut(): void {
  const wrong = outReason === 'wrong';
  $('out-kicker').textContent = wrong ? 'OUT' : 'BOOM!';
  $('out-title').textContent = wrong ? `${WRONG_ANSWERS_TITLE}!` : 'You got burned!';
  const chips = $('out-chips');
  chips.innerHTML = '';
  (S?.players ?? [])
    .filter((p) => p.alive && p.id !== myId)
    .forEach((p) => {
      const c = document.createElement('span');
      c.className = 'chip';
      c.append(avatar(p.name), document.createTextNode(p.name));
      chips.append(c);
    });
  show('out');
}

// ───────────────────────── 7. Kraj igre ─────────────────────────

function makeConfetti(): void {
  const box = $('confetti');
  if (box.childElementCount) return;
  const cols = ['#fc801d', '#ff318c', '#6b57ff', '#21d789', '#07c3f2'];
  let seed = 7;
  const rnd = () => (seed = (seed * 9301 + 49297) % 233280) / 233280;
  let placed = 0;
  for (let k = 0; k < 400 && placed < 30; k++) {
    const x = rnd() * 830;
    const y = rnd() * 380;
    if ((x > 315 && x < 810 && y > 55 && y < 320) || (x > 50 && x < 270 && y > 50 && y < 270)) continue;
    const i = document.createElement('i');
    i.style.left = `${x}px`;
    i.style.top = `${y}px`;
    i.style.background = cols[placed % cols.length]!;
    i.style.rotate = `${Math.round(rnd() * 180)}deg`;
    i.style.animationDelay = `${-rnd() * 2.6}s`;
    box.append(i);
    placed++;
  }
}

function renderOver(): void {
  const w = S?.winner;
  const iWon = !!w && w.playerId === myId;
  $('over-kicker').textContent = iWon ? 'WINNER' : 'GAME OVER';
  $('over-title').textContent = iWon ? 'You won!' : `Winner: ${w?.name ?? '?'}`;
  $('over-title').classList.toggle('small', !iWon);
  $('over-sub').textContent = iWon ? 'Show this code at the booth to claim your prize' : 'Thanks for playing!';
  $('prize-code').textContent = iWon ? w.winCode : '';
  $('prize-ticket').classList.toggle('hidden', !iWon);
  makeConfetti();
  show('over');
}

// ───────────────────────── Konekcija ─────────────────────────

const socket = connect((cb) => cb({ role: 'player', token: store.get(K_TOKEN) ?? undefined }));

socket.on('connect', () => {
  $('conn').textContent = 'live';
  $('conn').classList.add('on');
});
socket.on('disconnect', () => {
  $('conn').textContent = 'reconnecting…';
  $('conn').classList.remove('on');
});
socket.on('connect_error', () => {
  $('conn').textContent = 'no connection';
  $('conn').classList.remove('on');
});

socket.on('game:state', (state) => {
  const prev = S;
  S = state;
  clock.sync(state.serverNow);
  setHeat(state.heat, state.cracking);

  // Token više ne važi (server restartovan, nova partija): nazad na prijavu.
  if (myId && !state.players.some((p) => p.id === myId)) forgetMe();

  const holding = state.phase === 'playing' && state.holderId === myId;
  if (holding && state.heat > lastHeat && state.heat >= 2) vibrate(state.heat === 3 ? [60, 40, 60] : 40);
  if (holding && state.cracking && !prev?.cracking) vibrate([80, 30, 80, 30, 80, 30, 80]);
  lastHeat = state.heat;

  // Upravo sam dobio krompirić.
  if (holding && prev?.holderId !== myId) {
    feedback = '';
    vibrate([120, 60, 120]);
  }
  if (!holding) {
    question = null;
    questionKey = '';
    throwKey = '';
    feedback = '';
  }
  render();
});

socket.on('player:question', (q) => {
  question = q;
  answering = false;
  render();
});

socket.on('player:missed', ({ reason, wrongStreak }) => {
  const picked = $('q-options').querySelector('[data-picked]');
  picked?.classList.add('wrong');
  vibrate(250);
  const left = GAME_RULES.MAX_WRONG - wrongStreak;
  const what = reason === 'timeout' ? "Time's up!" : 'Wrong!';
  feedback =
    left > 1 ? `${what} ${left} tries left.` : left === 1 ? `${what} Last chance, one more mistake and you're out.` : what;
  $('qbox').animate([{ translate: '-8px 0' }, { translate: '8px 0' }, { translate: '0 0' }], { duration: 300 });
  setHint();
});

socket.on('game:thrown', ({ fromId, toId, auto }) => {
  if (!auto) return;
  if (fromId === myId) toast(`Too slow! The potato flew to ${nameOf(toId)}`);
  else if (toId === myId) toast(`${nameOf(fromId)} was too slow. It's yours!`);
});

socket.on('game:eliminated', ({ playerId, reason }) => {
  const isMe = playerId === myId;
  const name = nameOf(playerId);
  if (isMe) {
    outReason = reason;
    vibrate([500, 100, 500]);
  }
  hold = null;
  if (reason === 'boom') showBoom(isMe ? "BOOM! You're out!" : `BOOM! ${name} is out!`);
  else showBoom(isMe ? `${WRONG_ANSWERS_TITLE}!` : `${name} is out (${WRONG_ANSWERS_TEXT})`, 'wrong');
});

socket.on('player:removed', () => {
  forgetMe();
  $('join-error').textContent = 'The host started a new game. Join again!';
  render();
});

function forgetMe(): void {
  myId = null;
  store.remove(K_ID);
  store.remove(K_TOKEN);
}

// ───────────────────────── Prijava ─────────────────────────

const JOIN_ERRORS: Partial<Record<ErrorCode, string>> = {
  GAME_FULL: 'The game is full (4 players). Wait for the next one!',
  GAME_IN_PROGRESS: 'A game is already running. Wait for the next one!',
  INVALID_NAME: `Pick a name with 1–${GAME_RULES.MAX_NAME_LENGTH} characters.`,
  NAME_TAKEN: 'That name is taken, pick another one.',
};

const nameInput = $<HTMLInputElement>('name');
nameInput.value = store.get(K_NAME) ?? '';
$('join-form').addEventListener('submit', (e) => {
  e.preventDefault();
  void join();
});

async function join(): Promise<void> {
  const name = nameInput.value.trim();
  if (!name) return;
  store.set(K_NAME, name);
  $('join-error').textContent = '';
  if (!socket.connected) {
    $('join-error').textContent = 'No connection to the server yet, try again in a moment.';
    return;
  }
  const btn = $<HTMLButtonElement>('join-btn');
  btn.disabled = true;
  try {
    const res: Ack<{ playerId: string; token: string }> = await socket.timeout(8000).emitWithAck('player:join', { name });
    if (res.ok) {
      myId = res.playerId;
      store.set(K_ID, res.playerId);
      store.set(K_TOKEN, res.token);
      render();
    } else {
      $('join-error').textContent = JOIN_ERRORS[res.error] ?? 'Could not join the game.';
    }
  } catch {
    $('join-error').textContent = 'The server did not answer, try again.';
  } finally {
    btn.disabled = false;
  }
}

render();
