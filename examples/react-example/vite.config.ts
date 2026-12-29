import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Served at https://examples.invokedb.com/react-example/ by server/index.mjs. In development,
// `npm run server` (port 8080) answers the API, the webhook and the feed; Vite proxies to it.
export default defineConfig({
  base: '/react-example/',
  plugins: [react()],
  resolve: {
    alias: {
      // The client the example apps share, as source (like the Angular example)
      invokedb: fileURLToPath(new URL('../shared-client/src/index.ts', import.meta.url))
    }
  },
  server: {
    port: 5174,
    proxy: {
      '/react-example/api': 'http://127.0.0.1:8080',
      '/react-example/events': 'http://127.0.0.1:8080',
      '/react-example/webhook': 'http://127.0.0.1:8080'
    }
  }
});
