# Vrući krompirić — JetBrains IDE kviz

Igra za štand: igrači se telefonom povezuju na sesiju koja se prikazuje na centralnom laptopu.
Ko drži krompirić mora tačno da odgovori na pitanje o JetBrains IDE-u da bi ga bacio dalje.
Kad istekne runda, ko ga drži — ispada. Poslednji preostali dobija nagradu.

## Pravila (dogovoreno — ne menjati bez dogovora tima)

- **2–4 igrača**, jedna soba, sve u memoriji (nema baze).
- **Runda traje tačno 30 s.** Kad istekne, holder ispada. Runde se ponavljaju dok ne ostane 1 → igra traje najviše 90 s.
- Na početku runde krompirić dobija **nasumičan** živ igrač.
- Pitanje ima **4 ponuđena odgovora**. Pogrešan odgovor → **odmah novo pitanje** (fitilj gori dalje).
- Posle tačnog odgovora holder **bira kome baca — bilo kome živom**, uključujući i onoga od koga je dobio.
- **Ne sme se baciti igraču koji nije povezan.** Holder nikad ne sme ostati bez mete: ako niko drugi nije povezan — sme bilo kome živom.
- Server računa dozvoljene mete i šalje ih u `game:state` kao `validTargets` — frontend ih samo prikazuje, ostale posivi.
- Prekid veze: igrač se vraća preko tokena (localStorage). Fitilj za to vreme gori.
- **Lobi:** igrač koji je bez veze duže od 20 s gubi mesto (dobija `player:removed`). Na startu se izbacuju svi koji nisu povezani.
- Pobednik: kratak `winCode` se prikazuje i na telefonu i na laptopu — osoba na štandu upoređuje.

## Tim i vlasništvo foldera

| Ko | Folder | Šta |
|---|---|---|
| #1 Backend | `server/` | Node + TypeScript + Socket.IO, logika igre (`server/src/game/Game.ts`), testovi |
| #2 Frontend | `client/` | Ekran laptopa (`/host`) i telefona (`/`), animacije, zvuk |
| #3 Sadržaj/QA | `content/` | `questions.json`, provera tačnosti, balans, testiranje na telefonima |
| **Svi zajedno** | `shared/events.ts` | **Ugovor** — menja se samo uz dogovor sva tri |

Ne menjaj tuđe foldere — otvori issue ili javi vlasniku.

## Ugovor (shared/events.ts)

Jedini izvor istine za socket događaje i tipove. Frontend ga importuje direktno.

- Konekcija: `io(url, { auth: { role: 'host', hostKey } })` ili `{ role: 'player', token }`.
- Server **šalje celo stanje** (`game:state`) posle svake promene — klijent samo prikazuje, ne računa logiku.
- Tačan odgovor **nikad** ne ide klijentu (`QuestionDTO` nema `answer`).
- Odbrojavanje: `roundEndsAt` + `serverNow` (korekcija razlike satova telefona i servera).
- Sve akcije klijenta vraćaju `Ack`: `{ ok: true, ... }` ili `{ ok: false, error: ErrorCode }`.

## Format pitanja (content/questions.json)

```json
{ "id": "q001", "ide": "WebStorm", "text": "…?",
  "choices": ["a", "b", "c", "d"], "answer": 0, "difficulty": 1 }
```
- Tačno 4 različita odgovora, `answer` = indeks 0–3, `difficulty` 1–3, jedinstven `id`.
- Tekst kratak — mora da se pročita za ~3 s na telefonu.
- **Svaki odgovor proveriti u zvaničnoj JetBrains dokumentaciji.** Prečice navesti za Windows/Linux keymap (ili napisati u `ide` polju koji keymap).
- `npm test` proverava format — pokreni ga posle svake izmene.

## Komande

```bash
npm install
cp .env.example .env     # postavi HOST_KEY
npm run dev              # server na http://localhost:3000 (auto-restart)
npm test                 # testovi (vitest)
npm run typecheck
npm run build && npm start   # produkcija (Render)
```

## Botovi (samo za testiranje)

`scripts/bots.ts` — lažni telefoni koji se povezuju kao pravi igrači, odgovaraju (ponekad pogrešno) i bacaju krompirić.
Nisu deo servera; na događaju se ne pokreću.

```bash
npm run bots                                    # 3 bota na localhost:3000
npm run bots -- --count 2                       # 2 bota, ti si treći sa telefona
npm run bots -- --url https://vruci-krompiric.onrender.com
npm run bots -- --start --key <HOST_KEY>        # botovi sami pokreću partiju
npm run bots -- --start --loop --key <HOST_KEY> # partija za partijom (za rad na ekranu laptopa)
npm run bots -- --speed 2 --accuracy 0.5        # brži / lošiji botovi
```
Posle `host:reset` botovi se sami vraćaju u lobi.

## Deploy (Render)

`render.yaml` — jedan web servis, region Frankfurt. `HOST_KEY` se unosi u dashboard-u.
Server servira i frontend iz `client/dist` (`/` = telefon, `/host` = laptop → `host.html`).
Kad frontend bude imao build, dodati ga u `buildCommand`.
Besplatan plan se uspava posle ~15 min neaktivnosti — na dan događaja preći na plaćeni.

## Konvencije

- TypeScript strict, ESM (`import ... from './x.js'` — sa `.js` ekstenzijom).
- `Game.ts` je čista logika bez socket.io; vreme (`Clock`) i nasumičnost (`random`) se ubacuju — testovi koriste lažni sat.
- Server se sklapa u `server/src/app.ts` (`createGameServer`), a `index.ts` ga samo pokreće — tako testovi podižu pravi server.
- Socket handleri su u `app.ts`, omotani u `safe()` — greška ne sme da obori server usred partije.
- Testovi: `game.test.ts` (logika, lažni sat) i `socket.test.ts` (pravi server + socket.io klijenti).
- Commit poruke i komentari na srpskom su u redu.
