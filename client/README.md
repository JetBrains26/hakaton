# client/ — frontend (vlasnik: #2)

Ovaj folder je tvoj. Alat po izboru (preporuka: Vite, multi-page), uz par dogovora da server može da ga servira:

- Build izlaz ide u **`client/dist/`**:
  - `index.html` → ekran telefona (`/`)
  - `host.html` → ekran laptopa (`/host`)
- Tipovi događaja: `import type { ... } from '../../shared/events'` — vidi `CLAUDE.md` u korenu.
- Socket.IO klijent: `socket.io-client` (v4).
  - laptop: `io({ auth: { role: 'host', hostKey } })` — hostKey npr. iz `?key=` u URL-u
  - telefon: `io({ auth: { role: 'player', token: localStorage.getItem('token') ?? undefined } })`
    posle uspešnog `player:join` sačuvaj `token` u localStorage; na `player:removed` ga obriši.
- U dev modu podesi Vite proxy za `/socket.io` (sa `ws: true`) ka `http://localhost:3000`.
- Kad build proradi, javi backendu da doda `client` build u `render.yaml` buildCommand.
