import { defineConfig } from '@playwright/test';
import base from './playwright.config.js';

// Run the same team scenarios against a separate UI and an API-only process.
const [team, local] = base.webServer;
const api = 'http://127.0.0.1:18733';
export default defineConfig({
  ...base,
  webServer: [
    {
      ...team,
      command: '"' + process.env.DOCPROC_PYTHON + '" -m backend.app --api-only --server --port 18733',
      url: api + '/api/config',
    },
    {
      command: 'npm run dev -- --port 18731',
      url: base.use.baseURL,
      env: { BACKEND_URL: api },
    },
    local,
  ],
});
