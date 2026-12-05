import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const clientRoot = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  root: clientRoot,
  server: {
    host: '0.0.0.0',
    proxy: {
      '/socket.io': {
        target: 'http://localhost:3000',
        ws: true,
      },
    },
  },
  build: {
    outDir: resolve(clientRoot, 'dist'),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        host: resolve(clientRoot, 'host.html'),
      },
    },
  },
});