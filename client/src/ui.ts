/** Zajednički vizuelni delovi telefona i laptopa: krompir, avatari, eksplozija, poruke, trake. */
import { GAME_RULES } from '../../shared/events';

const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];

/** "three wrong answers" — prati GAME_RULES.MAX_WRONG, da tekst ne zastari kad se pravilo promeni. */
export const WRONG_ANSWERS_TEXT = `${NUMBER_WORDS[GAME_RULES.MAX_WRONG] ?? GAME_RULES.MAX_WRONG} wrong answers`;

/** Isto, sa velikim početnim slovom: "Three wrong answers". */
export const WRONG_ANSWERS_TITLE = WRONG_ANSWERS_TEXT[0]!.toUpperCase() + WRONG_ANSWERS_TEXT.slice(1);

export const $ =<T extends HTMLElement = HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} ne postoji`);
  return el as T;
};

/** Deljeni SVG gradijenti — ubacuju se jednom u <body>. g-frame menja boju po fazi vrućine (CSS). */
export const SVG_DEFS = `
<svg class="defs" aria-hidden="true"><defs>
  <linearGradient id="g-frame" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#6b57ff"/><stop offset=".5" stop-color="#9b8cff"/><stop offset="1" stop-color="#4a3bd6"/>
  </linearGradient>
  <linearGradient id="g-static" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#fc801d"/><stop offset=".5" stop-color="#ff318c"/><stop offset="1" stop-color="#6b57ff"/>
  </linearGradient>
  <linearGradient id="g-line" x1="0" y1="0" x2="1" y2="0">
    <stop offset="0" stop-color="#fc801d"/><stop offset=".5" stop-color="#ff318c"/><stop offset="1" stop-color="#6b57ff"/>
  </linearGradient>
  <radialGradient id="g-face" cx="35%" cy="25%" r="90%">
    <stop offset="0" stop-color="#1c1a22"/><stop offset="1" stop-color="#121115"/>
  </radialGradient>
  <linearGradient id="g-flame" x1="0" y1="1" x2="0" y2="0">
    <stop offset="0" stop-color="#ff318c"/><stop offset=".5" stop-color="#fc801d"/><stop offset="1" stop-color="#ffd27a"/>
  </linearGradient>
  <linearGradient id="g-flame-core" x1="0" y1="1" x2="0" y2="0">
    <stop offset="0" stop-color="#fc801d"/><stop offset="1" stop-color="#fff3d6"/>
  </linearGradient>
</defs></svg>`;

/** Živi krompir: faze vrućine se crtaju CSS-om preko body[data-heat] i body.cracking. */
export const POTATO_SVG = `
<svg viewBox="0 0 120 150" aria-hidden="true">
  <ellipse class="p-glow" cx="60" cy="84" rx="50" ry="48"/>
  <g class="p-air" fill="none" stroke-linecap="round">
    <path d="M34 130q7-6 14 0t14 0"/><path d="M58 140q7-6 14 0t14 0"/><path d="M44 148q5-4 10 0"/>
  </g>
  <g class="p-body">
    <g class="p-flame"><path fill="url(#g-flame)" d="M60 4C66 18 80 22 76 38C74 46 68 50 60 50C52 50 45 46 44 38C42 28 52 26 50 14C56 18 58 12 60 4Z"/></g>
    <g class="p-flame-core"><path fill="url(#g-flame-core)" d="M60 22C64 30 70 34 67 42C65 47 62 48 60 48C57 48 54 46 53 42C52 36 58 34 60 22Z"/></g>
    <rect class="p-frame" x="20" y="42" width="80" height="80" rx="22" fill="url(#g-frame)"/>
    <rect class="p-skin" x="26" y="48" width="68" height="68" rx="17" fill="url(#g-face)"/>
    <rect x="33" y="54" width="34" height="7" rx="3.5" fill="#fff" opacity=".08"/>
    <ellipse cx="38" cy="96" rx="6" ry="3.5" fill="#ff318c" opacity=".55"/>
    <ellipse cx="82" cy="96" rx="6" ry="3.5" fill="#ff318c" opacity=".55"/>
    <g class="p-eyes" fill="#fff">
      <rect x="41" y="70" width="10" height="15" rx="5"/><rect x="69" y="70" width="10" height="15" rx="5"/>
    </g>
    <rect class="p-mouth" x="52" y="98" width="16" height="5" rx="1.5" fill="#fff"/>
    <ellipse class="p-mouth-o" cx="60" cy="101" rx="5" ry="6" fill="#fff"/>
    <path class="p-sweat" d="M96 60C99 66 101 69 98 72C95 74 92 71 94 67Z" fill="#7fd3ff"/>
    <g class="p-cracks" stroke="#fff3b0" stroke-width="2.5" fill="none" stroke-linecap="round" stroke-dasharray="80" stroke-dashoffset="80">
      <path d="M30 52L40 62L34 70L44 78"/><path d="M98 88L86 92L90 102L80 110"/><path d="M28 108L38 110L34 118"/>
    </g>
  </g>
  <g class="p-smoke" fill="#8a8494">
    <circle cx="44" cy="30" r="7"/><circle cx="74" cy="26" r="8"/><circle cx="58" cy="18" r="6"/>
  </g>
  <g class="p-sparks" stroke="#ffd27a" stroke-width="3" stroke-linecap="round">
    <path d="M18 46l-8-6"/><path d="M102 46l8-6"/><path d="M12 84h-9"/><path d="M108 84h9"/><path d="M24 20l-5-8"/><path d="M96 20l5-8"/>
  </g>
</svg>`;

/** Statični krompiri za kraj: izgoreo (X oči, pukotine, dim) i srećan (pobednik). */
export function staticPotato(mode: 'burned' | 'happy'): string {
  const burned = mode === 'burned';
  const flame = burned
    ? '<path d="M52 40c-6-6 2-10-2-18M66 38c4-6-3-9 1-16" stroke="#5e5e68" stroke-width="3" stroke-linecap="round" fill="none"/>'
    : '<path fill="url(#g-flame)" d="M60 4C66 18 80 22 76 38C74 46 68 50 60 50C52 50 45 46 44 38C42 28 52 26 50 14C56 18 58 12 60 4Z"/><path fill="url(#g-flame-core)" d="M60 22C64 30 70 34 67 42C65 47 62 48 60 48C57 48 54 46 53 42C52 36 58 34 60 22Z"/>';
  const face = burned
    ? '<path d="M41 71L51 83M51 71L41 83M69 71L79 83M79 71L69 83" stroke="#fff" stroke-width="3.5" stroke-linecap="round"/><ellipse cx="60" cy="101" rx="5" ry="6" fill="#fff"/><path d="M30 52L40 62L34 70L44 78M98 88L86 92L90 102L80 110M28 108L38 110L34 118" stroke="#ffd27a" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" fill="none"/>'
    : '<path d="M41 80Q46 70 51 80M69 80Q74 70 79 80" stroke="#fff" stroke-width="3.5" stroke-linecap="round" fill="none"/><path d="M51 97Q60 106 69 97" stroke="#fff" stroke-width="3.5" stroke-linecap="round" fill="none"/>';
  return `<svg viewBox="0 0 120 126" aria-hidden="true">${flame}
    <rect x="20" y="42" width="80" height="80" rx="22" fill="url(#g-static)"/>
    <rect x="26" y="48" width="68" height="68" rx="17" fill="#141317"/>
    <rect x="33" y="54" width="34" height="7" rx="3.5" fill="#fff" opacity=".08"/>
    <ellipse cx="38" cy="96" rx="6" ry="3.5" fill="#ff318c" opacity=".55"/>
    <ellipse cx="82" cy="96" rx="6" ry="3.5" fill="#ff318c" opacity=".55"/>
    <g fill="none">${face}</g></svg>`;
}

/** Ubacuje SVG defs i crta sve krompire (.potato = živi, .potato[data-static] = statični). */
export function mountPotatoes(): void {
  document.body.insertAdjacentHTML('afterbegin', SVG_DEFS);
  document.querySelectorAll<HTMLElement>('.potato').forEach((el) => {
    const mode = el.dataset.static as 'burned' | 'happy' | undefined;
    el.innerHTML = mode ? staticPotato(mode) : POTATO_SVG;
  });
}

/** Faze vrućine iz stanja servera → CSS. */
export function setHeat(heat: number, cracking: boolean): void {
  document.body.dataset.heat = String(heat);
  document.body.classList.toggle('cracking', cracking);
}

const AVATAR_COLORS = ['#fc801d', '#ff318c', '#6b57ff', '#21d789', '#07c3f2', '#fdb60d', '#e8590c', '#9b8cff'];
export function avatar(name: string, size?: number): HTMLSpanElement {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const el = document.createElement('span');
  el.className = 'avatar';
  el.style.background = AVATAR_COLORS[h % AVATAR_COLORS.length]!;
  if (size) {
    el.style.width = el.style.height = `${size}px`;
    el.style.fontSize = `${Math.round(size * 0.42)}px`;
  }
  el.textContent = (name.trim()[0] ?? '?').toUpperCase();
  return el;
}

// ───────────────────────── Tanka traka za rok ─────────────────────────

/** Traka se crta prema roku (lokalno vreme), pa ponovno iscrtavanje ne resetuje vreme. */
export function runBar(el: HTMLElement, total: number, deadlineLocal: number): void {
  const fill = el.firstElementChild as HTMLElement | null;
  if (!fill) return;
  const elapsed = Math.min(total, Math.max(0, total - (deadlineLocal - Date.now())));
  fill.style.animation = 'none';
  void fill.offsetWidth;
  fill.style.animation = `drain ${total}ms linear -${elapsed}ms forwards`;
}
export function freezeBar(el: HTMLElement): void {
  const fill = el.firstElementChild as HTMLElement | null;
  if (fill) fill.style.animationPlayState = 'paused';
}

// ───────────────────────── Poruka ─────────────────────────

let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function toast(msg: string): void {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('on'), 2400);
}

export function vibrate(pattern: number | number[]): void {
  if (navigator.vibrate) navigator.vibrate(pattern);
}

// ───────────────────────── Eksplozija ─────────────────────────

const BURST_SVG = (() => {
  const pts: string[] = [];
  for (let i = 0; i < 28; i++) {
    const a = (i / 28) * Math.PI * 2;
    const r = i % 2 ? 40 : 92 - (i % 4) * 9;
    pts.push(`${(100 + Math.cos(a) * r).toFixed(1)},${(100 + Math.sin(a) * r).toFixed(1)}`);
  }
  return `<svg viewBox="0 0 200 200" aria-hidden="true">
    <defs><linearGradient id="g-burst" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#fc801d"/><stop offset=".5" stop-color="#ff318c"/><stop offset="1" stop-color="#6b57ff"/>
    </linearGradient></defs>
    <polygon points="${pts.join(' ')}" fill="url(#g-burst)"/>
    <circle cx="100" cy="100" r="34" fill="#fff3d6"/>
  </svg>`;
})();

/** Ubacuje elemente za eksploziju i poruke (jednom po stranici). */
export function mountOverlays(): void {
  document.body.insertAdjacentHTML(
    'beforeend',
    `<div id="boom"><div class="flash"></div><div class="ring"></div><div class="ring r2"></div>
      <div id="boom-bits"></div><div id="boom-icon"></div><p id="boom-text"></p></div>
     <div id="toast" role="status"></div>`,
  );
}

/** Eksplozija preko celog ekrana: blesak, talasi, krhotine, varnice, dim. kind 'wrong' = ispadanje zbog grešaka. */
export function showBoom(text: string, kind: 'boom' | 'wrong' = 'boom'): void {
  const boom = $('boom');
  boom.dataset.kind = kind;
  $('boom-icon').innerHTML = kind === 'boom' ? BURST_SVG : '<span class="x">✕</span>';
  const bits = $('boom-bits');
  bits.innerHTML = '';
  if (kind === 'boom') {
    for (let i = 0; i < 24; i++) {
      const b = document.createElement('i');
      const a = (i / 24) * Math.PI * 2 + Math.random() * 0.4;
      const d = 120 + Math.random() * 200;
      b.className = ['shard', 'spark', 'smoke'][i % 3]!;
      b.style.setProperty('--dx', `${Math.cos(a) * d}px`);
      b.style.setProperty('--dy', `${Math.sin(a) * d}px`);
      b.style.setProperty('--rot', `${Math.random() * 720 - 360}deg`);
      bits.append(b);
    }
  }
  $('boom-text').textContent = text;
  boom.classList.remove('on');
  document.body.classList.remove('shaking');
  void boom.offsetWidth; // restart CSS animacija
  boom.classList.add('on');
  document.body.classList.add('shaking');
  setTimeout(() => {
    boom.classList.remove('on');
    document.body.classList.remove('shaking');
  }, 1800);
}
