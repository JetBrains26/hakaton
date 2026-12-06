# Vrući krompirić — JetBrains IDE kviz

Vrući krompirić je brza kviz-igra za štandove, događaje i prezentacije JetBrains alata. Povezuje centralni laptop i telefone igrača u jednu zajedničku partiju. Ideja je da posetioci kroz kratka pitanja o JetBrains IDE-ima uče, pokažu svoje znanje i zajedno dožive napetu, zabavnu igru — bez potrebe za instalacijom aplikacije.

## Kako se igra

- Voditelj otvara ekran na laptopu, a igrači se pridružuju telefonom skeniranjem QR koda i unosom nadimka.
- U partiji učestvuje 2–4 igrača.
- Igrač koji drži „vrući krompirić“ odgovara na pitanje sa ponuđenim odgovorima. Kada odgovori tačno, bira kome prosleđuje krompirić.
- Fitilj odbrojava skriveno; igrač koji drži krompirić kada istekne ispada iz igre.
- Igra se nastavlja dok ne ostane jedan igrač. Pobednički kod se prikazuje na telefonu i laptopu kako bi osoblje štanda moglo da ga uporedi.

## Svrha projekta

Igra je osmišljena kao jednostavan, interaktivan način da se posetioci uključe u događaj i upoznaju sa JetBrains IDE-ima. Laptop prikazuje stanje partije i služi voditelju, dok svaki igrač koristi svoj telefon. QR kod olakšava pridruživanje, a pitanja sa više ponuđenih odgovora održavaju tempo i daju svima priliku da učestvuju.

## Pokretanje za razvoj

Potrebni su Node.js 20 ili noviji i npm.

1. Instaliraj zavisnosti:

   ```sh
   npm install
   ```

2. Napravi `.env` kopiranjem `.env.example` i postavi privatnu vrednost za `HOST_KEY`. Nemoj objavljivati ključ niti ga dodavati u Git.

3. Pokreni server i frontend u odvojenim terminalima:

   ```sh
   npm run dev
   ```

   ```sh
   npm run dev:client
   ```

   Frontend je dostupan na `http://localhost:5173/`, a ekran voditelja na `http://localhost:5173/host.html?key=<HOST_KEY>`.

## Provera i build

```sh
npm test
npm run typecheck
npm run build
```

## Produkcija

Projekat je konfigurisan za Render pomoću `render.yaml`. U Render Dashboard-u postavi `HOST_KEY` kao Environment Variable; posle deploy-a `/` prikazuje stranicu za igrače, a `/host?key=<HOST_KEY>` ekran voditelja. Stanje partije čuva se u memoriji servera i ne koristi se baza podataka.