import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: 'tests',
  testMatch: '*.spec.js',
  workers: 1,
  timeout: 45000,
  use: {
    baseURL: 'http://127.0.0.1:18731',
    viewport: { width: 1600, height: 960 },
    launchOptions: { executablePath: process.env.CHROMIUM || undefined },
  },
  webServer: [
    {
      command: '.venv/bin/python run.py --no-browser --port 18731 --server',
      url: 'http://127.0.0.1:18731/api/config',
      env: { DATA_DIR: process.cwd() + '/.venv/e2e-' + Date.now(), SUPABASE_URL: '' },
    },
    {
      command: '.venv/bin/python run.py --no-browser --port 18732',
      url: 'http://127.0.0.1:18732/api/config',
      env: { DATA_DIR: process.cwd() + '/.venv/local-' + Date.now(), SERVER: '0' },
    },
  ],
});
