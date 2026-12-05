import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createGameServer } from './app.js';
import { loadQuestions } from './questions.js';

// Lokalno čita .env (na Render-u se promenljive postavljaju u dashboard-u).
if (existsSync('.env')) process.loadEnvFile('.env');

const PORT = Number(process.env.PORT ?? 3000);
const HOST_KEY = process.env.HOST_KEY ?? '';
const ROOT = process.cwd();

if (!HOST_KEY) console.warn('Upozorenje: HOST_KEY nije postavljen — host stranica neće moći da se poveže. Vidi .env.example');

const { httpServer } = createGameServer({
  hostKey: HOST_KEY,
  questions: loadQuestions(resolve(ROOT, 'content/questions.json')),
  clientDist: resolve(ROOT, 'client/dist'),
});

httpServer.listen(PORT, () => {
  console.log(`Vrući krompirić server na http://localhost:${PORT}`);
});
