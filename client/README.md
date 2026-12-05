# client/ — frontend (vlasnik: #2)

**Vite + TypeScript, multi-page.** Pravila igre su u `CLAUDE.md` u korenu.

| Fajl | Šta |
|---|---|
| `index.html` + `src/phone.ts` + `src/styles/phone.css` | telefon (landscape 844×390, prati Figma ekrane) |
| `host.html` + `src/host.ts` + `src/styles/host.css` | laptop: lobi, Start / New game, tok igre, pobednik |
| `src/ui.ts` + `src/styles/base.css` | zajedničko: krompir i faze vrućine, eksplozija, trake za rok, poruke |
| `src/net.ts` | socket.io konekcija, korekcija sata, bezbedan localStorage |

```bash
npm run dev           # server na :3000
npm run dev:client    # Vite na :5173 → telefon http://<ip>:5173/   laptop http://localhost:5173/host.html?key=<HOST_KEY>
npm run build         # server + client/dist
```

## 1. Gde je server

| | Adresa |
|---|---|
| Produkcija (Render) | `https://vruci-krompiric.onrender.com` |
| Lokalno | `npm run dev` u korenu repoa → `http://localhost:3000` |

Možeš da razvijaš direktno protiv Render servera — ne moraš da pokrećeš backend kod sebe.
Server dozvoljava povezivanje sa `localhost` i lokalne mreže (`192.168.x.x`, `10.x.x.x`) na bilo kom portu,
pa i telefon na istoj Wi-Fi mreži može da otvori tvoj Vite dev server.

> Besplatni Render server zaspi posle ~15 min bez posetilaca — prvo povezivanje tada traje 30–60 s. To je normalno.

## 2. Build — šta server očekuje

- Build izlaz ide u **`client/dist/`**:
  - `index.html` → ekran **telefona** (`/`)
  - `host.html` → ekran **laptopa** (`/host`)
- U produkciji server servira tvoj build sa iste adrese, pa se povezuješ bez URL-a: `io()`.
- Build servera i klijenta je uključen u `npm run build` i Render deploy.

```ts
// adresa servera: u produkciji ista adresa (undefined), u razvoju iz .env (VITE_SERVER_URL)
const SERVER_URL = import.meta.env.VITE_SERVER_URL as string | undefined;
// client/.env.local:  VITE_SERVER_URL=https://vruci-krompiric.onrender.com
```

## 3. Povezivanje (socket.io-client v4)

```ts
import { io, type Socket } from 'socket.io-client';
import type { ClientToServerEvents, ServerToClientEvents } from '../../shared/events';

type GameSocket = Socket<ServerToClientEvents, ClientToServerEvents>;
```
Tipove **importuj iz `shared/events.ts`**, ne prepisuj ih — to je ugovor sa serverom (TypeScript javlja grešku ako se ne poklapa).
`import type` se briše pri buildu, pa nema problema što je fajl van `client/`.

### Laptop (`host.html`)
```ts
const hostKey = new URLSearchParams(location.search).get('key') ?? '';   // otvara se kao /host?key=...
const socket: GameSocket = io(SERVER_URL, { auth: { role: 'host', hostKey } });
socket.on('connect_error', (e) => { if (e.message === 'UNAUTHORIZED') /* prikaži "pogrešan ključ" */; });
```
`HOST_KEY` ne ide u repo — dobićeš ga u privatnoj poruci.

### Telefon (`index.html`)
```ts
// auth kao funkcija → token se čita pri SVAKOM (ponovnom) povezivanju
const socket: GameSocket = io(SERVER_URL, {
  auth: (cb) => cb({ role: 'player', token: localStorage.getItem('token') ?? undefined }),
});

const res = await socket.emitWithAck('player:join', { name });
if (res.ok) { localStorage.setItem('token', res.token); localStorage.setItem('playerId', res.playerId); }
else { /* res.error: 'GAME_FULL' | 'GAME_IN_PROGRESS' | 'INVALID_NAME' | 'NAME_TAKEN' */ }

socket.on('player:removed', () => { localStorage.removeItem('token'); /* nazad na prijavu */ });
```
Ako telefon pri učitavanju ima važeći token, server ga sam vraća u igru — **ne zovi `player:join` ponovo**;
proveri da li je tvoj `playerId` u `state.players`.

## 4. Događaji — šta koji ekran radi

Server šalje **celo stanje** (`game:state`) posle svake promene. Ti samo prikazuješ — logika je na serveru.

| Događaj | Ko dobija | Šta prikazati |
|---|---|---|
| `game:state` | svi | sve: lobi, ko drži krompirić, vrućina (`heat`, `cracking`), rok koraka, ko je ispao, pobednik |
| `player:question` | samo telefon koji drži krompirić | pitanje + 4 dugmeta (i posle greške — uvek drugo pitanje) |
| `player:missed` | samo holder | „Wrong!” / „Time's up!” (`reason`), `wrongStreak` |
| `game:thrown` | svi | animacija leta (`fromId` → `toId`); `auto: true` = server bacio jer holder nije stigao |
| `game:eliminated` | svi | eksplozija (`reason: 'boom'`) ili ispadanje zbog 3 greške zaredom (`reason: 'wrong'`) |
| `player:removed` | izbačen telefon | obriši token, nazad na prijavu |

Akcije (sve vraćaju `{ ok: true, ... }` ili `{ ok: false, error }`):

| Ko | Akcija | Kada |
|---|---|---|
| telefon | `player:join { name }` | prijava u lobi |
| telefon | `player:answer { questionId, choice }` → `{ correct }` | `holderStep === 'answering'` i ti si holder |
| telefon | `player:throw { targetId }` | `holderStep === 'throwing'` i ti si holder |
| laptop | `host:start` | lobi, 2–4 igrača |
| laptop | `host:reset` | nova partija (svi telefoni dobijaju `player:removed`) |
| laptop | `host:kick { playerId }` | samo u lobiju (npr. neprimereno ime) |

### Važne stvari
- **Kome se baca:** koristi `state.validTargets` — server je već izračunao (živi, povezani). Ostale posivi. Ne računaj sam.
- **Nema tajmera za eksploziju** — fitilj je skriven. Prikazuj `heat` (0 miran … 3 kritičan) i `cracking` (poslednja sekunda).
- **Rok za korak** (9 s odgovor / 3 s bacanje) je tanka traka. Server i telefon nemaju isti sat:
  ```ts
  const offset = state.serverNow - Date.now();                    // pri svakom game:state
  const msLeft = state.stepEndsAt! - (Date.now() + offset);       // ukupno: state.stepMs
  ```
- **Faze:** `lobby` → `playing` → `exploded` (pauza 3 s) → `playing` … → `finished`.
- **Pobednik:** `state.winner = { playerId, name, winCode }` — `winCode` prikaži VELIKO i na telefonu i na laptopu (poredi se na štandu).
- **Igrač bez veze:** `player.connected === false` — prikaži ga posivljenog. U lobiju posle 20 s nestaje sam.
- **Odgovor na staro pitanje** (dupli klik) vraća `STALE_QUESTION` — samo ignoriši.

## 5. Testiranje bez 4 telefona — botovi

Botovi su lažni igrači (samo za testiranje). Iz korena repoa:
```bash
npm run bots -- --url https://vruci-krompiric.onrender.com --count 2       # 2 bota, ti si treći sa telefona
npm run bots -- --url https://vruci-krompiric.onrender.com --start --loop --key <HOST_KEY>
#   ↑ partija za partijom — otvori /host?key=... i gledaj ceo tok: lobi, bacanja, eksplozije, pobednik
```

## 6. Dev proxy

`vite.config.ts` već proksira `/socket.io` na `localhost:3000`, pa u razvoju ne treba `VITE_SERVER_URL`.
Za rad protiv Render servera: `client/.env.local` → `VITE_SERVER_URL=https://vruci-krompiric.onrender.com`.
