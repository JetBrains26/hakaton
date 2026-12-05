import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

// client/ je koren Vite projekta. Build ide u client/dist, odakle ga server servira:
//   index.html → telefon (/)      host.html → laptop (/host)
const root = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  root,
  build: {
    outDir: resolve(root, 'dist'),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        index: resolve(root, 'index.html'),
        host: resolve(root, 'host.html'),
      },
    },
  },
  server: {
    host: true, // telefon na istoj Wi-Fi mreži može da otvori dev server
    // Bez VITE_SERVER_URL socket ide kroz proxy na lokalni server (npm run dev).
    proxy: { '/socket.io': { target: 'http://localhost:3000', ws: true } },
  },
});
