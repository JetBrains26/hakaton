# client/ — frontend (vlasnik: #2)

Laptop host ekran je Vite + TypeScript, bez frontend frameworka. Trenutni ulaz je `host.html`; ekran telefona (`index.html`) biće dodat zasebno.

## Razvoj

Pokreni server u jednom terminalu, a u drugom:

```bash
npm run dev:client
```

Otvori `http://localhost:5173/host.html`. Vite prosleđuje `/socket.io` na lokalni server na portu 3000.

Za lokalni auth ekran unesi `HOST_KEY` servera ili otvori stranicu sa `?key=...`. Ključ se šalje samo u Socket.IO handshake-u, ne čuva se u localStorage i uklanja se iz URL-a nakon učitavanja.

## Build i tipovi

```bash
npm run typecheck:client
npm run build:client
```

Build izlaz je `client/dist/host.html`, koji postojeći Express server servira na `/host`. Deploy konfiguraciju (`render.yaml`) treba ažurirati zajedno sa backend vlasnikom kada frontend build bude deo deploy-a.

Host koristi tipove iz `shared/events.ts`, prikazuje `game:state` i šalje `host:start`, `host:reset` i `host:kick`. Pravila igre i stanje ostaju na serveru.
