import { defineConfig } from 'vite';

// Keep relative HTTP and WebSocket URLs identical to the bundled application.
// FastAPI checks the original Host against Origin, including the port.
export default defineConfig({
  publicDir: false,
  resolve: {
    alias: { '/samples': '/static/samples', '/logo.svg': '/static/logo.svg' },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api/': {
        target: process.env.BACKEND_URL || 'http://127.0.0.1:8731',
        ws: true,
      },
    },
  },
});
